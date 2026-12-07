import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as review from '@onset/engine/review';
import { describe, expect, it } from 'vitest';
import { currentEnvironment } from './cli';
import { hasFfmpeg, makeClip, Buffer as OutBuffer, run, runIn, setenv, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps, toolCategory } from './toolsmcp_policy';

function payloadBytes(tools: ReturnType<typeof describeTools>): number {
  const wire = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
  return Buffer.byteLength(JSON.stringify(wire), 'utf8');
}

function makePatternPngBase64(invert = false): string {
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
    let c = 0xffffffff;
    const body = Buffer.concat([t, data]);
    for (let i = 0; i < body.length; i++) c = crcTable[(c ^ body[i]!) & 0xff]! ^ (c >>> 8);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  };
  const w = 64;
  const h = 36;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const lit = ((x >> 3) + (y >> 3)) % 2 === (invert ? 1 : 0);
      const v = lit ? 220 : 40;
      raw[row + 1 + x * 3] = v;
      raw[row + 1 + x * 3 + 1] = v;
      raw[row + 1 + x * 3 + 2] = v;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

function writeFakeCdpBrowser(dir: string): string {
  const pngA = makePatternPngBase64(false);
  const pngB = makePatternPngBase64(true);
  const script = path.join(dir, 'fake-cdp.cjs');
  fs.writeFileSync(
    script,
    `const net = require('node:net');
const reader = new net.Socket({ fd: 3, readable: true, writable: false });
const writer = new net.Socket({ fd: 4, readable: false, writable: true });
const send = (obj) => writer.write(JSON.stringify(obj) + '\\0');
let shotIdx = 0;
let buf = Buffer.alloc(0);
reader.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (let end = buf.indexOf(0); end !== -1; end = buf.indexOf(0)) {
    const msg = JSON.parse(buf.subarray(0, end).toString('utf8'));
    buf = buf.subarray(end + 1);
    if (msg.method === 'Browser.getVersion') send({ id: msg.id, result: { product: 'FakeCDP/1.0' } });
    else if (msg.method === 'Target.createTarget') send({ id: msg.id, result: { targetId: 't1' } });
    else if (msg.method === 'Target.attachToTarget') send({ id: msg.id, result: { sessionId: 's1' } });
    else if (msg.method === 'Page.navigate') {
      send({ id: msg.id, result: { frameId: 'f1' } });
      setImmediate(() => send({ method: 'Page.loadEventFired', sessionId: 's1', params: {} }));
    } else if (msg.method === 'Runtime.evaluate') {
      const expr = String(msg.params && msg.params.expression || '');
      if (expr.includes('buildReady')) send({ id: msg.id, result: { result: { value: true } } });
      else send({ id: msg.id, result: { result: { value: { frame: shotIdx * 10, at_seconds: shotIdx / 3, texts: [], safe_area: null, heroes: [], runtime_errors: [] } } } });
    } else if (msg.method === 'Page.captureScreenshot') {
      const data = shotIdx % 2 === 0 ? ${JSON.stringify(pngA)} : ${JSON.stringify(pngB)};
      shotIdx++;
      send({ id: msg.id, result: { data } });
    } else if (msg.method === 'Browser.close') {
      send({ id: msg.id, result: {} });
      setImmediate(() => process.exit(0));
    } else {
      send({ id: msg.id, result: {} });
    }
  }
});
reader.on('close', () => process.exit(0));
`,
  );
  const wrapper = path.join(dir, 'onset-fake-cdp');
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return wrapper;
}

