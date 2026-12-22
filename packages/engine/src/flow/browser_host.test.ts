import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquireAccountLock,
  attachCdpPageSession,
  CdpSocketClient,
  CliStationBrowserHost,
  cliSessionDirectory,
  cliSessionsRoot,
  detectInteractiveWaitKind,
  encodeQRMatrix,
  findStandaloneBrowser,
  formatPromptBanner,
  parsePromptEventLine,
  renderTerminalQR,
  type StandaloneCdpSession,
  type StationBrowserRequest,
  type StationPromptEvent,
  savePromptImage,
} from './index';

const tmpDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function bridgeRpc(
  conn: { endpoint: string; token: string },
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(conn.endpoint, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${conn.token}`,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body: json };
}

function createFakeSession(opts: {
  profileDir: string;
  initialUrl?: string;
  closeDelayMs?: number;
  onClose?: () => void;
}): {
  session: StandaloneCdpSession;
  commands: Array<{ method: string; params: Record<string, unknown> }>;
  setUrl: (u: string) => void;
  closeCount: () => number;
} {
  let url = opts.initialUrl ?? 'about:blank';
  let alive = true;
  let closedCount = 0;
  const commands: Array<{ method: string; params: Record<string, unknown> }> = [];
  const session: StandaloneCdpSession = {
    profileDir: opts.profileDir,
    async send(method, params = {}) {
      commands.push({ method, params });
      if (method === 'Runtime.evaluate') {
        return { result: { type: 'string', value: `eval:${String(params.expression ?? '')}` } };
      }
      return {};
    },
    async navigate(targetUrl) {
      url = targetUrl;
    },
    async captureScreenshot() {
      return SAMPLE_PNG;
    },
    getUrl: () => url,
    isAlive: () => alive,
    async close() {
      if (!alive) return;
      alive = false;
      closedCount++;
      if (opts.closeDelayMs) await new Promise((r) => setTimeout(r, opts.closeDelayMs));
      opts.onClose?.();
    },
  };
  return { session, commands, setUrl: (u) => (url = u), closeCount: () => closedCount };
}

/** 极简 RFC 6455 WebSocket 帧编解码，用于在零依赖环境下构造真实本地 Mock CDP 服务端。 */
function wsEncodeText(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function startMockCdpServer(): Promise<{
  wsUrl: string;
  seen: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }>;
  close: () => Promise<void>;
}> {
  const seen: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
  const sockets = new Set<Duplex>();
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0]! & 0x0f;
        const masked = (buf[1]! & 0x80) !== 0;
        let len = buf[1]! & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          return;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        const raw = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
        buf = buf.subarray(offset + maskLen + len);
        if (mask) for (let i = 0; i < raw.length; i++) raw[i]! ^= mask[i & 3]!;
        if (opcode === 8) {
          socket.end();
          return;
        }
        if (opcode !== 1) continue;
        const msg = JSON.parse(raw.toString('utf8')) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
          sessionId?: string;
        };
        seen.push({ method: msg.method, params: msg.params, sessionId: msg.sessionId });
        let result: Record<string, unknown> = {};
        if (msg.method === 'Browser.getVersion') {
          result = { userAgent: 'Mozilla/5.0 HeadlessChrome/130.0.0.0 Safari/537.36' };
        } else if (msg.method === 'Target.getTargets') {
          result = { targetInfos: [{ targetId: 't-1', type: 'page', url: 'about:blank' }] };
        } else if (msg.method === 'Target.attachToTarget') {
          result = { sessionId: 's-1' };
        } else if (msg.method === 'Page.navigate') {
          const targetUrl = String(msg.params?.url ?? '');
          result = { frameId: 'f-1', loaderId: 'l-1' };
          socket.write(wsEncodeText(JSON.stringify({ id: msg.id, result })));
          // 模拟真实 Chrome：触发 beforeunload 对话框并导航到目标 URL
          socket.write(
            wsEncodeText(
              JSON.stringify({
                method: 'Page.javascriptDialogOpening',
                params: { type: 'beforeunload', message: '' },
                sessionId: 's-1',
              }),
            ),
          );
          socket.write(
            wsEncodeText(
              JSON.stringify({
                method: 'Page.frameNavigated',
                params: { frame: { id: 'f-1', url: targetUrl } },
                sessionId: 's-1',
              }),
            ),
          );
          socket.write(
            wsEncodeText(JSON.stringify({ method: 'Page.domContentEventFired', params: {}, sessionId: 's-1' })),
          );
          continue;
        } else if (msg.method === 'Page.captureScreenshot') {
          result = { data: SAMPLE_PNG.toString('base64') };
        }
        socket.write(wsEncodeText(JSON.stringify({ id: msg.id, result })));
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return reject(Error('no addr'));
      resolve({
        wsUrl: `ws://127.0.0.1:${addr.port}/devtools/browser/mock`,
        seen,
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) s.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

describe('CLI station browser session isolation', () => {
  it('isolates persistent profiles per (station, account) outside project root and rejects symlinks/traversal', () => {
    const sessionsRoot = makeTmp('onset-sessions-');
    const projectRoot = makeTmp('onset-proj-');
    const dirA = cliSessionDirectory(sessionsRoot, 'xiaohongshu-upload', 'acc-1', projectRoot);
    const dirB = cliSessionDirectory(sessionsRoot, 'xiaohongshu-upload', 'acc-2', projectRoot);
    const dirC = cliSessionDirectory(sessionsRoot, 'douyin-upload', 'acc-1', projectRoot);

    expect(dirA).not.toBe(dirB);
    expect(dirA).not.toBe(dirC);
    expect(dirA.startsWith(sessionsRoot + path.sep)).toBe(true);
    expect(dirA.startsWith(projectRoot + path.sep)).toBe(false);

    expect(() => cliSessionDirectory(sessionsRoot, '../escape', 'acc-1')).toThrow(/插件编号无效/);
    expect(() => cliSessionDirectory(sessionsRoot, 'xhs', '../escape')).toThrow(/网页账号编号无效/);

    // 禁止会话目录落进项目目录内
    const insideProj = path.join(projectRoot, 'sessions');
    expect(() => cliSessionDirectory(insideProj, 'xhs', 'acc-1', projectRoot)).toThrow(/不得位于项目目录内/);

    // 拒绝符号链接账号目录
    const target = makeTmp('onset-link-target-');
    fs.symlinkSync(target, path.join(sessionsRoot, 'xiaohongshu-upload', 'sym-acc'));
    expect(() => cliSessionDirectory(sessionsRoot, 'xiaohongshu-upload', 'sym-acc')).toThrow(/账号存储目录无效/);

    // 环境变量覆盖与默认 dataDir 解析
    expect(cliSessionsRoot({ ONSET_STATION_BROWSER_SESSIONS_DIR: sessionsRoot })).toBe(sessionsRoot);
    expect(cliSessionsRoot({ XDG_DATA_HOME: sessionsRoot })).toBe(path.join(sessionsRoot, 'onset', 'station-sessions'));
  });
});

describe('CliStationBrowserHost wire contract parity with Desktop', () => {
  it('enforces auth, origin, command allowlist, file boundaries, busy/state, prompt, forget, and clean teardown', async () => {
    const sessionsRoot = makeTmp('onset-host-sessions-');
    const projectRoot = makeTmp('onset-host-proj-');
    const dataDir = makeTmp('onset-host-data-');
    const outsideDir = makeTmp('onset-host-outside-');
    const projectVideo = path.join(projectRoot, 'upload.mp4');
    const outsideVideo = path.join(outsideDir, 'secret.mp4');
    const escapeLink = path.join(projectRoot, 'escape.mp4');
    fs.writeFileSync(projectVideo, 'video-bytes');
    fs.writeFileSync(outsideVideo, 'secret-bytes');
    fs.symlinkSync(outsideVideo, escapeLink);

    const origin = 'https://creator.example.test';
    const createdSessions: ReturnType<typeof createFakeSession>[] = [];
    const prompts: StationPromptEvent[] = [];

    const host = new CliStationBrowserHost({
      headed: false,
      sessionsRoot,
      onPrompt: (ev) => prompts.push(ev),
      launcher: async (opts) => {
        const fake = createFakeSession({
          profileDir: opts.profileDir,
          closeDelayMs: 60,
          onClose: () => {
            // 模拟关闭前写草稿，验证 forget 必须等待关闭完成后再删目录
            if (fs.existsSync(opts.profileDir)) {
              fs.writeFileSync(path.join(opts.profileDir, 'draft.txt'), 'saved-before-unload');
            }
          },
        });
        createdSessions.push(fake);
        return fake.session;
      },
    });

    const req: StationBrowserRequest = {
      id: 'mock-upload',
      name: '模拟上传助手',
      origins: [origin],
      project_root: projectRoot,
      data_dir: dataDir,
    };

    const lease = await host.lease(req);
    expect(lease.connection.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(lease.connection.token).toMatch(/^[0-9a-f]{64}$/);

    // 鉴权与 CSRF 检查
    expect((await bridgeRpc({ endpoint: lease.connection.endpoint, token: 'wrong' }, { action: 'state' })).status).toBe(
      403,
    );
    expect((await bridgeRpc(lease.connection, { action: 'state' }, { origin })).status).toBe(403);

    // 未打开页面时 state 为关闭
    expect((await bridgeRpc(lease.connection, { action: 'state' })).body).toEqual({
      open: false,
      visible: false,
      busy: false,
      url: '',
    });

    // 非法 origin / 非法 hint 被拒绝
    expect(
      (
        await bridgeRpc(lease.connection, {
          action: 'open',
          account: 'acc-1',
          label: '主号',
          url: 'https://evil.test/',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await bridgeRpc(lease.connection, {
          action: 'open',
          account: 'acc-1',
          label: '主号',
          url: `${origin}/`,
          hint: 'bad\nhint',
        })
      ).status,
    ).toBe(400);

    // 正常打开页面
    const opened = await bridgeRpc(lease.connection, {
      action: 'open',
      account: 'acc-1',
      label: '主号',
      url: `${origin}/upload`,
    });
    expect(opened.status).toBe(200);
    expect(opened.body).toEqual({ reused: false });

    // 单租约仅限一个页面
    expect(
      (await bridgeRpc(lease.connection, { action: 'open', account: 'acc-2', label: '副号', url: `${origin}/` }))
        .status,
    ).toBe(400);

    // busy 校验与状态同步
    expect((await bridgeRpc(lease.connection, { action: 'busy', message: 'x', progress: 2 })).status).toBe(400);
    expect((await bridgeRpc(lease.connection, { action: 'busy', message: '正在上传 50%', progress: 0.5 })).status).toBe(
      200,
    );
    expect((await bridgeRpc(lease.connection, { action: 'state' })).body).toEqual({
      open: true,
      visible: true,
      busy: true,
      url: `${origin}/upload`,
    });

    // 命令白名单、输入校验与文件边界（与桌面端 station-browser.spec.mjs 一致）
    for (const [method, params] of [
      ['Page.navigate', { url: 'file:///etc/passwd' }],
      ['Page.navigate', { url: 'https://outside.example/' }],
      ['Network.getAllCookies', {}],
      ['DOM.setFileInputFiles', { files: [outsideVideo] }],
      ['DOM.setFileInputFiles', { files: [escapeLink] }],
      ['Input.dispatchKeyEvent', { type: 'bogus' }],
      ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: 1, y: 1 }],
      ['Input.dispatchMouseEvent', { type: 'mousePressed' }],
    ] as const) {
      const r = await bridgeRpc(lease.connection, { action: 'command', method, params });
      expect(r.status, `${method} should fail`).toBe(400);
    }

    // 合法上传文件与键盘鼠标命令放行
    expect(
      (
        await bridgeRpc(lease.connection, {
          action: 'command',
          method: 'DOM.setFileInputFiles',
          params: { objectId: 'obj-1', files: [projectVideo] },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await bridgeRpc(lease.connection, {
          action: 'command',
          method: 'Input.dispatchKeyEvent',
          params: { type: 'keyDown', key: '#' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await bridgeRpc(lease.connection, {
          action: 'command',
          method: 'Input.dispatchMouseEvent',
          params: { type: 'mousePressed', x: 10, y: 20 },
        })
      ).status,
    ).toBe(200);

    // 通用 prompt 原语：渲染终端 QR + 通过 CDP 截屏保存到项目外
    const prompted = await bridgeRpc(lease.connection, {
      action: 'prompt',
      kind: 'qr',
      message: '请扫码登录测试账号',
      qr_text: 'https://creator.example.test/qr?t=123',
      capture: true,
    });
    expect(prompted.status).toBe(200);
    expect(prompted.body.qr_rendered).toBe(true);
    expect(typeof prompted.body.image_path).toBe('string');
    expect(fs.existsSync(String(prompted.body.image_path))).toBe(true);
    expect(String(prompted.body.image_path).startsWith(projectRoot)).toBe(false);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.qr_ascii).toBeTruthy();

    // 离开声明 origin 后拒绝后续命令
    createdSessions[0]!.setUrl('https://evil.example/');
    const leftRes = await bridgeRpc(lease.connection, {
      action: 'command',
      method: 'Runtime.evaluate',
      params: { expression: '1+1' },
    });
    expect(leftRes.status).toBe(400);
    expect(String(leftRes.body.error)).toContain('离开插件声明的来源');

    // forget 必须先等页面关闭完成，再删持久化 profile（防止关闭时写回的 draft.txt 复活）
    const profileDir = createdSessions[0]!.session.profileDir;
    const forgot = await bridgeRpc(lease.connection, { action: 'forget', account: 'acc-1' });
    expect(forgot.status).toBe(200);
    expect(createdSessions[0]!.closeCount()).toBe(1);
    expect(fs.existsSync(profileDir)).toBe(false);

    // 撤销 lease 后连接立即失效
    lease.dispose();
    await expect(bridgeRpc(lease.connection, { action: 'state' })).rejects.toThrow();

    // 无项目直传模式下 allowed_files 白名单放行指定文件，仍拒绝其他文件
    const directLease = await host.lease({
      ...req,
      project_root: '',
      allowed_files: [outsideVideo],
    });
    await bridgeRpc(directLease.connection, {
      action: 'open',
      account: 'acc-direct',
      label: '直传号',
      url: `${origin}/`,
    });
    expect(
      (
        await bridgeRpc(directLease.connection, {
          action: 'command',
          method: 'DOM.setFileInputFiles',
          params: { objectId: 'obj-2', files: [outsideVideo] },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await bridgeRpc(directLease.connection, {
          action: 'command',
          method: 'DOM.setFileInputFiles',
          params: { objectId: 'obj-2', files: [projectVideo] },
        })
      ).status,
    ).toBe(400);

    await host.close();
    expect(createdSessions[1]!.closeCount()).toBe(1);
  });

  it('speaks real WebSocket CDP protocol (UA override, beforeunload accept, screenshot, graceful Page.close + Browser.close)', async () => {
    const mock = await startMockCdpServer();
    const profileDir = makeTmp('onset-ws-cdp-');
    let terminated = false;
    try {
      const client = await CdpSocketClient.connect(mock.wsUrl);
      const session = await attachCdpPageSession(client, profileDir, async () => {
        terminated = true;
      });
      await session.navigate('https://creator.example.test/dashboard', true);
      expect(session.getUrl()).toBe('https://creator.example.test/dashboard');
      const png = await session.captureScreenshot();
      expect(png.equals(SAMPLE_PNG)).toBe(true);
      await session.close();

      expect(terminated).toBe(true);
      expect(session.isAlive()).toBe(false);
      const methods = mock.seen.map((m) => m.method);
      expect(methods).toContain('Emulation.setUserAgentOverride');
      expect(methods).toContain('Page.handleJavaScriptDialog');
      expect(methods).toContain('Page.close');
      expect(methods).toContain('Browser.close');
      const uaCall = mock.seen.find((m) => m.method === 'Emulation.setUserAgentOverride');
      expect(uaCall?.params?.userAgent).toBe('Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36');
    } finally {
      await mock.close();
    }
  });
});

describe('QR encoder, prompt helpers, and browser discovery', () => {
  it('encodes valid QR matrices and compact terminal half-block art across lengths', () => {
    const short = encodeQRMatrix('https://example.com/login?token=abc');
    expect(short).not.toBeNull();
    expect(short!.size).toBeGreaterThanOrEqual(21);
    // 左上定位符 7x7 外框首位与中心应为深色模块
    expect(short!.modules[0]).toBe(1);
    expect(short!.modules[3 * short!.size + 3]).toBe(1);

    const ascii = renderTerminalQR('https://example.com/login?token=abc');
    expect(ascii).not.toBeNull();
    expect(ascii!).toMatch(/[█▀▄ ]/);

    const longer = encodeQRMatrix('https://creator.example.test/qr?' + 'a'.repeat(180));
    expect(longer).not.toBeNull();
    // Version 7+（size >= 45）：timing 行/列上的中间 alignment 图案 (6, middle) 与 (middle, 6) 必须完整绘制
    expect(longer!.size).toBeGreaterThanOrEqual(45);
    const mid = (longer!.size - 13) / 2 + 6;
    for (const [ar, ac] of [
      [6, mid],
      [mid, 6],
      [mid, mid],
    ]) {
      expect(longer!.modules[ar * longer!.size + ac], `center (${ar},${ac})`).toBe(1);
      expect(longer!.modules[(ar - 1) * longer!.size + ac], `ring (${ar - 1},${ac})`).toBe(0);
      expect(longer!.modules[(ar - 2) * longer!.size + ac], `outer (${ar - 2},${ac})`).toBe(1);
    }

    // 同毫秒连续落盘不覆盖已生成的提示截图
    const promptDir = makeTmp('onset-prompt-uniq-');
    const p1 = savePromptImage(promptDir, 'qr', SAMPLE_PNG);
    const p2 = savePromptImage(promptDir, 'qr', SAMPLE_PNG);
    expect(p1).not.toBe(p2);
    expect(fs.existsSync(p1)).toBe(true);
    expect(fs.existsSync(p2)).toBe(true);

    expect(renderTerminalQR('')).toBeNull();
    expect(renderTerminalQR('x'.repeat(400))).toBeNull();
  });

  it('enforces cross-host account lock on forget, headed busy input protection, and close() waiting on in-flight launches', async () => {
    const sessionsRoot = makeTmp('onset-lock-sessions-');
    const dataDir = makeTmp('onset-lock-data-');
    const origin = 'https://creator.example.test';
    const req: StationBrowserRequest = {
      id: 'lock-station',
      name: '并发测试',
      origins: [origin],
      project_root: '',
      data_dir: dataDir,
    };

    // 1) 宿主 1 持锁打开账号时，宿主 2 尝试 forget 必须被拒绝且不删除 profile 目录
    let s1!: ReturnType<typeof createFakeSession>;
    const host1 = new CliStationBrowserHost({
      headed: true,
      sessionsRoot,
      launcher: async (opts) => {
        s1 = createFakeSession({ profileDir: opts.profileDir });
        return s1.session;
      },
    });
    const host2 = new CliStationBrowserHost({ headed: false, sessionsRoot });
    const lease1 = await host1.lease(req);
    const lease2 = await host2.lease(req);
    try {
      expect(
        (await bridgeRpc(lease1.connection, { action: 'open', account: 'shared-1', label: '主号', url: `${origin}/` }))
          .status,
      ).toBe(200);
      // headed 模式 busy 启用 Input.setIgnoreInputEvents，并在 Input.* 命令前后临时放行
      expect(
        (await bridgeRpc(lease1.connection, { action: 'busy', message: '自动填写中', progress: 0.5 })).status,
      ).toBe(200);
      expect(s1.commands.some((c) => c.method === 'Input.setIgnoreInputEvents' && c.params.ignore === true)).toBe(true);
      expect(
        (await bridgeRpc(lease1.connection, { action: 'command', method: 'Input.insertText', params: { text: 'hi' } }))
          .status,
      ).toBe(200);
      const ignoreCalls = s1.commands
        .filter((c) => c.method === 'Input.setIgnoreInputEvents')
        .map((c) => c.params.ignore);
      expect(ignoreCalls).toEqual([true, false, true]);

      // 另一宿主（模拟另一 CLI 进程）试图 forget 正在使用的账号 → 被拒绝且 profile 仍在
      const conflict = await bridgeRpc(lease2.connection, { action: 'forget', account: 'shared-1' });
      expect(conflict.status).toBe(400);
      expect(String(conflict.body.error)).toContain('另一项操作');
      expect(fs.existsSync(path.join(sessionsRoot, 'lock-station', 'shared-1'))).toBe(true);

      // 僵尸锁自动回收
      const staleProfile = cliSessionDirectory(sessionsRoot, 'lock-station', 'stale-acc');
      fs.writeFileSync(`${staleProfile}.onset-lock`, '99999999\n');
      const release = acquireAccountLock(staleProfile);
      release();
    } finally {
      lease1.dispose();
      lease2.dispose();
      await host1.close();
      await host2.close();
    }

    // 2) close() 必须等待正在启动的 launcher 结算并立即销毁迟到的 session
    let resolveLaunch!: (s: StandaloneCdpSession) => void;
    let lateSession!: ReturnType<typeof createFakeSession>;
    const host3 = new CliStationBrowserHost({
      headed: false,
      sessionsRoot,
      launcher: (opts) =>
        new Promise<StandaloneCdpSession>((resolve) => {
          resolveLaunch = resolve;
          lateSession = createFakeSession({ profileDir: opts.profileDir });
        }),
    });
    const lease3 = await host3.lease(req);
    const opening = bridgeRpc(lease3.connection, {
      action: 'open',
      account: 'late-1',
      label: '迟到号',
      url: `${origin}/`,
    }).catch(() => null);
    await new Promise((r) => setTimeout(r, 30));
    let closedDone = false;
    const closing = host3.close().then(() => {
      closedDone = true;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(closedDone).toBe(false);
    resolveLaunch(lateSession.session);
    await closing;
    await opening;
    expect(closedDone).toBe(true);
    expect(lateSession.closeCount()).toBe(1);
  });

  it('parses onset-prompt events, detects generic wait progress messages, and formats stderr banner', () => {
    const parsed = parsePromptEventLine('onset-prompt {"kind":"qr","message":"请扫码","qr_text":"https://x.test/qr"}');
    expect(parsed).toMatchObject({ kind: 'qr', message: '请扫码', qr_text: 'https://x.test/qr' });
    expect(parsePromptEventLine('normal stdout line')).toBeNull();
    expect(parsePromptEventLine('onset-prompt {bad json')).toBeNull();

    expect(detectInteractiveWaitKind('等你在页面登录…')).toBe('qr');
    expect(detectInteractiveWaitKind('请完成安全验证后继续')).toBe('verify');
    expect(detectInteractiveWaitKind('已登录「测试号」，正在保存账号')).toBeNull();

    const banner = formatPromptBanner({
      kind: 'qr',
      message: '请扫码登录',
      qr_text: 'https://x.test/qr',
      qr_ascii: '██',
      image_path: '/tmp/qr.png',
      url: 'https://x.test/login',
    });
    expect(banner).toContain('[onset-browser:扫码/登录] 请扫码登录');
    expect(banner).toContain('截图路径：/tmp/qr.png');
    expect(banner).toContain('onset-prompt ');
  });

  it('validates explicit browser binary and rejects headless-shell in --headed mode', () => {
    const dir = makeTmp('onset-bin-');
    const fakeShell = path.join(dir, 'chrome-headless-shell');
    const fakeChrome = path.join(dir, 'chrome');
    fs.writeFileSync(fakeShell, '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(fakeChrome, '#!/bin/sh\n', { mode: 0o755 });

    expect(findStandaloneBrowser({}, { headed: false, explicitPath: fakeShell })).toBe(fakeShell);
    expect(() => findStandaloneBrowser({}, { headed: true, explicitPath: fakeShell })).toThrow(/headless-shell/);
    expect(findStandaloneBrowser({ ONSET_STATION_BROWSER_BIN: fakeChrome }, { headed: false })).toBe(fakeChrome);
  });
});

// 真实 Chrome 无头集成测试：仅在当前环境探测到完整 Chrome/Chromium 且允许启动时运行。
const hasRealChrome = (() => {
  try {
    const bin = findStandaloneBrowser(process.env, { headed: false });
    return Boolean(bin) && !bin.includes('fake');
  } catch {
    return false;
  }
})();

describe.skipIf(!hasRealChrome)('CliStationBrowserHost real headless Chrome persistence smoke', () => {
  it('persists cookies and localStorage across Chrome restarts and cleans up process on close', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1 id="ok">ready</h1></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    const origin = `http://127.0.0.1:${addr.port}`;
    const sessionsRoot = makeTmp('onset-real-chrome-sessions-');
    const dataDir = makeTmp('onset-real-chrome-data-');
    const req: StationBrowserRequest = {
      id: 'smoke-station',
      name: '真实无头测试',
      origins: [origin],
      project_root: '',
      data_dir: dataDir,
    };

    try {
      // 第一次启动：写入持久 cookie 与 localStorage，并截一张图
      const host1 = new CliStationBrowserHost({ headed: false, sessionsRoot });
      try {
        const lease1 = await host1.lease(req);
        try {
          const open1 = await bridgeRpc(lease1.connection, {
            action: 'open',
            account: 'persist-1',
            label: '持久号',
            url: `${origin}/`,
          });
          expect(open1.status).toBe(200);
          await bridgeRpc(lease1.connection, {
            action: 'command',
            method: 'Runtime.evaluate',
            params: {
              expression: 'document.cookie="onset_cli=ok; max-age=86400; path=/"; localStorage.setItem("k","v1"); true',
              returnByValue: true,
            },
          });
          const snap = await bridgeRpc(lease1.connection, {
            action: 'prompt',
            kind: 'action',
            message: '截图验证',
            capture: true,
          });
          expect(snap.status).toBe(200);
          expect(fs.statSync(String(snap.body.image_path)).size).toBeGreaterThan(100);
        } finally {
          lease1.dispose();
        }
      } finally {
        await host1.close();
      }

      // 第二次重启全新 Chrome 进程：复用同一持久 profile，验证 cookie 与 localStorage 均已落盘
      const host2 = new CliStationBrowserHost({ headed: false, sessionsRoot });
      try {
        const lease2 = await host2.lease(req);
        try {
          const open2 = await bridgeRpc(lease2.connection, {
            action: 'open',
            account: 'persist-1',
            label: '持久号',
            url: `${origin}/`,
          });
          expect(open2.status).toBe(200);
          const check = await bridgeRpc(lease2.connection, {
            action: 'command',
            method: 'Runtime.evaluate',
            params: { expression: 'JSON.stringify([document.cookie, localStorage.getItem("k")])', returnByValue: true },
          });
          expect(check.status).toBe(200);
          const value = JSON.parse(String((check.body.result as { value: string }).value)) as [string, string];
          expect(value[0]).toContain('onset_cli=ok');
          expect(value[1]).toBe('v1');
          // forget 清除持久化目录
          const forgot = await bridgeRpc(lease2.connection, { action: 'forget', account: 'persist-1' });
          expect(forgot.status).toBe(200);
          expect(fs.existsSync(path.join(sessionsRoot, 'smoke-station', 'persist-1'))).toBe(false);
        } finally {
          lease2.dispose();
        }
      } finally {
        await host2.close();
      }
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 30_000);
});
