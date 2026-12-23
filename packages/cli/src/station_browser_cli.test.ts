import fs from 'node:fs';
import path from 'node:path';
import * as flow from '@onset/engine/flow';
import { describe, expect, it } from 'vitest';
import { allOps } from './ops/op';
import { resolveCliBrowserMode, runStationOpWithCliBrowser } from './station_browser_cli';
import { Buffer as OutBuffer, run, setenv, tempDir } from './testutil';
import { describeTools } from './toolsmcp';

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function installBrowserPlugin(root: string, id = 'mock-browser-upload'): string {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'onset-station.json'),
    JSON.stringify({
      id,
      version: '0.1.0',
      name: '模拟浏览器插件',
      browser: { origins: ['https://creator.example.test'] },
      ops: [
        {
          name: 'login',
          summary: '扫码登录测试账号',
          trigger: 'user',
          project: false,
          command: ['{node}', 'bin/run.cjs', 'login'],
          params: {},
        },
        {
          name: 'inspect_bridge',
          summary: '返回注入的桥地址（测试透传）',
          trigger: 'user',
          project: false,
          command: ['{node}', 'bin/run.cjs', 'inspect_bridge'],
          params: {},
        },
        {
          name: 'prepare',
          summary: '准备上传',
          trigger: 'user',
          project: false,
          command: ['{node}', 'bin/run.cjs', 'prepare'],
          params: {
            account: { type: 'string', description: '账号' },
            video: { type: 'string', description: '视频' },
            mode: { type: 'string', description: '测试分支' },
          },
        },
        {
          name: 'status',
          summary: '只读状态（agent）',
          trigger: 'agent',
          command: ['{node}', 'bin/run.cjs', 'status'],
          params: {},
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'bin', 'run.cjs'),
    `let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', async () => {
  try {
    const op = process.argv[2];
    const input = JSON.parse(raw);
    const bridge = input.browser;
    const rpc = async (body) => {
      const res = await fetch(bridge.endpoint, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + bridge.token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'rpc failed');
      return data;
    };
    if (op === 'login') {
      if (input.params && input.params.mode === 'hang') {
        await rpc({ action: 'open', account: 'hang-acc', label: '挂起号', url: 'https://creator.example.test/login' });
        await new Promise((r) => setTimeout(r, 30000));
      }
      await rpc({ action: 'open', account: 'acc-login', label: '登录号', url: 'https://creator.example.test/login' });
      process.stdout.write('onset-progress 0.10 等你在页面登录…\\n');
      process.stdout.write('onset-prompt ' + JSON.stringify({ kind: 'qr', message: '请用手机扫码登录', qr_text: 'https://creator.example.test/qr/demo' }) + '\\n');
      await new Promise((r) => setTimeout(r, 80));
      await rpc({ action: 'close' });
      process.stdout.write('onset-result ' + JSON.stringify({
        ok: true,
        envHostMode: process.env.ONSET_STATION_HOST_MODE || '',
        inputHostMode: input.host_mode || '',
        hasBridge: Boolean(bridge),
      }) + '\\n');
      return;
    }
    if (op === 'inspect_bridge') {
      process.stdout.write('onset-result ' + JSON.stringify({
        endpoint: bridge ? bridge.endpoint : '',
        envHostMode: process.env.ONSET_STATION_HOST_MODE || '',
      }) + '\\n');
      return;
    }
    if (op === 'prepare') {
      if (input.params.mode === 'fail') {
        await rpc({ action: 'open', account: 'acc-fail', label: '失败号', url: 'https://creator.example.test/upload' });
        process.stderr.write('simulated plugin crash\\n');
        process.exit(2);
      }
      if (input.params.mode === 'hang') {
        await rpc({ action: 'open', account: 'acc-hang', label: '取消号', url: 'https://creator.example.test/upload' });
        process.stdout.write('opened\\n');
        await new Promise((r) => setTimeout(r, 30000));
      }
      await rpc({ action: 'open', account: input.params.account || 'acc-1', label: '上传号', url: 'https://creator.example.test/upload' });
      if (input.params.video) {
        await rpc({ action: 'command', method: 'DOM.setFileInputFiles', params: { objectId: 'file-1', files: [input.params.video] } });
      }
      process.stdout.write('onset-result ' + JSON.stringify({
        uploaded: input.params.video || null,
        envHostMode: process.env.ONSET_STATION_HOST_MODE || '',
        bridgeEndpoint: bridge ? bridge.endpoint : '',
      }) + '\\n');
      return;
    }
    process.stdout.write('onset-result ' + JSON.stringify({ op, hasBridge: Boolean(bridge) }) + '\\n');
  } catch (err) {
    process.stderr.write((err instanceof Error ? err.message : String(err)) + '\\n');
    process.exit(1);
  }
});
`,
  );
  flow.installStation(`link:${dir}`, process.env);
  return dir;
}

function makeMockLauncher() {
  let launches = 0;
  let closes = 0;
  const activeSessions: Array<{ profileDir: string; closed: boolean }> = [];
  const launcher: flow.SessionLauncher = async (opts) => {
    launches++;
    const rec = { profileDir: opts.profileDir, closed: false };
    activeSessions.push(rec);
    let currentUrl = 'about:blank';
    return {
      profileDir: opts.profileDir,
      async send() {
        return {};
      },
      async navigate(url) {
        currentUrl = url;
      },
      async captureScreenshot() {
        return SAMPLE_PNG;
      },
      getUrl: () => currentUrl,
      isAlive: () => !rec.closed,
      async close() {
        if (rec.closed) return;
        rec.closed = true;
        closes++;
      },
    };
  };
  return { launcher, stats: () => ({ launches, closes, allClosed: activeSessions.every((s) => s.closed) }) };
}

describe('CLI standalone browser host wiring', () => {
  it('injects ONSET_STATION_HOST_MODE, surfaces QR/verification prompts, and tears down cleanly on success', async () => {
    const root = tempDir();
    const stationsDir = path.join(root, 'stations');
    const sessionsDir = path.join(root, 'sessions');
    setenv(flow.StationsDirEnv, stationsDir);
    setenv(flow.StationBrowserSessionsDirEnv, sessionsDir);
    installBrowserPlugin(root);

    const mock = makeMockLauncher();
    const out = new OutBuffer();
    const err = new OutBuffer();
    const res = await runStationOpWithCliBrowser({
      root: '',
      stationID: 'mock-browser-upload',
      opName: 'login',
      params: {},
      out,
      err,
      env: process.env,
      hostOptions: { launcher: mock.launcher, sessionsRoot: sessionsDir },
    });

    expect(res.ok, res.error).toBe(true);
    expect(res.data).toEqual({
      ok: true,
      envHostMode: 'cli-headless',
      inputHostMode: 'cli-headless',
      hasBridge: true,
    });
    // 原始 onset-prompt 不应污染 stdout，应在 stderr 输出终端二维码 + PNG 截图路径
    expect(out.text).not.toContain('onset-prompt ');
    expect(err.text).toContain('[onset-browser:扫码/登录]');
    expect(err.text).toContain('二维码内容：https://creator.example.test/qr/demo');
    expect(err.text).toContain('截图路径：');
    expect(mock.stats()).toEqual({ launches: 1, closes: 1, allClosed: true });
  });

  it('cleans up browser sessions on plugin error and on AbortSignal cancellation', async () => {
    const root = tempDir();
    const stationsDir = path.join(root, 'stations');
    const sessionsDir = path.join(root, 'sessions');
    setenv(flow.StationsDirEnv, stationsDir);
    setenv(flow.StationBrowserSessionsDirEnv, sessionsDir);
    installBrowserPlugin(root);

    // 失败退出时彻底关闭浏览器
    const failMock = makeMockLauncher();
    const failRes = await runStationOpWithCliBrowser({
      root: '',
      stationID: 'mock-browser-upload',
      opName: 'prepare',
      params: { mode: 'fail' },
      out: new OutBuffer(),
      err: new OutBuffer(),
      env: process.env,
      hostOptions: { launcher: failMock.launcher, sessionsRoot: sessionsDir },
    });
    expect(failRes.ok).toBe(false);
    expect(failMock.stats()).toEqual({ launches: 1, closes: 1, allClosed: true });

    // AbortSignal 中断时彻底关闭浏览器
    const abortMock = makeMockLauncher();
    const ac = new AbortController();
    const out = {
      write(chunk: string) {
        if (chunk.includes('opened')) ac.abort();
      },
    };
    const abortRes = await runStationOpWithCliBrowser({
      root: '',
      stationID: 'mock-browser-upload',
      opName: 'prepare',
      params: { mode: 'hang' },
      out,
      err: new OutBuffer(),
      signal: ac.signal,
      env: process.env,
      hostOptions: { launcher: abortMock.launcher, sessionsRoot: sessionsDir },
    });
    expect(abortRes.ok).toBe(false);
    expect(abortMock.stats()).toEqual({ launches: 1, closes: 1, allClosed: true });
  });

  it('respects --headed mode, allows Desktop bridge passthrough, and skips browser host for agent ops', async () => {
    const root = tempDir();
    const stationsDir = path.join(root, 'stations');
    const sessionsDir = path.join(root, 'sessions');
    setenv(flow.StationsDirEnv, stationsDir);
    setenv(flow.StationBrowserSessionsDirEnv, sessionsDir);
    installBrowserPlugin(root);

    expect(resolveCliBrowserMode(false, false)).toBe('cli-headless');
    expect(resolveCliBrowserMode(true, false)).toBe('cli-headed');
    expect(() => resolveCliBrowserMode(true, true)).toThrow(/不能同时指定/);

    // --headed 注入 cli-headed
    const headedMock = makeMockLauncher();
    const videoFile = path.join(root, 'clip.mp4');
    fs.writeFileSync(videoFile, 'mp4-bytes');
    const headedRes = await runStationOpWithCliBrowser({
      root: '',
      stationID: 'mock-browser-upload',
      opName: 'prepare',
      params: { account: 'acc-h', video: videoFile },
      out: new OutBuffer(),
      err: new OutBuffer(),
      env: process.env,
      headed: true,
      allowedFiles: [videoFile],
      hostOptions: { launcher: headedMock.launcher, sessionsRoot: sessionsDir },
    });
    expect(headedRes.ok, headedRes.error).toBe(true);
    expect(headedRes.data).toMatchObject({ uploaded: videoFile, envHostMode: 'cli-headed' });
    expect(headedMock.stats().allClosed).toBe(true);

    // agent 操作不注入浏览器宿主
    const agentMock = makeMockLauncher();
    const agentRes = await runStationOpWithCliBrowser({
      root,
      stationID: 'mock-browser-upload',
      opName: 'status',
      params: {},
      out: new OutBuffer(),
      err: new OutBuffer(),
      env: process.env,
      hostOptions: { launcher: agentMock.launcher, sessionsRoot: sessionsDir },
    });
    expect(agentRes.ok).toBe(true);
    expect(agentRes.data).toEqual({ op: 'status', hasBridge: false });
    expect(agentMock.stats().launches).toBe(0);

    // 桌面端已注入 ONSET_STATION_BROWSER 时对 user 操作直接透传，不重复起独立浏览器
    const existingBridge = { endpoint: 'http://127.0.0.1:42424/', token: 'a'.repeat(64) };
    const passthroughMock = makeMockLauncher();
    const passRes = await runStationOpWithCliBrowser({
      root: '',
      stationID: 'mock-browser-upload',
      opName: 'inspect_bridge',
      params: {},
      out: new OutBuffer(),
      err: new OutBuffer(),
      env: {
        ...process.env,
        [flow.StationBrowserEnv]: JSON.stringify(existingBridge),
        [flow.StationHostModeEnv]: 'desktop',
      },
      hostOptions: { launcher: passthroughMock.launcher, sessionsRoot: sessionsDir },
    });
    expect(passRes.ok).toBe(true);
    expect(passRes.data).toEqual({ endpoint: 'http://127.0.0.1:42424/', envHostMode: 'desktop' });
    expect(passthroughMock.stats().launches).toBe(0);
  });

  it('supports onset upload --op login without media args, rejects conflicting flags, and keeps +0 B MCP delta', async () => {
    const root = tempDir();
    const stationsDir = path.join(root, 'stations');
    setenv(flow.StationsDirEnv, stationsDir);
    // 注册一个无 browser 依赖的轻量 login 操作验证 upload --op login 路径（无需真实 Chrome）
    const dir = path.join(root, 'light-login');
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'onset-station.json'),
      JSON.stringify({
        id: 'light-login',
        version: '0.1.0',
        name: '轻量登录',
        ops: [
          {
            name: 'login',
            summary: '登录',
            trigger: 'user',
            project: false,
            command: ['{node}', 'bin/login.cjs'],
            params: { account: { type: 'string', description: '账号' } },
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'bin', 'login.cjs'),
      `let s=''; process.stdin.on('data',c=>s+=c); process.stdin.on('end',()=>{ const r=JSON.parse(s); console.log('onset-result '+JSON.stringify({ project_root: r.project_root, account: r.params.account || '' })); });`,
    );
    flow.installStation(`link:${dir}`, process.env);

    const out = new OutBuffer();
    const err = new OutBuffer();
    expect(
      await run(['upload', 'light-login', '--op', 'login', '--account', 'main', '--json'], out, err),
      err.text,
    ).toBe(0);
    const parsed = JSON.parse(out.text);
    expect(parsed.ok).toBe(true);
    expect(parsed.data).toMatchObject({
      station: 'light-login',
      op: 'login',
      mode: 'projectless',
      result: { project_root: '', account: 'main' },
    });

    // 互斥参数报错
    const badUpload = new OutBuffer();
    expect(await run(['upload', 'light-login', '--op', 'login', '--headed', '--headless'], badUpload)).toBe(1);
    expect(badUpload.text).toContain('--headed 与 --headless 不能同时指定');

    const badStation = new OutBuffer();
    expect(await run(['station', 'run', 'light-login', 'login', '--headed', '--headless'], badStation)).toBe(1);
    expect(badStation.text).toContain('--headed 与 --headless 不能同时指定');

    // +0 B MCP 核心增量验证：station_run 与 upload 均为 cli-only
    for (const name of ['station_run', 'upload']) {
      expect(allOps().find((o) => o.name === name)?.scopes).toEqual(['cli']);
      expect(describeTools('orchestrator').some((t) => t.name === name)).toBe(false);
    }
  });
});
