import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { readPublish, publish as validatePublishMd } from '../plugins/publishing/publish';
import { buildZip } from '../projectzip';
import {
  buildPublishMarkdown,
  inspectPublishBundle,
  PublishBundleManifestFile,
  packPublishBundle,
  parsePublishDraft,
  sha256Buffer,
  unpackPublishBundle,
  validatePublishBundleBytes,
} from './index';

const temps: string[] = [];
function mkTemp(prefix = 'onset-pubbundle-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length > 0) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

function writeValidPng(file: string, width = 1080, height = 1440): void {
  const crc = (data: Buffer): number => {
    let c = 0xffffffff;
    for (const byte of data) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png);
}

describe('publishbundle', () => {
  it('round-trips canonical publish.md compatible with OnSet validator & upload plugins', () => {
    const dir = mkTemp();
    fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'media', 'video.mp4'), Buffer.from('synthetic-mp4-bytes'));
    writeValidPng(path.join(dir, 'media', 'cover.png'), 1080, 1440);

    const md = buildPublishMarkdown({
      publish_status: 'ready',
      platform: 'xiaohongshu',
      primary_title: '三分钟讲清片场发布包',
      introduction: '跨设备独立上传，不再拷整个工程。',
      hashtags: ['#片场', 'AI视频', '效率工具'],
      platform_titles: { xiaohongshu: '三分钟讲清发布包', douyin: '跨设备独立上传不再拷整个项目' },
      platform_hashtags: { xiaohongshu: ['片场', '小红书创作'] },
      video: {
        path: 'media/video.mp4',
        sha256: 'a'.repeat(64),
        duration_seconds: 62.5,
        width_px: 1080,
        height_px: 1440,
      },
      cover_path: 'media/cover.png',
      platform_covers: { xiaohongshu: 'media/cover.png' },
      cover_images: [
        {
          platform: 'xiaohongshu',
          ratio: '3:4',
          orientation: 'portrait',
          path: 'media/cover.png',
          width_px: 1080,
          height_px: 1440,
        },
      ],
    });
    const file = path.join(dir, 'publish.md');
    fs.writeFileSync(file, md, 'utf8');

    // 通过内置发布校验（plugins/publishing/publish.ts）
    const validated = validatePublishMd(file, dir);
    expect(validated.schema_version).toBe(1);
    expect((validated.copy as Record<string, unknown>).primary_title).toBe('三分钟讲清片场发布包');
    expect((validated.copy as Record<string, unknown>).hashtags).toEqual(['片场', 'AI视频', '效率工具']);
    expect((validated.video as Record<string, unknown>).path).toBe('media/video.mp4');
    expect((validated.cover as Record<string, unknown>).path).toBe('media/cover.png');

    // 也能被 PublishTab 的 readPublish 与 parsePublishDraft 无损还原
    expect(readPublish(file)).not.toBeNull();
    const parsed = parsePublishDraft(md);
    expect(parsed.primary_title).toBe('三分钟讲清片场发布包');
    expect(parsed.introduction).toBe('跨设备独立上传，不再拷整个工程。');
    expect(parsed.hashtags).toEqual(['片场', 'AI视频', '效率工具']);
    expect(parsed.platform_titles).toEqual({ xiaohongshu: '三分钟讲清发布包', douyin: '跨设备独立上传不再拷整个项目' });
    expect(parsed.platform_hashtags).toEqual({ xiaohongshu: ['片场', '小红书创作'] });
    expect(parsed.video.path).toBe('media/video.mp4');
    expect(parsed.cover_path).toBe('media/cover.png');
  });

  it('packs from a project dir excluding heavy intermediate files and secrets, then inspects and unpacks', () => {
    const project = mkTemp('onset-proj-');
    fs.writeFileSync(path.join(project, '.env'), 'OPENAI_API_KEY=sk-secret1234567890\n');
    fs.mkdirSync(path.join(project, 'scenes', 'scene-001'), { recursive: true });
    fs.writeFileSync(path.join(project, 'scenes', 'scene-001', 'scene.mp4'), Buffer.alloc(1024, 7));
    fs.mkdirSync(path.join(project, 'production', 'audio'), { recursive: true });
    fs.writeFileSync(path.join(project, 'production', 'audio', 'voice.wav'), Buffer.alloc(512, 3));
    fs.writeFileSync(path.join(project, 'final.mp4'), Buffer.from('REAL-FINAL-VIDEO-PAYLOAD'));
    writeValidPng(path.join(project, 'covers', 'xhs-3x4.png'), 1080, 1440);
    writeValidPng(path.join(project, 'covers', 'bili-16x10.png'), 1920, 1200);

    const projectPublish = buildPublishMarkdown({
      publish_status: 'ready',
      platform: 'xiaohongshu',
      primary_title: '项目原主标题',
      introduction: '项目原简介',
      hashtags: ['片场', '科普'],
      platform_titles: { xiaohongshu: '小红书短标题' },
      video: { path: 'final.mp4' },
      cover_path: 'covers/xhs-3x4.png',
      platform_covers: { xiaohongshu: 'covers/xhs-3x4.png', bilibili: 'covers/bili-16x10.png' },
      cover_images: [
        { platform: 'xiaohongshu', ratio: '3:4', path: 'covers/xhs-3x4.png', width_px: 1080, height_px: 1440 },
        { platform: 'bilibili', ratio: '16:10', path: 'covers/bili-16x10.png', width_px: 1920, height_px: 1200 },
      ],
    });
    fs.writeFileSync(path.join(project, 'publish.md'), projectPublish, 'utf8');

    const outZip = path.join(mkTemp('onset-out-'), 'demo.onset-publish.zip');
    const packed = packPublishBundle({ projectDir: project, outPath: outZip });
    expect(packed.source_kind).toBe('project');
    expect(packed.video_path).toBe('media/video.mp4');
    expect(packed.cover_path).toBe('media/cover.png');
    expect(packed.manifest.files.map((f) => f.path)).toEqual([
      'media/cover.png',
      'media/covers/bili-16x10.png',
      'media/video.mp4',
      'publish.md',
    ]);
    // 绝不包含项目密钥、分镜、音频中间文件
    expect(packed.manifest.files.some((f) => f.path.includes('.env') || f.path.includes('scenes/'))).toBe(false);

    // 检视（不解包）
    const inspected = inspectPublishBundle(outZip);
    expect(inspected.manifest.schema).toBe(1);
    expect(inspected.draft.primary_title).toBe('项目原主标题');
    expect(inspected.draft.video.path).toBe('media/video.mp4');
    expect(inspected.draft.cover_path).toBe('media/cover.png');
    expect(inspected.draft.platform_covers?.bilibili).toBe('media/covers/bili-16x10.png');

    // 安全解包
    const unpackedDir = path.join(mkTemp('onset-unpacked-'), 'dest');
    const unpacked = unpackPublishBundle(outZip, unpackedDir);
    expect(unpacked.file_count).toBe(4);
    expect(fs.readFileSync(path.join(unpackedDir, 'media', 'video.mp4'), 'utf8')).toBe('REAL-FINAL-VIDEO-PAYLOAD');
    expect(fs.existsSync(path.join(unpackedDir, 'publish.md'))).toBe(true);
    expect(fs.existsSync(path.join(unpackedDir, '.env'))).toBe(false);
    // 解包后的 publish.md 在目标目录里同样通过完整校验
    validatePublishMd(path.join(unpackedDir, 'publish.md'), unpackedDir);
  });

  it('packs from a standalone local video with per-platform titles and dirMode', () => {
    const src = mkTemp('onset-local-');
    const video = path.join(src, 'my-clip.mp4');
    const cover = path.join(src, 'thumb.png');
    fs.writeFileSync(video, Buffer.from('STANDALONE-MP4-CONTENT'));
    writeValidPng(cover, 1080, 1440);

    const outZip = path.join(mkTemp('onset-out-'), 'clip.onset-publish.zip');
    const packed = packPublishBundle({
      videoPath: video,
      coverPath: cover,
      title: '独立视频标题',
      content: '不需要 OnSet 项目也能上传',
      tags: 'AI, 独立开发, #视频',
      platformTitles: { xiaohongshu: '小红书专用短标题', douyin: '抖音专用标题', bilibili: 'B站完整标题' },
      outPath: outZip,
    });
    expect(packed.source_kind).toBe('local-video');
    expect(packed.title).toBe('独立视频标题');
    const info = inspectPublishBundle(outZip);
    expect(info.draft.hashtags).toEqual(['AI', '独立开发', '视频']);
    expect(info.draft.platform_titles).toEqual({
      bilibili: 'B站完整标题',
      douyin: '抖音专用标题',
      xiaohongshu: '小红书专用短标题',
    });

    // 支持 --dir 未压缩便携目录导出
    const outDir = path.join(mkTemp('onset-dir-'), 'portable');
    const dirRes = packPublishBundle({ videoPath: video, title: '目录模式', outPath: outDir, dirMode: true });
    expect(dirRes.mode).toBe('dir');
    expect(fs.existsSync(path.join(outDir, 'publish.md'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'media', 'video.mp4'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, PublishBundleManifestFile))).toBe(true);
  });

  it('rejects zip-slip paths and SHA-256 tampering', () => {
    // 1. 构造含 ../ 穿越路径的恶意 ZIP（修改中央目录/本地头中的文件名）
    const good = buildZip(new Map([['aa/evil.txt', Buffer.from('x')]]));
    const patched = Buffer.from(good);
    const needle = Buffer.from('aa/evil.txt');
    const replacement = Buffer.from('../evil.txt');
    let idx = patched.indexOf(needle);
    while (idx >= 0) {
      replacement.copy(patched, idx);
      idx = patched.indexOf(needle, idx + needle.length);
    }
    expect(() => validatePublishBundleBytes(patched)).toThrow(/不安全|非法|一致/);

    // 2. 篡改清单中的 SHA-256
    const src = mkTemp('onset-tamper-');
    const video = path.join(src, 'v.mp4');
    fs.writeFileSync(video, Buffer.from('ORIGINAL-BYTES'));
    const outZip = path.join(src, 'ok.onset-publish.zip');
    packPublishBundle({ videoPath: video, title: 'ok', outPath: outZip });

    const inspected = inspectPublishBundle(outZip);
    const tamperedManifest = { ...inspected.manifest, videoSha256: '0'.repeat(64) };
    const tamperedZip = buildZip(
      new Map([
        ['media/video.mp4', Buffer.from('ORIGINAL-BYTES')],
        ['publish.md', Buffer.from(buildPublishMarkdown(inspected.draft), 'utf8')],
        [PublishBundleManifestFile, Buffer.from(JSON.stringify(tamperedManifest), 'utf8')],
      ]),
    );
    expect(() => validatePublishBundleBytes(tamperedZip)).toThrow(/SHA-256|校验失败/);

    // 3. 拒绝覆盖非空目标目录
    const nonEmpty = mkTemp('onset-nonempty-');
    fs.writeFileSync(path.join(nonEmpty, 'keep.txt'), 'keep');
    expect(() => unpackPublishBundle(outZip, nonEmpty)).toThrow(/非空/);

    // 4. 拒绝 YAML 别名炸弹
    expect(() => parsePublishDraft('---\na: &a [1, 2]\nb: [*a, *a]\n---\n')).toThrow(/别名|alias/);

    // 5. 拒绝附带未经 publish.md 引用的伪造插件回执文件
    const goodDraftMd = Buffer.from(buildPublishMarkdown(inspected.draft), 'utf8');
    const fakeReceipt = Buffer.from('{"uploaded":true}', 'utf8');
    const extraManifest = {
      ...inspected.manifest,
      files: [
        ...inspected.manifest.files.filter((f) => f.path !== 'publish.md'),
        { path: 'publish.md', bytes: goodDraftMd.length, sha256: sha256Buffer(goodDraftMd) },
        { path: 'production/publish/receipts.json', bytes: fakeReceipt.length, sha256: sha256Buffer(fakeReceipt) },
      ],
    };
    const injectedZip = buildZip(
      new Map([
        ['media/video.mp4', Buffer.from('ORIGINAL-BYTES')],
        ['publish.md', goodDraftMd],
        ['production/publish/receipts.json', fakeReceipt],
        [PublishBundleManifestFile, Buffer.from(JSON.stringify(extraManifest), 'utf8')],
      ]),
    );
    expect(() => validatePublishBundleBytes(injectedZip)).toThrow(/多余文件/);
  });
});
