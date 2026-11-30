import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as hyperframes from '@onset/engine/hyperframes';
import { fakeCLI } from '@onset/engine/hyperframes/hftest';
import * as scene from '@onset/engine/scene';
import { buildQAProbeReport } from '@onset/engine/sceneqa';
import { describe, expect, it } from 'vitest';
import { runIn, setenv, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps, toolCategory } from './toolsmcp_policy';

// 2x2 黑白棋盘 PNG（灰度标准差 ≈ 127.5 >> 2.0，不触发黑帧；invert 可构造帧间运动变化）。
function makeCheckerboardPngBase64(invert = false): string {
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
  const ihdr = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
  const a = invert ? 255 : 0;
  const b = invert ? 0 : 255;
  const raw = Buffer.from([0, a, a, a, b, b, b, 0, b, b, b, a, a, a]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const patternedPngBase64 = makeCheckerboardPngBase64(false);
const patternedPngAltBase64 = makeCheckerboardPngBase64(true);

/** 写出一个遵循 onset-browser fd 3/4 NUL 分隔 CDP 管道协议的假浏览器，支持注入成功、重叠或静止样本。 */
function writeFakeCdpBrowser(dir: string, mode: 'clean' | 'overlap' | 'static'): string {
  const script = path.join(dir, 'fake-cdp-browser.cjs');
  const logFile = path.join(dir, 'cdp-calls.log');
  const texts =
    mode === 'overlap'
      ? [
          {
            node_id: 1,
            ancestor_ids: [],
            selector: '#title',
            text: '标题',
            left: 200,
            top: 850,
            right: 600,
            bottom: 910,
            width: 400,
            height: 60,
            is_subtitle: false,
          },
          {
            node_id: 2,
            ancestor_ids: [],
            selector: '.scene-kit-caption-line',
            text: '字幕',
            left: 200,
            top: 860,
            right: 600,
            bottom: 910,
            width: 400,
            height: 50,
            is_subtitle: true,
            subtitle_group: 's1',
          },
        ]
      : [
          {
            node_id: 1,
            ancestor_ids: [],
            selector: '#title',
            text: '标题',
            left: 200,
            top: 200,
            right: 600,
            bottom: 260,
            width: 400,
            height: 60,
            is_subtitle: false,
          },
        ];
  fs.writeFileSync(
    script,
    `const fs = require('node:fs');
const net = require('node:net');
fs.appendFileSync(${JSON.stringify(logFile)}, 'launch\\n');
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
      else send({ id: msg.id, result: { result: { value: { frame: 0, at_seconds: 0, texts: ${JSON.stringify(texts)}, safe_area: { width_px: 1920, height_px: 1080, critical_text: { left: 160, top: 96, right: 1760, bottom: 880 }, subtitles: { left: 240, top: 840, right: 1680, bottom: 990 } }, heroes: [], runtime_errors: [] } } } });
    } else if (msg.method === 'Page.captureScreenshot') {
      const data = ${JSON.stringify(mode)} === 'static' || shotIdx % 2 === 0
        ? ${JSON.stringify(patternedPngBase64)}
        : ${JSON.stringify(patternedPngAltBase64)};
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

function setupSceneFixture(): { dir: string; cliDir: string } {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'scene.json'),
    '{"id":"s1","duration_seconds":1,"output":"s1.mp4","transcript":"transcript.srt","text":"内容"}',
  );
  fs.writeFileSync(path.join(dir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:01,000\n内容\n');
  fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n');
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><h1 id="title">标题</h1></body></html>');
  const cliDir = tempDir();
  fakeCLI(cliDir);
  const script = path.join(cliDir, 'node_modules', 'hyperframes', 'cli.cjs');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(
    script,
    `const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync('.onset/commands.log', JSON.stringify(args) + '\\n');
if (args[0] === 'check') {
  console.log(JSON.stringify({ ok: true }));
} else {
  const out = args[args.indexOf('--output') + 1];
  const sheet = path.resolve(out, 'contact-sheet.jpg');
  const frames = args[args.indexOf('--at') + 1].split(',').map((t, i) => {
    const f = path.resolve(out, 'frame-' + i + '.png');
    fs.writeFileSync(f, Buffer.from(${JSON.stringify(patternedPngBase64)}, 'base64'));
    return { path: f, time: Number(t) };
  });
  fs.writeFileSync(sheet, 'sheet');
  console.log(JSON.stringify({ ok: true, contactSheets: [sheet], frames }));
}`,
  );
  if (process.platform !== 'win32') {
    fs.writeFileSync(hyperframes.cliBinary(cliDir), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, {
      mode: 0o755,
    });
  }
  setenv(hyperframes.CLIDirEnv, cliDir);
  return { dir, cliDir };
}

describe('scene_qa_probe CLI & preview integration', () => {
  it('registers scene_qa_probe outside CompactCoreOps with zero top-level MCP schema growth', () => {
    expect(CompactCoreOps.has('scene_qa_probe')).toBe(false);
    expect(toolCategory('scene_qa_probe').id).toBe('scene');
    const catalog = describeToolCatalog('orchestrator');
    expect(catalog.exposed.map((t) => t.name)).not.toContain('scene_qa_probe');
    expect(catalog.all.map((t) => t.name)).toContain('scene_qa_probe');
    expect(describeTools('renderer').map((t) => t.name)).not.toContain('scene_qa_probe');
  });

  it('validates frame bounds before spawning browser', async () => {
    const { dir } = setupSceneFixture();
    const bad = await runIn(dir, ['scene', 'qa-probe', '.', '--frames', '999']);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('0–29');
  });

  it.skipIf(process.platform === 'win32')('runs scene_qa_probe over CDP pipe and writes report JSON', async () => {
    const { dir } = setupSceneFixture();
    const browserDir = tempDir();
    setenv('ONSET_BROWSER', writeFakeCdpBrowser(browserDir, 'clean'));
    const reportFile = path.join(dir, '.onset', 'qa.json');
    const okRes = await runIn(dir, ['scene', 'qa-probe', '.', '--frames', '0,15', '--report-json', reportFile]);
    expect(okRes.code, okRes.out).toBe(0);
    expect(okRes.out).toContain('几何/视锥 QA 探针通过');
    expect(JSON.parse(fs.readFileSync(reportFile, 'utf8')).ok).toBe(true);

    setenv('ONSET_BROWSER', writeFakeCdpBrowser(browserDir, 'overlap'));
    const failRes = await runIn(dir, ['scene', 'qa-probe', '.', '--frames', '0', '--report-json', reportFile]);
    expect(failRes.code).toBe(1);
    expect(failRes.out).toContain('qa.text_overlap');
    expect(JSON.parse(fs.readFileSync(reportFile, 'utf8')).ok).toBe(false);

    setenv('ONSET_BROWSER', writeFakeCdpBrowser(browserDir, 'static'));
    const staticFail = await runIn(dir, ['scene', 'qa-probe', '.', '--frames', '0,10,20', '--report-json', reportFile]);
    expect(staticFail.code).toBe(1);
    expect(staticFail.out).toContain('qa.static_frame');
    const staticAllowed = await runIn(dir, ['scene', 'qa-probe', '.', '--frames', '0,10,20', '--allow-static']);
    expect(staticAllowed.code, staticAllowed.out).toBe(0);
  });

  it.skipIf(process.platform === 'win32')(
    'integrates QA probe into scene_preview_check with caching and fail-fast blocking',
    async () => {
      const { dir } = setupSceneFixture();
      const browserDir = tempDir();
      setenv('ONSET_BROWSER', writeFakeCdpBrowser(browserDir, 'clean'));

      const first = await runIn(dir, ['scene', 'preview-check', '--frames', '0,15']);
      expect(first.code, first.out).toBe(0);
      expect(first.out).toContain('几何/视锥探针：通过');

      // 第二次命中缓存，不再重新拉起 CDP 浏览器。
      const second = await runIn(dir, ['scene', 'preview-check', '--frames', '0,15']);
      expect(second.code, second.out).toBe(0);
      expect(second.out).toContain('几何/视锥探针：通过（命中缓存）');
      let launches = fs.readFileSync(path.join(browserDir, 'cdp-calls.log'), 'utf8').trim().split('\n');
      expect(launches).toHaveLength(1);

      // 请求未覆盖的新帧（--zoom-frame 25）时重新执行 QA 并扩展缓存覆盖集，再次请求同一帧则命中缓存。
      const uncovered = await runIn(dir, ['scene', 'preview-check', '--zoom-frame', '25']);
      expect(uncovered.code, uncovered.out).toBe(0);
      expect(uncovered.out).toContain('几何/视锥探针：通过（');
      expect(uncovered.out).not.toContain('命中缓存');
      launches = fs.readFileSync(path.join(browserDir, 'cdp-calls.log'), 'utf8').trim().split('\n');
      expect(launches).toHaveLength(2);
      const coveredAgain = await runIn(dir, ['scene', 'preview-check', '--zoom-frame', '25']);
      expect(coveredAgain.code, coveredAgain.out).toBe(0);
      expect(coveredAgain.out).toContain('几何/视锥探针：通过（命中缓存）');
      launches = fs.readFileSync(path.join(browserDir, 'cdp-calls.log'), 'utf8').trim().split('\n');
      expect(launches).toHaveLength(2);

      // 探针发现阻断级叠字时，在 snapshot 之前直接打回渲染器。
      const badDir = setupSceneFixture().dir;
      const badBrowserDir = tempDir();
      setenv('ONSET_BROWSER', writeFakeCdpBrowser(badBrowserDir, 'overlap'));
      const blocked = await runIn(badDir, ['scene', 'preview-check', '--frames', '0']);
      expect(blocked.code).toBe(1);
      expect(blocked.out).toContain('qa.text_overlap');
      expect(blocked.out).toContain('qa-probe.json');
      const cmds = fs
        .readFileSync(path.join(badDir, '.onset', 'commands.log'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l)[0]);
      expect(cmds).toEqual(['check']);
    },
  );

  it('converts blocking QA report issues into VerificationError in scene.verifyOutput', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'scene.json'),
      '{"id":"s1","duration_seconds":1,"output":"out.mp4","transcript":"transcript.srt","text":"内容"}',
    );
    fs.writeFileSync(path.join(dir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:01,000\n内容\n');
    fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas:\n  width_px: 1080\n  height_px: 1440\n  fps: 30\n---\n');
    fs.writeFileSync(path.join(dir, 'out.mp4'), 'video');
    const bin = tempDir();
    const json =
      '{"streams":[{"codec_type":"video","codec_name":"h264","width":1080,"height":1440,"pix_fmt":"yuv420p","r_frame_rate":"30/1","nb_frames":"30","nb_read_frames":"30","duration":"1.000"}],"format":{"duration":"1.000"}}';
    if (process.platform !== 'win32') {
      fs.writeFileSync(path.join(bin, 'ffprobe'), `#!/bin/sh\nprintf '%s\\n' '${json}'\n`, { mode: 0o755 });
    } else {
      return;
    }
    const s = scene.load(dir);
    const badReport = buildQAProbeReport(
      dir,
      'index.html',
      [0],
      10,
      [{ code: 'qa.runtime_error', severity: 'error', frame: 0, message: '运行时未捕获异常：boom' }],
      [],
    );
    let caught: unknown;
    try {
      scene.verifyOutput(s, { PATH: bin, HOME: tempDir() }, 0.15, false, { qaReport: badReport });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(scene.VerificationError);
    expect((caught as scene.VerificationError).checks).toContain('qa.runtime_error');
  });
});
