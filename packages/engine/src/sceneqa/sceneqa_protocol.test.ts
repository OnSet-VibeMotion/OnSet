import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decodePngGrayStats,
  evaluateBlankFrame,
  evaluateHeroFrustum,
  PipeCDPTransport,
  probeScene,
  startSceneStaticServer,
} from './index';

const tempDirs: string[] = [];
function makeTempDir(prefix = 'onset-sceneqa-proto-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makePng(width: number, height: number, pixelAt: (x: number, y: number) => [number, number, number]): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const t = Buffer.from(type, 'latin1');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([t, data]);
    let c = 0xffffffff;
    for (let i = 0; i < body.length; i++) c = crcTable[(c ^ body[i]!) & 0xff]! ^ (c >>> 8);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelAt(x, y);
      raw[row + 1 + x * 3] = r;
      raw[row + 1 + x * 3 + 1] = g;
      raw[row + 1 + x * 3 + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 构造简单透视相机投影矩阵（沿 -Z 观察，原点在 (0, 0, camZ)）。 */
function perspectiveViewProj(camZ: number, fovDeg = 90, aspect = 1, near = 1, far = 100): number[] {
  const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);
  const p00 = f / aspect;
  const p11 = f;
  const p22 = (far + near) * nf;
  const p23 = 2 * far * near * nf;
  return [p00, 0, 0, 0, 0, p11, 0, 0, 0, 0, p22, -1, 0, 0, p22 * -camZ + p23, camZ];
}

describe('sceneqa robustness & CodeRabbit regressions', () => {
  it('rejects in-flight send and runs cleanup when PipeCDPTransport writer errors while reader stays open', async () => {
    const writer = new PassThrough();
    const reader = new PassThrough();
    let cleaned = 0;
    const transport = new PipeCDPTransport(writer, reader, async () => {
      cleaned += 1;
    });
    const inflight = transport.send('Browser.getVersion');
    writer.emit('error', new Error('broken pipe'));
    await expect(inflight).rejects.toThrow('broken pipe');
    await transport.close();
    expect(cleaned).toBe(1);
    reader.end();
  });

  it('handles frustum empty straddling intersection, enclosing box, and near-plane clipping (~24% visible screen area)', () => {
    // near=1, far=10, fov=90, aspect=1 -> 视锥内 z∈[-10,-1] 且 |x|<=|z|, |y|<=|z|。
    const vp = perspectiveViewProj(0, 90, 1, 1, 10);
    // straddle-out：角点 (11,-1,-15) 通过右平面 (x=11<=15)，角点 (11,-1,-5) 通过远平面 (z=-5>=-10)，
    // 6 个单平面都有角点通过，但无任何点同时满足右平面与远平面，必须靠联合多面体裁剪判空 -> frustum_out。
    const emptyStraddle = evaluateHeroFrustum(0, [
      { id: 'straddle-out', nan_transform: false, box_min: [11, -1, -15], box_max: [13, 1, -5], view_projection: vp },
    ]);
    expect(emptyStraddle).toHaveLength(1);
    expect(emptyStraddle[0]).toMatchObject({ code: 'qa.frustum_out', severity: 'error' });

    // 包围盒完全包围整个相机视锥：逐平面裁剪生成封闭截面后完整覆盖 [-1,1]^2 (screen_ratio = 1.0) -> frustum_clip 而非 frustum_out。
    const enclosing = evaluateHeroFrustum(0, [
      {
        id: 'enclosing-room',
        nan_transform: false,
        box_min: [-50, -50, -50],
        box_max: [50, 50, 50],
        view_projection: vp,
      },
    ]);
    expect(enclosing).toHaveLength(1);
    expect(enclosing[0]).toMatchObject({ code: 'qa.frustum_clip', severity: 'error' });
    expect(Number(enclosing[0]?.metric?.screen_ratio)).toBeCloseTo(1, 2);

    // 穿越近裁剪面 z=-1：x∈[0, 0.98], y∈[0, 0.98], z∈[-2, 0.5] -> 近面截面占画幅 ~24% -> frustum_clip (error)。
    const nearClipped = evaluateHeroFrustum(0, [
      { id: 'near-hero', nan_transform: false, box_min: [0, 0, -2], box_max: [0.98, 0.98, 0.5], view_projection: vp },
    ]);
    expect(nearClipped).toHaveLength(1);
    expect(nearClipped[0]).toMatchObject({ code: 'qa.frustum_clip', severity: 'error' });
    expect(Number(nearClipped[0]?.metric?.screen_ratio)).toBeGreaterThan(0.2);
    expect(Number(nearClipped[0]?.metric?.screen_ratio)).toBeLessThan(0.3);
  });

  it('detects a 1px horizontal white line at high resolution avoiding old 128-grid center rows', () => {
    // 512px 高：旧 128 网格中心行在 y=2, 6, 10, ...；在 y=1 放单行白线，旧点采样全黑 (stddev=0)，全像素统计准确检出非空白。
    const png = makePng(64, 512, (_x, y) => (y === 1 ? [255, 255, 255] : [0, 0, 0]));
    const stats = decodePngGrayStats(png, 0);
    expect(stats.stddev).toBeGreaterThan(2.0);
    expect(evaluateBlankFrame(0, stats).entry.blank).toBe(false);
  });

  it('serves pooled .onset/resources/<sha256> JS links with JavaScript Content-Type and rejects escaped pools', async () => {
    const project = makeTempDir('onset-qa-mime-');
    fs.writeFileSync(path.join(project, 'onset.conf'), 'RENDERER=codex\n');
    const pool = path.join(project, '.onset', 'resources');
    fs.mkdirSync(pool, { recursive: true });
    const blob = path.join(pool, 'deadbeef0123456789');
    fs.writeFileSync(blob, 'export const version = 1;\n');

    const sceneDir = path.join(project, 'scenes', 'scene-001');
    fs.mkdirSync(path.join(sceneDir, 'vendor'), { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'index.html'), '<html>ok</html>');

    if (process.platform !== 'win32') {
      fs.symlinkSync(
        path.relative(path.join(sceneDir, 'vendor'), blob),
        path.join(sceneDir, 'vendor', 'three.module.js'),
      );
      const server = await startSceneStaticServer(sceneDir);
      try {
        const res = await fetch(`${server.baseUrl}/vendor/three.module.js`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('application/javascript');
      } finally {
        await server.close();
      }
    }

    // 若 .onset/resources 自身是指向项目外的符号链接，绝不授权读取。
    if (process.platform !== 'win32') {
      const outsidePool = makeTempDir('onset-qa-extpool-');
      const secretBlob = path.join(outsidePool, 'secret');
      fs.writeFileSync(secretBlob, 'secret');
      const project2 = makeTempDir('onset-qa-proj2-');
      fs.writeFileSync(path.join(project2, 'onset.conf'), 'RENDERER=codex\n');
      fs.mkdirSync(path.join(project2, '.onset'), { recursive: true });
      fs.symlinkSync(outsidePool, path.join(project2, '.onset', 'resources'));
      const scene2 = path.join(project2, 'scenes', 's1');
      fs.mkdirSync(path.join(scene2, 'vendor'), { recursive: true });
      fs.symlinkSync(path.relative(path.join(scene2, 'vendor'), secretBlob), path.join(scene2, 'vendor', 'leak.js'));
      const srv2 = await startSceneStaticServer(scene2);
      try {
        const res = await fetch(`${srv2.baseUrl}/vendor/leak.js`);
        expect(res.status).toBe(404);
      } finally {
        await srv2.close();
      }
    }
  });

  it('rejects directory entry, navigation errorText, eval exceptionDetails, buildReady timeout, and drains late cdpErrors', async () => {
    const dir = makeTempDir('onset-qa-edge-');
    fs.mkdirSync(path.join(dir, 'subdir.html'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(dir, 'title#v2.html'), '<html><body>v2</body></html>');
    await expect(probeScene({ sceneDir: dir, entry: 'subdir.html', skipBlankCheck: true })).rejects.toThrow(
      '找不到指定的合法合成入口',
    );

    const makeMockConnect =
      (opts: { navError?: string; readyTimedOut?: boolean; evalException?: boolean; lateErrorOnClose?: boolean }) =>
      async () => {
        const toFake = new PassThrough();
        const fromFake = new PassThrough();
        let buf = '';
        toFake.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          for (let end = buf.indexOf('\0'); end !== -1; end = buf.indexOf('\0')) {
            const msg = JSON.parse(buf.slice(0, end)) as {
              id: number;
              method: string;
              params?: { expression?: string };
            };
            buf = buf.slice(end + 1);
            const send = (p: Record<string, unknown>) => fromFake.write(JSON.stringify(p) + '\0');
            if (msg.method === 'Target.createTarget') send({ id: msg.id, result: { targetId: 't1' } });
            else if (msg.method === 'Target.attachToTarget') send({ id: msg.id, result: { sessionId: 's1' } });
            else if (msg.method === 'Page.navigate') {
              send({
                id: msg.id,
                result: opts.navError ? { frameId: 'f1', errorText: opts.navError } : { frameId: 'f1' },
              });
              if (!opts.navError)
                setImmediate(() => send({ method: 'Page.loadEventFired', sessionId: 's1', params: {} }));
            } else if (msg.method === 'Runtime.evaluate') {
              const expr = String(msg.params?.expression ?? '');
              if (expr.includes('buildReady')) {
                send({
                  id: msg.id,
                  result: {
                    result: {
                      value: opts.readyTimedOut
                        ? { ok: false, timedOut: true, reason: 'buildReady timeout' }
                        : { ok: true, timedOut: false },
                    },
                  },
                });
              } else if (opts.evalException) {
                send({
                  id: msg.id,
                  result: { exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: eval boom' } } },
                });
              } else {
                send({
                  id: msg.id,
                  result: {
                    result: {
                      value: { frame: 0, at_seconds: 0, texts: [], safe_area: null, heroes: [], runtime_errors: [] },
                    },
                  },
                });
              }
            } else if (msg.method === 'Target.closeTarget') {
              if (opts.lateErrorOnClose) {
                send({
                  method: 'Runtime.exceptionThrown',
                  sessionId: 's1',
                  params: {
                    exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: late tail error' } },
                  },
                });
              }
              send({ id: msg.id, result: {} });
            } else {
              send({ id: msg.id, result: {} });
            }
          }
        });
        return new PipeCDPTransport(toFake, fromFake, async () => {
          toFake.end();
          fromFake.end();
        });
      };

    await expect(
      probeScene({
        sceneDir: dir,
        frames: [0],
        skipBlankCheck: true,
        connect: makeMockConnect({ navError: 'net::ERR_FAILED' }),
      }),
    ).rejects.toThrow('net::ERR_FAILED');

    await expect(
      probeScene({
        sceneDir: dir,
        frames: [0],
        skipBlankCheck: true,
        connect: makeMockConnect({ readyTimedOut: true }),
      }),
    ).rejects.toThrow('buildReady timeout');

    const evalFail = await probeScene({
      sceneDir: dir,
      frames: [0],
      skipBlankCheck: true,
      connect: makeMockConnect({ evalException: true }),
    });
    expect(evalFail.ok).toBe(false);
    expect(evalFail.errors[0]?.code).toBe('qa.runtime_error');
    expect(evalFail.errors[0]?.message).toContain('eval boom');

    const lateErr = await probeScene({
      sceneDir: dir,
      frames: [0],
      skipBlankCheck: true,
      connect: makeMockConnect({ lateErrorOnClose: true }),
    });
    expect(lateErr.ok).toBe(false);
    expect(lateErr.errors.some((e) => e.message.includes('late tail error'))).toBe(true);

    // 含 # 的特殊入口文件名（title#v2.html）与普通 index.html 均使用同一段编码校验与导航，并在报告中保留原始文件名。
    const hashReport = await probeScene({
      sceneDir: dir,
      entry: 'title#v2.html',
      frames: [0],
      skipBlankCheck: true,
      connect: makeMockConnect({}),
    });
    expect(hashReport.ok).toBe(true);
    expect(hashReport.entry).toBe('title#v2.html');

    const indexReport = await probeScene({
      sceneDir: dir,
      entry: 'index.html',
      frames: [0],
      skipBlankCheck: true,
      connect: makeMockConnect({}),
    });
    expect(indexReport.ok).toBe(true);
    expect(indexReport.entry).toBe('index.html');
  });
});
