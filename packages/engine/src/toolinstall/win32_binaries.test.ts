import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { buildZip } from '../projectzip';
import { bundled, find } from '../toolpath';
import { download, findCurl } from './download';
import {
  binaryFileName,
  extractBinariesFromZip,
  extractGzipBinary,
  FFmpegRelease,
  ffmpegAssetFor,
  ffmpegStatus,
  mirrored,
  UVVersion,
  uvAssetFor,
  uvStatus,
} from './index';

const downloadTestBaseEnv: Record<string, string> = {
  PATH: process.env.PATH ?? '',
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  ...(process.env.windir ? { windir: process.env.windir } : {}),
};

const hasCurl = (() => {
  try {
    findCurl(downloadTestBaseEnv);
    return true;
  } catch {
    return false;
  }
})();

const SHA256_RE = /^[0-9a-f]{64}$/;
const tempDirs: string[] = [];
const servers: http.Server[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-win32-bin-'));
  tempDirs.push(dir);
  return dir;
}

function startLocalServer(handler: http.RequestListener): Promise<{ url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('win32/x64 binary specs and mirror rewriting', () => {
  it('defines immutable pinned URLs and valid SHA-256 digests for win32/x64 ffmpeg and ffprobe', () => {
    const spec = ffmpegAssetFor('win32/x64');
    expect(spec).toBeDefined();
    for (const tool of ['ffmpeg', 'ffprobe'] as const) {
      const asset = spec![tool];
      expect(asset.url).toMatch(/^https:\/\/github\.com\/eugeneware\/ffmpeg-static\/releases\/download\//);
      expect(asset.url).toContain(`/${FFmpegRelease}/`);
      expect(asset.url).not.toContain('/latest/');
      expect(asset.sha256).toMatch(SHA256_RE);
      expect(asset.size).toBeGreaterThan(10_000_000);
    }
  });

  it('defines immutable pinned specs for all 6 uv platforms', () => {
    for (const [key, format] of [
      ['darwin/arm64', 'tar.gz'],
      ['darwin/x64', 'tar.gz'],
      ['win32/x64', 'zip'],
      ['win32/arm64', 'zip'],
      ['linux/x64', 'tar.gz'],
      ['linux/arm64', 'tar.gz'],
    ] as const) {
      const spec = uvAssetFor(key);
      expect(spec).toBeDefined();
      expect(spec!.format).toBe(format);
      expect(spec!.url).toMatch(/^https:\/\/github\.com\/astral-sh\/uv\/releases\/download\//);
      expect(spec!.url).toContain(`/${UVVersion}/`);
      expect(spec!.url.endsWith(`.${format}`)).toBe(true);
      expect(spec!.url).not.toContain('/latest/');
      expect(spec!.sha256).toMatch(SHA256_RE);
      expect(spec!.size).toBeGreaterThan(5_000_000);
    }
  });

  it('rewrites win32/x64 ffmpeg, ffprobe, and uv URLs when ONSET_GITHUB_MIRROR is configured', () => {
    const mirror = 'https://ghfast.top/https://github.com';
    const env = { ONSET_GITHUB_MIRROR: mirror };
    const ff = ffmpegAssetFor('win32/x64')!;
    const uv = uvAssetFor('win32/x64')!;
    expect(mirrored(ff.ffmpeg.url, env)).toBe(
      `${mirror}/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffmpeg-win32-x64.gz`,
    );
    expect(mirrored(ff.ffprobe.url, env)).toBe(
      `${mirror}/eugeneware/ffmpeg-static/releases/download/${FFmpegRelease}/ffprobe-win32-x64.gz`,
    );
    expect(mirrored(uv.url, env)).toBe(
      `${mirror}/astral-sh/uv/releases/download/${UVVersion}/uv-x86_64-pc-windows-msvc.zip`,
    );
  });
});

describe('cross-platform archive extraction and SHA-256 verification', () => {
  it('extracts ffmpeg.exe and ffprobe.exe from a nested ZIP archive cleanly with no leftover temp files', () => {
    const dir = tempDir();
    const archive = path.join(dir, 'ffmpeg-win64.zip');
    const bin = path.join(dir, 'bin');
    const fakeFfmpeg = Buffer.from('MZ-fake-ffmpeg-binary-payload');
    const fakeFfprobe = Buffer.from('MZ-fake-ffprobe-binary-payload');
    const zipBytes = buildZip(
      new Map<string, Buffer>([
        ['ffmpeg-7.1.1-essentials_build/README.txt', Buffer.from('readme')],
        ['ffmpeg-7.1.1-essentials_build/bin/ffmpeg.exe', fakeFfmpeg],
        ['ffmpeg-7.1.1-essentials_build/bin/ffprobe.exe', fakeFfprobe],
        ['ffmpeg-7.1.1-essentials_build/bin/ffplay.exe', Buffer.from('ignored')],
      ]),
    );
    fs.writeFileSync(archive, zipBytes);

    const written = extractBinariesFromZip(
      archive,
      [
        { name: 'ffmpeg.exe', required: true },
        { name: 'ffprobe.exe', required: true },
      ],
      bin,
    );

    expect(written).toEqual({
      'ffmpeg.exe': path.join(bin, 'ffmpeg.exe'),
      'ffprobe.exe': path.join(bin, 'ffprobe.exe'),
    });
    expect(fs.readFileSync(path.join(bin, 'ffmpeg.exe'))).toEqual(fakeFfmpeg);
    expect(fs.readFileSync(path.join(bin, 'ffprobe.exe'))).toEqual(fakeFfprobe);
    expect(fs.readdirSync(bin).sort()).toEqual(['ffmpeg.exe', 'ffprobe.exe']);
  });

  it('extracts root-level uv.exe and optional uvx.exe from a flat Windows uv ZIP archive', () => {
    const dir = tempDir();
    const archive = path.join(dir, 'uv-win64.zip');
    const bin = path.join(dir, 'bin');
    const fakeUv = Buffer.from('MZ-fake-uv');
    const fakeUvx = Buffer.from('MZ-fake-uvx');
    fs.writeFileSync(
      archive,
      buildZip(
        new Map<string, Buffer>([
          ['uv.exe', fakeUv],
          ['uvx.exe', fakeUvx],
        ]),
      ),
    );

    const written = extractBinariesFromZip(
      archive,
      [
        { name: 'uv.exe', required: true },
        { name: 'uvx.exe', required: false },
        { name: 'uvw.exe', required: false },
      ],
      bin,
    );

    expect(Object.keys(written).sort()).toEqual(['uv.exe', 'uvx.exe']);
    expect(fs.readFileSync(path.join(bin, 'uv.exe'))).toEqual(fakeUv);
    expect(fs.readFileSync(path.join(bin, 'uvx.exe'))).toEqual(fakeUvx);
  });

  it('refuses incomplete ZIP archives atomically without writing partial binaries', () => {
    const dir = tempDir();
    const archive = path.join(dir, 'broken.zip');
    const bin = path.join(dir, 'bin');
    fs.writeFileSync(archive, buildZip(new Map([['ffmpeg-7.1.1/bin/ffmpeg.exe', Buffer.from('MZ-only-ffmpeg')]])));

    expect(() =>
      extractBinariesFromZip(
        archive,
        [
          { name: 'ffmpeg.exe', required: true },
          { name: 'ffprobe.exe', required: true },
        ],
        bin,
      ),
    ).toThrow(/缺少必需文件 ffprobe\.exe/);
    expect(fs.existsSync(bin)).toBe(false);
  });

  it('extracts gzipped Windows binary atomically and cleans up temp file on corrupt gzip', () => {
    const dir = tempDir();
    const payload = Buffer.from('MZ-static-ffmpeg-win64');
    const gzPath = path.join(dir, 'ffmpeg.gz');
    const target = path.join(dir, 'bin', binaryFileName('ffmpeg', 'win32'));
    fs.writeFileSync(gzPath, zlib.gzipSync(payload));

    const res = extractGzipBinary(gzPath, target);
    expect(res.bytes).toBe(payload.length);
    expect(fs.readFileSync(target)).toEqual(payload);

    const badGz = path.join(dir, 'bad.gz');
    const badTarget = path.join(dir, 'bin', binaryFileName('ffprobe', 'win32'));
    fs.writeFileSync(badGz, Buffer.from('not-gzip'));
    expect(() => extractGzipBinary(badGz, badTarget)).toThrow(/gunzip/);
    expect(fs.readdirSync(path.join(dir, 'bin'))).toEqual(['ffmpeg.exe']);
  });

  it.skipIf(!hasCurl)('verifies SHA-256 on download and rejects mismatched archives', async () => {
    const payload = buildZip(new Map([['ffmpeg-7.1.1/bin/ffmpeg.exe', Buffer.from('MZ-valid')]]));
    const validSha = crypto.createHash('sha256').update(payload).digest('hex');
    const { url } = await startLocalServer((req, res) => {
      if (req.url === '/ok.zip') {
        res.writeHead(200, { 'content-type': 'application/zip' });
        res.end(payload);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(Buffer.from('tampered-zip-payload'));
    });

    const dir = tempDir();
    const downloadEnv = { ...downloadTestBaseEnv, HOME: dir, ONSET_DOWNLOAD_RETRIES: '0' };
    const okPath = await download(
      { url: `${url}/ok.zip`, sha256: validSha, size: payload.length },
      dir,
      'ok.zip',
      { env: downloadEnv },
      () => {},
    );
    expect(fs.existsSync(okPath)).toBe(true);

    await expect(
      download(
        { url: `${url}/tampered.zip`, sha256: validSha, size: payload.length },
        dir,
        'tampered.zip',
        { env: downloadEnv },
        () => {},
      ),
    ).rejects.toThrow(/sha256/);
    expect(fs.existsSync(path.join(dir, 'tampered.zip'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'tampered.zip.partial'))).toBe(false);
  });
});

describe('Windows .exe binary discovery', () => {
  it('resolves ffmpeg.exe, ffprobe.exe, and uv.exe from ONSET_BIN_DIR on win32 without relying on execute bits', () => {
    const bin = tempDir();
    const env = { ONSET_BIN_DIR: bin, PATH: '' };
    // 没有 .exe 扩展名的文件在 win32 下不算可执行命中
    fs.writeFileSync(path.join(bin, 'ffmpeg'), 'plain-file', { mode: 0o644 });
    expect(bundled('ffmpeg', env, 'win32')).toBe('');
    expect(ffmpegStatus(env, 'win32')).toEqual({ ok: false, where: bin });

    fs.writeFileSync(path.join(bin, 'ffmpeg.exe'), 'MZ', { mode: 0o644 });
    fs.writeFileSync(path.join(bin, 'ffprobe.exe'), 'MZ', { mode: 0o644 });
    fs.writeFileSync(path.join(bin, 'uv.exe'), 'MZ', { mode: 0o644 });

    expect(bundled('ffmpeg', env, 'win32')).toBe(path.join(bin, 'ffmpeg.exe'));
    expect(bundled('ffprobe', env, 'win32')).toBe(path.join(bin, 'ffprobe.exe'));
    expect(find('ffmpeg', env, 'win32')).toBe(path.join(bin, 'ffmpeg.exe'));
    expect(ffmpegStatus(env, 'win32')).toEqual({ ok: true, where: path.join(bin, 'ffmpeg.exe') });
    expect(uvStatus(env, 'win32')).toEqual({ ok: true, where: path.join(bin, 'uv.exe') });
  });
});