describe('Wave 4-B CLI & MCP integration (+0 B compact core budget)', () => {
  it('keeps media_film_metrics outside CompactCoreOps and adds zero params to compact core ops', () => {
    expect(CompactCoreOps.has('media_film_metrics')).toBe(false);
    expect(CompactCoreOps.has('sfx_render_events')).toBe(false);
    expect(CompactCoreOps.has('scene_qa_probe')).toBe(false);
    expect(toolCategory('media_film_metrics').id).toBe('media');

    const catalog = describeToolCatalog('orchestrator');
    expect(catalog.exposed.map((t) => t.name)).not.toContain('media_film_metrics');
    expect(catalog.all.map((t) => t.name)).toContain('media_film_metrics');
    expect(describeTools('renderer').map((t) => t.name)).not.toContain('media_film_metrics');
    // 紧凑核心体积严守预算
    expect(payloadBytes(catalog.exposed)).toBeLessThan(24_000);
  });

  it.skipIf(process.platform === 'win32')(
    'generates a labeled 2x3 contact sheet directly from scene_qa_probe screenshots',
    async () => {
      const dir = tempDir();
      fs.writeFileSync(
        path.join(dir, 'scene.json'),
        '{"id":"s1","duration_seconds":2,"output":"s1.mp4","transcript":"transcript.srt","text":"内容"}',
      );
      fs.writeFileSync(path.join(dir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:02,000\n内容\n');
      fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas:\n  width_px: 640\n  height_px: 360\n  fps: 30\n---\n');
      fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><h1>Test</h1></body></html>');
      const browserDir = tempDir();
      setenv('ONSET_BROWSER', writeFakeCdpBrowser(browserDir));

      const sheetPath = path.join(dir, '.onset', 'qa-sheet.png');
      const reportPath = path.join(dir, '.onset', 'qa-report.json');
      const res = await runIn(dir, [
        'scene',
        'qa-probe',
        '.',
        '--frames',
        '0,12,24,36,48,59',
        '--contact-sheet',
        sheetPath,
        '--report-json',
        reportPath,
      ]);
      expect(res.code, res.out).toBe(0);
      expect(res.out).toContain('探针联系表：');
      expect(fs.existsSync(sheetPath)).toBe(true);
      const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      expect(report.contact_sheet.columns).toBe(3);
      expect(report.contact_sheet.rows).toBe(2);
      expect(report.contact_sheet.tiles).toHaveLength(6);
      expect(report.contact_sheet.tiles[0].badge).toBe('#1 F0 0.00s');
    },
  );

  it.skipIf(!hasFfmpeg)('runs media film-metrics CLI and surfaces summary in review.json automatically', async () => {
    const dir = tempDir();
    const clip = path.join(dir, 'clip.mp4');
    makeClip(clip, 'testsrc=size=160x120:rate=30:duration=2');
    const reviewDir = path.join(dir, 'review');
    fs.mkdirSync(reviewDir, { recursive: true });
    const fmOut = path.join(reviewDir, 'film-metrics.json');

    const out = new OutBuffer();
    const errOut = new OutBuffer();
    const code = await run(
      ['media', 'film-metrics', clip, '--cut-frames', '30', '--attention-holds', '0:5', '--out', fmOut],
      out,
      errOut,
    );
    expect(code, errOut.text).toBe(0);
    expect(out.text).toContain('视觉指标完成');
    expect(fs.existsSync(fmOut)).toBe(true);

    const tc = mediaprobe.newToolchain(currentEnvironment());
    const rev = review.run(tc, {
      video: clip,
      fps: 30,
      silent: true,
      outDir: reviewDir,
    });
    expect(rev.ok).toBe(true);
    expect(rev.film_metrics).toBeDefined();
    expect(rev.film_metrics?.total_frames).toBe(60);
    expect(rev.cut_continuity).toHaveLength(1);
    // 联系表由带徽章的 labeledContactSheet 生成
    expect(rev.sheets.length).toBeGreaterThan(0);
    expect(fs.existsSync(rev.sheets[0]!.image)).toBe(true);
  });

  it.skipIf(!hasFfmpeg)('runs sfx render-events with telemetry and --normalize-loudness toward -14 LUFS', async () => {
    const root = tempDir();
    const s1Dir = path.join(root, 'scenes/scene-001');
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.writeFileSync(path.join(root, 'frame.md'), '---\ncanvas: {width_px: 320, height_px: 240, fps: 30}\n---\n');
    fs.writeFileSync(
      path.join(s1Dir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 3,
        timing: { fps: 30, start_frame: 0, end_frame_exclusive: 90 },
      }),
    );
    fs.writeFileSync(
      path.join(s1Dir, 'sfx-events.json'),
      JSON.stringify({
        schema: 1,
        ambience: { preset: 'room-tone-warm', gain_db: -32 },
        telemetry: {
          stride_frames: 30,
          cameraSpeed: [0.1, 0.7, 0.3],
          ambientOcclusion: [0.6, 0.2, 0.4],
          energy: [0.3, 0.8, 0.5],
        },
        events: [{ frame: 15, preset: 'whoosh', gain_db: -10 }],
      }),
    );

    const out = new OutBuffer();
    const errOut = new OutBuffer();
    const code = await run(
      ['sfx', 'render-events', '--project-root', root, '--normalize-loudness', '--target-lufs', '-14'],
      out,
      errOut,
    );
    expect(code, errOut.text).toBe(0);
    expect(out.text).toContain('LUFS');

    const report = JSON.parse(fs.readFileSync(path.join(root, 'production/audio/foley-report.json'), 'utf8'));
    expect(Math.abs(report.integrated_lufs - -14)).toBeLessThanOrEqual(1.5);
    expect(report.lra_lu).toBeGreaterThanOrEqual(0);
    expect(report.loudness_passed).toBe(true);
    expect(report.true_peak_dbtp).toBeLessThanOrEqual(-1.5);
  });
});
