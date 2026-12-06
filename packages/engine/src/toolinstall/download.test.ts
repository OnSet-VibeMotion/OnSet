import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { envMap, lookPath } from '../envutil';
import { download } from './download';
import { classifyTransfer } from './download-http';

const bytes = randomBytes(1024 * 1024);
const hash = createHash('sha256').update(bytes).digest('hex');
const env = envMap();
for (const key of Object.keys(env)) if (/proxy/i.test(key)) delete env[key];
const temp: string[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const dir of temp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

let curl = false;
try {
  curl = Boolean(lookPath('curl', env.PATH));
} catch {
  // CI 与 Windows 默认带 curl，缺外部工具时仍执行纯分类测试。
}

async function fixture(handler: http.RequestListener) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing local server address');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-download-'));
  temp.push(dir);
  return { url: 'http://127.0.0.1:' + address.port + '/asset', dir, asset: { sha256: hash, size: bytes.length } };
}

function send(res: http.ServerResponse, start: number, etag = '"stable"'): void {
  res.writeHead(start ? 206 : 200, {
    ETag: etag,
    'Content-Length': bytes.length - start,
    ...(start ? { 'Content-Range': 'bytes ' + start + '-' + (bytes.length - 1) + '/' + bytes.length } : {}),
  });
  res.end(bytes.subarray(start));
}

function truncateConnection(res: http.ServerResponse, prefix: number): void {
  res.writeHead(200, { ETag: '"stable"', 'Content-Length': bytes.length });
  res.write(bytes.subarray(0, prefix), () => setTimeout(() => res.destroy(), 50));
}

