import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildQAProbeReport,
  decodePngGrayStats,
  defaultSampleFrames,
  evaluateBlankFrame,
  evaluateFrameSample,
  evaluateHeroFrustum,
  evaluateSafeAreaOverflow,
  evaluateStaticFrames,
  evaluateTextOverlaps,
  PipeCDPTransport,
  probeScene,
  type RawHeroSample,
  type RawSafeArea,
  type RawTextBox,
  resolveServedFile,
  startSceneStaticServer,
  writeQAProbeReportJSON,
} from './index';

const tempDirs: string[] = [];
function makeTempDir(prefix = 'onset-sceneqa-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** 构造最小合法 8-bit RGB PNG（仅用于单测，无外部依赖）。 */
function makeSolidOrPatternPng(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number],
): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'latin1');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0; // filter None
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
function perspectiveViewProj(camZ: number, fovDeg = 50, aspect = 16 / 9, near = 0.1, far = 100): number[] {
  const f = 1 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);
  // projectionMatrix * translate(0, 0, -camZ)（列主序）
  const p00 = f / aspect;
  const p11 = f;
  const p22 = (far + near) * nf;
  const p23 = 2 * far * near * nf;
  return [p00, 0, 0, 0, 0, p11, 0, 0, 0, 0, p22, -1, 0, 0, p22 * -camZ + p23, camZ];
}

function box(
  overrides: Partial<RawTextBox> & {
    node_id: number;
    selector: string;
    left: number;
    top: number;
    width: number;
    height: number;
  },
): RawTextBox {
  return {
    ancestor_ids: [],
    text: '示例文字',
    right: overrides.left + overrides.width,
    bottom: overrides.top + overrides.height,
    is_subtitle: false,
    ...overrides,
  };
}

