import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readZip } from '../projectzip';
import { resetSetupTask, setupRunAPI } from '../studio/setup';
import { ensureFFmpeg } from '../toolinstall';
import { download } from '../toolinstall/download';
import { exportDiagnosticsZip } from './exporter';
import { REDACTED } from './redact';
import { RotatingLogger } from './rotator';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-setup-diag-'));
  tempDirs.push(dir);
  return dir;
}

function startLocalServer(handler: http.RequestListener): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

afterEach(async () => {
  resetSetupTask();
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('onboarding setup failure logging and diagnostics export', () => {
  it('logs sanitized URL, proxy credentials, HTTP status, and SHA-256 mismatch details on download failure', async () => {
    const { url } = await startLocalServer((req, res) => {
      if (req.url?.includes('bad-sha')) {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end('corrupted-ffmpeg-bytes');
        return;
      }
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('upstream gateway error');
    });

    const dir = tempDir();
    let shaLogs = '';
    await expect(
      download(
        { url: `${url}/bad-sha.gz`, sha256: '0'.repeat(64), size: 22 },
        dir,
        'ffmpeg.gz',
        {
          env: { HOME: dir, PATH: process.env.PATH ?? '' },
          output: { write: (chunk) => (shaLogs += chunk) },
        },
        () => {},
      ),
    ).rejects.toThrow(/sha256/);

    expect(shaLogs).toContain('[download] start name=ffmpeg.gz');
    expect(shaLogs).toContain(`url=${url}/bad-sha.gz`);
    expect(shaLogs).toContain('[download] sha256_mismatch name=ffmpeg.gz');
    expect(shaLogs).toContain(`expected=${'0'.repeat(64)}`);

    // HTTP 502 失败场景 + 代理凭据脱敏验证
    let httpLogs = '';
    const badMirror = `${url.replace('http://', 'http://mirroruser:mirrorsecret99@')}/`;
    await expect(
      download(
        {
          url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg.gz',
          sha256: '0'.repeat(64),
          size: 10,
        },
        dir,
        'ffmpeg-502.gz',
        {
          env: {
            HOME: dir,
            PATH: process.env.PATH ?? '',
            ONSET_GITHUB_MIRROR: badMirror,
            ONSET_DOWNLOAD_RETRIES: '0',
          },
          output: { write: (chunk) => (httpLogs += chunk) },
        },
        () => {},
      ),
    ).rejects.toThrow(/下载 ffmpeg-502\.gz 失败/);

    expect(httpLogs).toContain('[download] failed name=ffmpeg-502.gz');
    expect(httpLogs).toContain('502');
    expect(httpLogs).toContain(REDACTED);
    expect(httpLogs).not.toContain('mirrorsecret99');
  }, 30_000);

  it('captures ffmpeg setup failure in both setup.log and desktop rotating log, and bundles both redacted into diagnostics ZIP', async () => {
    const root = tempDir();
    const home = path.join(root, 'home');
    const desktopLogs = path.join(root, 'desktop-logs');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(desktopLogs, { recursive: true });

    const logger = new RotatingLogger({ dir: desktopLogs });
    const prevEnv = {
      HOME: process.env.HOME,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      PATH: process.env.PATH,
      ONSET_STUDIO_SKIP_SKILL_INSTALL: process.env.ONSET_STUDIO_SKIP_SKILL_INSTALL,
      ONSET_GITHUB_MIRROR: process.env.ONSET_GITHUB_MIRROR,
      ONSET_DOWNLOAD_RETRIES: process.env.ONSET_DOWNLOAD_RETRIES,
    };

    try {
      // 将 PATH 指向空目录确保找不到系统 ffmpeg；指向本地不可达端口作为带密码代理触发快速失败
      const emptyBin = path.join(root, 'empty-bin');
      fs.mkdirSync(emptyBin, { recursive: true });
      process.env.HOME = home;
      delete process.env.XDG_DATA_HOME;
      if (process.platform === 'win32') process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
      process.env.PATH = emptyBin;
      process.env.ONSET_DOWNLOAD_RETRIES = '0';
      delete process.env.ONSET_STUDIO_SKIP_SKILL_INSTALL;

      const { url } = await startLocalServer((_req, res) => {
        res.writeHead(404);
        res.end('not found');
      });
      process.env.ONSET_GITHUB_MIRROR = `${url}/`;

      let bgWork: Promise<void> | null = null;
      const req = new Request('http://onset.local/api/setup/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ only: ['ffmpeg'], proxy: 'http://alice:setup-proxy-secret@127.0.0.1:1' }),
      });

      const resp = await setupRunAPI(
        req,
        '',
        (fn) => {
          bgWork = fn();
        },
        (entry) => logger.write(entry),
      );
      expect(resp.status).toBe(202);
      await bgWork;

      // 即使当前平台不支持静态 ffmpeg（如 win32/linux），也应完整写入失败根因与脱敏代理
      const outZip = path.join(root, 'onboarding-diag.zip');
      const result = exportDiagnosticsZip({
        outputPath: outZip,
        exporter: 'desktop',
        desktopLogsDir: desktopLogs,
        includeProject: false,
      });
      expect(result.file_count).toBeGreaterThanOrEqual(4);

      const unpacked = readZip(fs.readFileSync(outZip));
      expect(unpacked.has('onset-logs/setup.log')).toBe(true);
      expect(unpacked.has('desktop-logs/desktop.log')).toBe(true);

      const setupLog = unpacked.get('onset-logs/setup.log')!.toString('utf8');
      const desktopLog = unpacked.get('desktop-logs/desktop.log')!.toString('utf8');
      expect(setupLog).toContain('[onset-setup] started=');
      expect(setupLog).toContain('items=[ffmpeg]');
      expect(setupLog).toContain('[ffmpeg] check platform=');
      expect(setupLog).toContain('[onset-setup] failed id=ffmpeg');
      expect(setupLog).toContain(`proxy=http://${REDACTED}:${REDACTED}@127.0.0.1:1`);
      expect(setupLog).not.toContain('setup-proxy-secret');

      expect(desktopLog).toContain('[ERROR] [studio.setup] setup failed: id=ffmpeg');
      expect(desktopLog).not.toContain('setup-proxy-secret');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }, 30_000);

  it('logs platform check when ensureFFmpeg runs with missing tools', async () => {
    const dir = tempDir();
    let logs = '';
    const emptyBin = path.join(dir, 'empty');
    fs.mkdirSync(emptyBin, { recursive: true });
    // 将无效 mirror 指向无法解析的主机或不可达端口，验证前置检查日志必然落盘
    await expect(
      ensureFFmpeg({
        env: {
          HOME: dir,
          PATH: emptyBin,
          ONSET_GITHUB_MIRROR: 'http://127.0.0.1:1/',
          ONSET_DOWNLOAD_RETRIES: '0',
        },
        output: { write: (chunk) => (logs += chunk) },
      }),
    ).rejects.toThrow();
    expect(logs).toContain(`[ffmpeg] check platform=${process.platform}/${process.arch}`);
    expect(logs).toContain('ffmpeg=missing ffprobe=missing');
  }, 30_000);
});