describe.skipIf(!curl)('download through curl against a local HTTP service', () => {
  it('uses the resolved desktop proxy on the first request and respects an explicit proxy', async () => {
    const received: string[] = [];
    const proxy = await fixture((req, res) => {
      received.push(req.url ?? '');
      send(res, 0);
    });
    const url = 'http://127.0.0.1:1/unreachable-directly';
    const asset = { ...proxy.asset, url };
    const proxyURL = new URL(proxy.url).origin;
    const resolutions: string[] = [];
    const resolveProxy = async (source: string) => {
      resolutions.push(source);
      return proxyURL;
    };
    for (const options of [
      { env, resolveProxy },
      { env: { ...env, http_proxy: proxyURL }, resolveProxy },
    ]) {
      const target = await download(asset, proxy.dir, `binary-${received.length}`, options, () => {});
      expect(fs.readFileSync(target).equals(bytes)).toBe(true);
    }
    expect(resolutions).toEqual([url]);
    expect(received).toEqual([url, url]);
  });

  it('switches from a forbidden source within the same install without retrying the denied source', async () => {
    const requests: string[] = [];
    const { url, dir, asset } = await fixture((req, res) => {
      requests.push(req.url ?? '');
      if (req.url === '/asset') res.writeHead(403).end();
      else send(res, 0);
    });
    const target = await download(
      { ...asset, url, officialFallback: new URL('/alternate', url).href },
      dir,
      'binary',
      { env },
      () => {},
    );
    expect(requests).toEqual(['/asset', '/alternate']);
    expect(fs.readFileSync(target).equals(bytes)).toBe(true);
  });

  it.each([0.1, 0.5, 0.9])(
    'resumes a connection reset at %s of the pinned file',
    async (fraction) => {
      const prefix = Math.floor(bytes.length * fraction);
      const attempts: (string | undefined)[] = [];
      const { url, dir, asset } = await fixture((req, res) => {
        attempts.push(req.headers.range);
        if (attempts.length === 1) truncateConnection(res, prefix);
        else {
          expect(req.headers['if-range']).toBe('"stable"');
          send(res, prefix);
        }
      });
      const target = await download({ ...asset, url }, dir, 'binary', { env }, () => {});
      expect(attempts).toEqual([undefined, 'bytes=' + prefix + '-']);
      expect(fs.readFileSync(target).equals(bytes)).toBe(true);
    },
    12_000,
  );

  it.each(['ignored-range', '416', 'bad-etag', 'bad-partial'] as const)(
    'recovers when continuation reports %s',
    async (kind) => {
      const prefix = bytes.length / 2;
      const attempts: (string | undefined)[] = [];
      const { url, dir, asset } = await fixture((req, res) => {
        attempts.push(req.headers.range);
        if (attempts.length === 1) truncateConnection(res, prefix);
        else if (!req.headers.range || kind === 'ignored-range') send(res, 0);
        else if (kind === '416') res.writeHead(416, { 'Content-Range': 'bytes */' + bytes.length }).end();
        else if (kind === 'bad-etag') send(res, prefix, '"changed"');
        else {
          const partial = fs.readdirSync(dir).find((file) => /^binary\.partial-[a-f0-9]+$/.test(file));
          if (!partial) throw new Error('missing partial');
          const fd = fs.openSync(path.join(dir, partial), 'r+');
          fs.writeSync(fd, Buffer.from([bytes[0] ^ 255]), 0, 1, 0);
          fs.closeSync(fd);
          send(res, prefix);
        }
      });
      const target = await download({ ...asset, url }, dir, 'binary', { env }, () => {});
      expect(attempts).toEqual([undefined, 'bytes=' + prefix + '-', ...(kind === 'ignored-range' ? [] : [undefined])]);
      expect(fs.readFileSync(target).equals(bytes)).toBe(true);
    },
    12_000,
  );

  it('retains a cancellable transfer and resumes it from a new installer invocation', async () => {
    const prefix = bytes.length / 2;
    const attempts: (string | undefined)[] = [];
    const cancel = new AbortController();
    const { url, dir, asset } = await fixture((req, res) => {
      attempts.push(req.headers.range);
      if (attempts.length === 1) {
        res.writeHead(200, { ETag: '"stable"', 'Content-Length': bytes.length });
        res.write(bytes.subarray(0, prefix));
      } else send(res, Number(req.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0));
    });
    await expect(
      download({ ...asset, url }, dir, 'binary', { env, signal: cancel.signal }, (count) => {
        if (count >= prefix - 32 * 1024) cancel.abort();
      }),
    ).rejects.toThrow();
    expect(fs.existsSync(path.join(dir, 'binary'))).toBe(false);
    const target = await download({ ...asset, url }, dir, 'binary', { env }, () => {});
    expect(attempts).toHaveLength(2);
    const resumeAt = Number(attempts[1]?.match(/^bytes=(\d+)-$/)?.[1]);
    expect(resumeAt).toBeGreaterThanOrEqual(prefix - 32 * 1024);
    expect(resumeAt).toBeLessThanOrEqual(prefix);
    expect(fs.readFileSync(target).equals(bytes)).toBe(true);
  }, 12_000);

  it('verifies a complete legacy partial before making any network request', async () => {
    let calls = 0;
    const { url, dir, asset } = await fixture((_req, res) => {
      calls++;
      send(res, 0);
    });
    fs.writeFileSync(path.join(dir, 'binary.partial'), bytes);
    const target = await download({ ...asset, url }, dir, 'binary', { env }, () => {});
    expect(fs.readFileSync(target).equals(bytes)).toBe(true);
    expect(calls).toBe(0);
  });

  it('retries 429 and 503 with bounded delay and stops on a permanent HTTP error', async () => {
    const failures: string[] = [];
    let calls = 0;
    const { url, dir, asset } = await fixture((_req, res) => {
      calls++;
      res.writeHead(calls === 1 ? 429 : calls === 2 ? 503 : 401, { 'Retry-After': '0' }).end();
    });
    await expect(
      download(
        { ...asset, url },
        dir,
        'binary',
        {
          env,
          downloadProgress(p) {
            if (p.error) failures.push(p.error);
          },
        },
        () => {},
      ),
    ).rejects.toThrow('HTTP 401');
    expect(failures).toEqual(['下载源限流（HTTP 429）', '下载源返回 HTTP 503']);
    expect(calls).toBe(3);
    expect(fs.existsSync(path.join(dir, 'binary'))).toBe(false);
  }, 12_000);

  it('does not carry a partial to a different source', async () => {
    const requests: { url?: string; range?: string }[] = [];
    const { url, dir, asset } = await fixture((req, res) => {
      requests.push({ url: req.url, range: req.headers.range });
      if (requests.length === 1) truncateConnection(res, bytes.length / 2);
      else if (req.url === '/asset') res.writeHead(404).end();
      else send(res, 0);
    });
    const alternate = new URL('/alternate', url).href;
    const target = await download({ ...asset, url }, dir, 'binary', { env }, () => {}, [alternate]);
    expect(requests).toEqual([
      { url: '/asset', range: undefined },
      { url: '/asset', range: 'bytes=' + bytes.length / 2 + '-' },
      { url: '/alternate', range: undefined },
    ]);
    expect(fs.readFileSync(target).equals(bytes)).toBe(true);
  }, 12_000);
});

it.each([
  [5, 'proxy', false],
  [6, 'dns', true],
  [23, 'disk', false],
  [28, 'timeout', true],
  [35, 'connection', true],
  [56, 'connection', true],
  [60, 'tls', false],
] as const)('classifies curl exit %s as %s', (exit, kind, retryable) => {
  expect(classifyTransfer(exit, { status: 0 })).toMatchObject({ kind, retryable });
});