describe('sceneqa pure evaluators', () => {
  it('computes default sample frames across scene length', () => {
    expect(defaultSampleFrames(90)).toEqual([0, 22, 45, 67, 89]);
    expect(defaultSampleFrames(1)).toEqual([0]);
  });

  it('detects body/body (>12%) and body/subtitle (>2%) overlaps while excluding parent-child and same-subtitle pairs', () => {
    const parent = box({ node_id: 1, selector: '#card', left: 200, top: 200, width: 400, height: 100 });
    const child = box({
      node_id: 2,
      ancestor_ids: [1],
      selector: '#card-title',
      left: 210,
      top: 210,
      width: 200,
      height: 40,
    });
    // 正文与正文仅重叠 10%（<=12%，不报错）
    const nearA = box({ node_id: 3, selector: '#a', left: 200, top: 400, width: 100, height: 100 });
    const nearB = box({ node_id: 4, selector: '#b', left: 290, top: 400, width: 100, height: 100 });
    // 同字幕容器两行（排除）
    const sub1 = box({
      node_id: 5,
      selector: '.sub-l1',
      left: 300,
      top: 880,
      width: 400,
      height: 40,
      is_subtitle: true,
      subtitle_group: 'sub-1',
    });
    const sub2 = box({
      node_id: 6,
      selector: '.sub-l2',
      left: 300,
      top: 900,
      width: 400,
      height: 40,
      is_subtitle: true,
      subtitle_group: 'sub-1',
    });
    expect(evaluateTextOverlaps(0, [parent, child, nearA, nearB, sub1, sub2])).toEqual([]);

    // 正文与正文重叠 30% -> error
    const overlapB = box({ node_id: 7, selector: '#overlap', left: 270, top: 400, width: 100, height: 100 });
    const bodyIssues = evaluateTextOverlaps(12, [nearA, overlapB]);
    expect(bodyIssues).toHaveLength(1);
    expect(bodyIssues[0]).toMatchObject({ code: 'qa.text_overlap', severity: 'error', frame: 12 });

    // 正文压住字幕 5% (>2%) -> error
    const bodyHitSub = box({ node_id: 8, selector: '#cta', left: 300, top: 842, width: 400, height: 40 });
    const subIssues = evaluateTextOverlaps(30, [bodyHitSub, sub1]);
    expect(subIssues).toHaveLength(1);
    expect(subIssues[0]?.metric?.subtitle_collision).toBe(true);
  });

  it('checks safe_area overflow with 4px tolerance for body and subtitles', () => {
    const safeArea: RawSafeArea = {
      width_px: 1920,
      height_px: 1080,
      critical_text: { left: 160, top: 96, right: 1760, bottom: 880 },
      subtitles: { left: 240, top: 840, right: 1680, bottom: 990 },
    };
    const withinTol = box({ node_id: 1, selector: '#ok', left: 157, top: 96, width: 300, height: 60 });
    const overflowBody = box({ node_id: 2, selector: '#wide', left: 1500, top: 200, width: 300, height: 60 }); // right=1800 -> +40px
    const overflowSub = box({
      node_id: 3,
      selector: '.scene-kit-caption-line',
      left: 400,
      top: 960,
      width: 500,
      height: 50, // bottom=1010 -> +20px
      is_subtitle: true,
    });
    const issues = evaluateSafeAreaOverflow(5, [withinTol, overflowBody, overflowSub], safeArea);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatchObject({ code: 'qa.safe_area_overflow', severity: 'error', selector: '#wide' });
    expect(issues[0]?.message).toContain('right +40px');
    expect(issues[1]).toMatchObject({
      code: 'qa.safe_area_overflow',
      severity: 'error',
      selector: '.scene-kit-caption-line',
    });
    expect(issues[1]?.message).toContain('bottom +20px');
  });

  it('separates top broadcast header margin (warn) from viewport clipping, collisions, and strictBroadcast (error)', () => {
    const safeArea: RawSafeArea = {
      width_px: 1920,
      height_px: 1080,
      critical_text: { left: 160, top: 48, right: 1760, bottom: 880 },
      subtitles: { left: 240, top: 840, right: 1680, bottom: 990 },
    };
    const headerTop = box({ node_id: 10, selector: 'header.crumb', left: 200, top: 18, width: 320, height: 28 });
    const warnIssues = evaluateSafeAreaOverflow(0, [headerTop], safeArea);
    expect(warnIssues).toHaveLength(1);
    expect(warnIssues[0]).toMatchObject({
      code: 'qa.safe_area_overflow',
      severity: 'warn',
      selector: 'header.crumb',
      metric: { viewport_clip: false, broadcast_header_margin: true },
    });

    // 开启严格广电模式时仍为 error。
    const strictIssues = evaluateSafeAreaOverflow(0, [headerTop], safeArea, { strictBroadcast: true });
    expect(strictIssues).toHaveLength(1);
    expect(strictIssues[0]?.severity).toBe('error');

    // 真正越出视口顶部 (< 0) 必须为 error。
    const clippedTop = box({ node_id: 11, selector: '#clipped-top', left: 200, top: -16, width: 300, height: 40 });
    const clipIssues = evaluateSafeAreaOverflow(0, [clippedTop], safeArea);
    expect(clipIssues).toHaveLength(1);
    expect(clipIssues[0]).toMatchObject({
      code: 'qa.safe_area_overflow',
      severity: 'error',
      metric: { viewport_clip: true, broadcast_header_margin: false },
    });

    // 顶部页眉与另一文字碰撞时不为无碰撞页眉，保持 error。
    const collideHeader = box({ node_id: 12, selector: '#collide', left: 220, top: 20, width: 200, height: 28 });
    const collisionIssues = evaluateSafeAreaOverflow(0, [headerTop, collideHeader], safeArea);
    expect(collisionIssues.every((i) => i.severity === 'error')).toBe(true);
  });

  it('evaluates 3D frustum projection: visible, out-of-frustum, tiny, severe clip/near error, minor clip warn, and NaN', () => {
    const vp = perspectiveViewProj(10);
    const centered: RawHeroSample = {
      id: 'cube',
      nan_transform: false,
      box_min: [-1, -1, -1],
      box_max: [1, 1, 1],
      view_projection: vp,
    };
    const offRight: RawHeroSample = {
      id: 'escaped',
      nan_transform: false,
      box_min: [40, -1, -1],
      box_max: [42, 1, 1],
      view_projection: vp,
    };
    const tiny: RawHeroSample = {
      id: 'ant',
      nan_transform: false,
      box_min: [-0.05, -0.05, -0.05],
      box_max: [0.05, 0.05, 0.05],
      view_projection: vp,
    };
    const severeClip: RawHeroSample = {
      id: 'side',
      nan_transform: false,
      box_min: [6.5, -1, -1],
      box_max: [12, 1, 1],
      view_projection: vp,
    };
    const minorClip: RawHeroSample = {
      id: 'graze',
      nan_transform: false,
      box_min: [5.5, -1, -1],
      box_max: [8.3, 1, 1],
      view_projection: vp,
    };
    const nearPierce: RawHeroSample = {
      id: 'near-pierce',
      nan_transform: false,
      box_min: [-1, -1, 8.5],
      box_max: [1, 1, 10.5],
      view_projection: vp,
    };
    const broken: RawHeroSample = { id: 'nan-mesh', nan_transform: true };

    expect(evaluateHeroFrustum(0, [centered])).toEqual([]);
    expect(evaluateHeroFrustum(0, [])).toEqual([]);

    const outIssues = evaluateHeroFrustum(10, [offRight]);
    expect(outIssues).toHaveLength(1);
    expect(outIssues[0]).toMatchObject({ code: 'qa.frustum_out', severity: 'error', selector: '3d:escaped' });

    const tinyIssues = evaluateHeroFrustum(10, [tiny]);
    expect(tinyIssues).toHaveLength(1);
    expect(tinyIssues[0]).toMatchObject({ code: 'qa.frustum_out', severity: 'error', selector: '3d:ant' });

    const severeIssues = evaluateHeroFrustum(10, [severeClip]);
    expect(severeIssues).toHaveLength(1);
    expect(severeIssues[0]).toMatchObject({ code: 'qa.frustum_clip', severity: 'error', selector: '3d:side' });

    const nearIssues = evaluateHeroFrustum(10, [nearPierce]);
    expect(nearIssues).toHaveLength(1);
    expect(nearIssues[0]).toMatchObject({ code: 'qa.frustum_clip', severity: 'error', selector: '3d:near-pierce' });

    const minorIssues = evaluateHeroFrustum(10, [minorClip]);
    expect(minorIssues).toHaveLength(1);
    expect(minorIssues[0]).toMatchObject({ code: 'qa.frustum_clip', severity: 'warn', selector: '3d:graze' });

    const nanIssues = evaluateHeroFrustum(10, [broken]);
    expect(nanIssues).toHaveLength(1);
    expect(nanIssues[0]).toMatchObject({ code: 'qa.nan_transform', severity: 'error', selector: '3d:nan-mesh' });
  });

  it('evaluates temporal static frames only on dynamic multi-frame scenes with >=2 non-initial samples', () => {
    const frozen = evaluateStaticFrames({ totalFrames: 90, frames: [0, 30, 60], adjacentDiffs: [0, 0.12] });
    expect(frozen).toMatchObject({ code: 'qa.static_frame', severity: 'error', frame: 60 });

    expect(evaluateStaticFrames({ totalFrames: 90, frames: [0, 30, 60], adjacentDiffs: [0.05, 0.4] })).toBeNull();
    expect(evaluateStaticFrames({ totalFrames: 90, frames: [0, 30], adjacentDiffs: [0] })).toBeNull();
    expect(evaluateStaticFrames({ totalFrames: 1, frames: [0], adjacentDiffs: [] })).toBeNull();
    expect(
      evaluateStaticFrames({ totalFrames: 90, frames: [0, 30, 60], adjacentDiffs: [0, 0], allowStatic: true }),
    ).toBeNull();
  });

  it('flags pure black PNG as blank but never flags a dark cover with sparse white title text', () => {
    const black = makeSolidOrPatternPng(64, 64, () => [0, 0, 0]);
    const blackStats = decodePngGrayStats(black, 0);
    const blackEval = evaluateBlankFrame(0, blackStats);
    expect(blackEval.entry.blank).toBe(true);
    expect(blackEval.issue).toMatchObject({ code: 'qa.blank_frame', severity: 'error', frame: 0 });

    // 深色底 (#0d0f14) + 仅占约 2.5% 像素的白色标题条 -> 标准差远高于 2.0，绝不误杀。
    const darkCover = makeSolidOrPatternPng(128, 128, (x, y) =>
      x >= 24 && x < 104 && y >= 58 && y < 64 ? [245, 245, 245] : [13, 15, 20],
    );
    const coverStats = decodePngGrayStats(darkCover, 0);
    const coverEval = evaluateBlankFrame(0, coverStats);
    expect(coverStats.stddev).toBeGreaterThan(20);
    expect(coverEval.entry.blank).toBe(false);
    expect(coverEval.issue).toBeNull();
  });

  it('deduplicates runtime exceptions reported by both CDP and window.onerror', () => {
    const res = evaluateFrameSample(
      {
        frame: 0,
        at_seconds: 0,
        texts: [],
        safe_area: null,
        heroes: [],
        runtime_errors: [
          { kind: 'exception', message: 'Uncaught ReferenceError: foo is not defined' },
          { kind: 'exception', message: 'foo is not defined' },
          { kind: 'webglcontextlost', message: 'WebGL context lost on #c', source: '#c' },
        ],
      },
      null,
    );
    expect(res.issues).toHaveLength(2);
    expect(res.issues.map((i) => i.code)).toEqual(['qa.runtime_error', 'qa.runtime_error']);
  });
});

