import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeSubtitleLayout,
  escapeAssText,
  escapeFfmpegAssPath,
  formatAssTime,
  generateAssSubtitles,
  loadSubtitleCues,
  parseSubtitleCues,
  wrapSubtitleText,
  writeAssSubtitles,
} from './subtitles-ass';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-subtitles-ass-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('ASS cinema subtitle generation from cues.json and SRT', () => {
  it('parses array, cues wrapper, phrases ms format, frame-based format, and SRT', () => {
    const arr = parseSubtitleCues([
      { start: 1.5, end: 3.0, text: '第二句' },
      { start: 0.0, end: 1.2, text: '第一句', speaker: '旁白' },
    ]);
    expect(arr.map((c) => c.text)).toEqual(['第一句', '第二句']);
    expect(arr[0]?.speaker).toBe('旁白');

    const phrases = parseSubtitleCues({
      fps: 30,
      phrases: [{ start_ms: 1000, end_ms: 2500, source_text: '来自短语时间轴' }],
    });
    expect(phrases[0]).toMatchObject({ start: 1, end: 2.5, text: '来自短语时间轴' });

    const framed = parseSubtitleCues({
      fps: 24,
      cues: [{ start_frame: 24, end_frame_exclusive: 72, text: '帧号字幕' }],
    });
    expect(framed[0]).toMatchObject({ start: 1, end: 3, text: '帧号字幕' });

    const root = tempDir();
    const srtPath = path.join(root, 'sample.srt');
    fs.writeFileSync(srtPath, '1\n00:00:00,500 --> 00:00:02,000\n来自 SRT 字幕\n');
    expect(loadSubtitleCues(srtPath)).toHaveLength(1);

    expect(() => parseSubtitleCues([{ start: 2, end: 1, text: 'bad' }])).toThrow(/早于开始时间/);
    expect(() => parseSubtitleCues([{ start_frame: 0, end_frame_exclusive: 30, text: 'bad' }])).toThrow(/fps/);
  });

  it('derives distinct 16:9, 9:16, and explicit safe-area margins', () => {
    const wide = computeSubtitleLayout({ width: 1920, height: 1080 });
    expect(wide.aspect).toBe('landscape');
    expect(wide.marginV).toBe(Math.round(1080 * 0.08));
    expect(wide.maxWidthUnits).toBe(22);

    const vertical = computeSubtitleLayout({ width: 1080, height: 1920 });
    expect(vertical.aspect).toBe('portrait');
    expect(vertical.marginV).toBe(Math.round(1920 * 0.18));
    expect(vertical.marginR).toBe(Math.round(1080 * 0.14));
    expect(vertical.maxWidthUnits).toBe(14);

    const portrait34 = computeSubtitleLayout({ width: 1080, height: 1440 });
    expect(portrait34.marginV).toBe(Math.round(1440 * 0.12));

    const custom = computeSubtitleLayout({
      width: 1920,
      height: 1080,
      safeArea: { left: 0.1, right: 0.2, top: 0.05, bottom: 0.15 },
    });
    expect(custom).toMatchObject({ marginL: 192, marginR: 384, marginV: 162 });
  });

  it('wraps CJK and Latin cleanly, escapes ASS overrides, and formats timestamps with carry-over', () => {
    const latin = wrapSubtitleText('Blender Cycles OptiX rendering benchmark completed cleanly', 16, 2);
    expect(latin.length).toBe(2);
    expect(latin[0]).not.toMatch(/render$/);

    const cjk = wrapSubtitleText('这是一段用于测试中文字幕安全换行与标点避头的完整句子，请保持阅读流畅。', 14, 3);
    expect(cjk.length).toBeGreaterThanOrEqual(2);
    for (const line of cjk.slice(1)) {
      expect(line[0]).not.toMatch(/[，。！？、；：]/);
    }

    expect(formatAssTime(59.999)).toBe('0:01:00.00');
    expect(formatAssTime(3661.25)).toBe('1:01:01.25');
    expect(escapeAssText('a\\b{c}d')).toBe('a\\\\b\\{c\\}d');
    expect(escapeFfmpegAssPath("C:\\sub dir\\a'b:1.ass")).toBe("C\\:/sub dir/a\\'b\\:1.ass");
  });

  it('writes complete ASS files atomically with PlayRes and escaped Dialogue text', () => {
    const root = tempDir();
    const cuesPath = path.join(root, 'cues.json');
    const assPath = path.join(root, 'out.ass');
    fs.writeFileSync(
      cuesPath,
      JSON.stringify({ cues: [{ start: 0.25, end: 2.5, text: '你好 {Cycles} 世界', speaker: 'Host' }] }),
    );
    const written = writeAssSubtitles(cuesPath, assPath, { width: 1080, height: 1920 });
    expect(written.cueCount).toBe(1);
    const body = fs.readFileSync(assPath, 'utf8');
    expect(body).toContain('PlayResX: 1080');
    expect(body).toContain('PlayResY: 1920');
    expect(body).toContain('Noto Sans CJK SC');
    expect(body).toContain('Dialogue: 0,0:00:00.25,0:00:02.50,Default,Host,0,0,0,,你好 \\{Cycles\\} 世界');

    const gen = generateAssSubtitles([{ index: 1, start: 0, end: 1, text: 'A\nB' }], { width: 1280, height: 720 });
    expect(gen.ass).toContain('A\\NB');
  });
});