describe('sceneqa static server & CDP pipe protocol', () => {
  it('blocks directory escape and unmanaged symlinks while allowing project .onset/resources pool links', async () => {
    const project = makeTempDir('onset-qa-proj-');
    fs.writeFileSync(path.join(project, 'onset.conf'), 'RENDERER=codex\n');
    const pool = path.join(project, '.onset', 'resources');
    fs.mkdirSync(pool, { recursive: true });
    const pooled = path.join(pool, 'abc123');
    fs.writeFileSync(pooled, 'export const ok = 1;');

    const sceneDir = path.join(project, 'scenes', 'scene-001');
    fs.mkdirSync(path.join(sceneDir, 'vendor'), { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'index.html'), '<html>ok</html>');
    const outside = path.join(makeTempDir('onset-qa-out-'), 'secret.txt');
    fs.writeFileSync(outside, 'secret');

    const realScene = fs.realpathSync(sceneDir);
    const realPool = fs.realpathSync(pool);
    expect(resolveServedFile(realScene, realPool, '/index.html')).toBe(path.join(realScene, 'index.html'));
    expect(resolveServedFile(realScene, realPool, '/../secret.txt')).toBeNull();
    expect(resolveServedFile(realScene, realPool, '/%2e%2e/secret.txt')).toBeNull();

    if (process.platform !== 'win32') {
      fs.symlinkSync(outside, path.join(sceneDir, 'escape.txt'));
      fs.symlinkSync(path.relative(path.join(sceneDir, 'vendor'), pooled), path.join(sceneDir, 'vendor', 'lib.js'));
      expect(resolveServedFile(realScene, realPool, '/escape.txt')).toBeNull();
      expect(resolveServedFile(realScene, realPool, '/vendor/lib.js')).toBe(fs.realpathSync(pooled));
    }

    const server = await startSceneStaticServer(sceneDir);
    try {
      const okRes = await fetch(`${server.baseUrl}/index.html`);
      expect(okRes.status).toBe(200);
      expect(await okRes.text()).toContain('ok');
      const badRes = await fetch(`${server.baseUrl}/..%2f..%2fonset.conf`);
      expect(badRes.status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('drives full NUL-delimited PipeCDPTransport lifecycle through probeScene', async () => {
    const dir = makeTempDir('onset-qa-pipe-');
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><h1>Hi</h1></body></html>');
    const blackPng = makeSolidOrPatternPng(16, 16, () => [0, 0, 0]).toString('base64');

    const report = await probeScene({
      sceneDir: dir,
      frames: [0],
      fps: 30,
      widthPx: 640,
      heightPx: 360,
      connect: async () => {
        const toFake = new PassThrough();
        const fromFake = new PassThrough();
        let buf = '';
        toFake.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          for (let end = buf.indexOf('\0'); end !== -1; end = buf.indexOf('\0')) {
            const msg = JSON.parse(buf.slice(0, end)) as { id: number; method: string; sessionId?: string };
            buf = buf.slice(end + 1);
            const send = (payload: Record<string, unknown>) => fromFake.write(JSON.stringify(payload) + '\0');
            if (msg.method === 'Target.createTarget') send({ id: msg.id, result: { targetId: 't1' } });
            else if (msg.method === 'Target.attachToTarget') send({ id: msg.id, result: { sessionId: 's1' } });
            else if (msg.method === 'Page.navigate') {
              send({ id: msg.id, result: { frameId: 'f1' } });
              setImmediate(() => {
                send({
                  method: 'Runtime.exceptionThrown',
                  sessionId: 's1',
                  params: {
                    exceptionDetails: { text: 'Uncaught', exception: { description: 'Error: synthetic boom' } },
                  },
                });
                send({ method: 'Page.loadEventFired', sessionId: 's1', params: {} });
              });
            } else if (msg.method === 'Runtime.evaluate') {
              send({
                id: msg.id,
                result: {
                  result: {
                    value: { frame: 0, at_seconds: 0, texts: [], safe_area: null, heroes: [], runtime_errors: [] },
                  },
                },
              });
            } else if (msg.method === 'Page.captureScreenshot') {
              send({ id: msg.id, result: { data: blackPng } });
            } else {
              send({ id: msg.id, result: {} });
            }
          }
        });
        return new PipeCDPTransport(toFake, fromFake, async () => {
          toFake.end();
          fromFake.end();
        });
      },
    });

    expect(report.ok).toBe(false);
    expect(report.errors.map((e) => e.code).sort()).toEqual(['qa.blank_frame', 'qa.runtime_error']);

    const dest = path.join(dir, 'qa-report.json');
    writeQAProbeReportJSON(report, dest);
    const saved = JSON.parse(fs.readFileSync(dest, 'utf8'));
    expect(saved.schema).toBe(1);
    expect(saved.schema_version).toBe(1);
    expect(saved.ok).toBe(false);
    expect(saved.passed).toBe(false);
    expect(saved.frames_checked).toEqual([0]);
    expect(typeof saved.elapsed_ms).toBe('number');
  });

  it('builds report splitting errors and warnings cleanly', () => {
    const r = buildQAProbeReport(
      '/tmp/s',
      'index.html',
      [0],
      12,
      [{ code: 'qa.frustum_clip', severity: 'warn', frame: 0, message: 'clipped' }],
      [],
    );
    expect(r.schema).toBe(1);
    expect(r.ok).toBe(true);
    expect(r.passed).toBe(true);
    expect(r.warnings).toHaveLength(1);
    expect(r.errors).toHaveLength(0);
  });
});
