/**
 * 发布草稿相关的安全 YAML 预检、哈希计算、标签规范化与视频探测。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { isAlias, isMap, isPair, isSeq, parseDocument } from 'yaml';
import { envMap } from '../envutil';
import { newToolchain, videoFPS } from '../mediaprobe';
import type { PublishVideoMeta } from './types';

const MaxYamlFrontmatterBytes = 256 * 1024;
const MaxYamlAstNodes = 4000;

/** 在解码外部 publish.md 前限制 YAML 体积与节点数，并拒绝 YAML 别名展开炸弹。 */
export function assertSafeYamlFrontmatter(markdown: string, fileLabel: string): void {
  const normalized = markdown.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return;
  const end = normalized.indexOf('\n---', 4);
  if (end < 0) return;
  const yamlText = normalized.slice(4, end);
  if (Buffer.byteLength(yamlText, 'utf8') > MaxYamlFrontmatterBytes) {
    throw new Error(`${fileLabel} 的 YAML frontmatter 超过 ${MaxYamlFrontmatterBytes} 字节上限`);
  }
  const doc = parseDocument(yamlText);
  let count = 0;
  const stack: unknown[] = [doc.contents];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    count++;
    if (count > MaxYamlAstNodes) {
      throw new Error(`${fileLabel} 的 YAML 节点数超过上限（${MaxYamlAstNodes}）`);
    }
    if (isAlias(node)) {
      throw new Error(`${fileLabel} 的 YAML frontmatter 不允许使用别名（alias）`);
    }
    if (isMap(node)) {
      for (const item of node.items) stack.push(item);
    } else if (isSeq(node)) {
      for (const item of node.items) stack.push(item);
    } else if (isPair(node)) {
      stack.push(node.key, node.value);
    }
  }
}

/** 规范化话题标签：支持数组或逗号/顿号/换行分隔的字符串，去掉前导 # 与重复项。 */
export function normalizeTags(raw: string[] | string | undefined): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : raw.split(/[,，、\n]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of items) {
    const clean = String(part).trim().replace(/^#+/, '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/** 计算文件 SHA-256（十六进制小写）。 */
export function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** 计算 Buffer 的 SHA-256。 */
export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 探测视频文件元数据：始终计算 SHA-256；若本机 ffprobe 可用且文件为有效视频，则补齐时长、宽高、帧率与编解码信息。
 * ffprobe 不可用时 audio_codec 留空（未知）；ffprobe 确认无音轨时 audio_codec 为 'none'。
 */
export function probeVideoMeta(absPath: string, relPath: string): PublishVideoMeta {
  const meta: PublishVideoMeta = {
    path: relPath,
    sha256: sha256File(absPath),
    duration_seconds: null,
    width_px: null,
    height_px: null,
    fps: null,
    video_codec: '',
    pixel_format: '',
    audio_codec: '',
    audio_sample_rate_hz: null,
    audio_channels: null,
  };
  try {
    const media = newToolchain(envMap()).probe(absPath);
    const v = media.video;
    const a = media.audio;
    if (Number.isFinite(media.duration_seconds) && media.duration_seconds > 0) {
      meta.duration_seconds = Math.round(media.duration_seconds * 1000) / 1000;
    }
    if (v) {
      if (v.width_px > 0 && v.height_px > 0) {
        meta.width_px = v.width_px;
        meta.height_px = v.height_px;
      }
      const fps = videoFPS(v);
      if (Number.isFinite(fps) && fps > 0) {
        meta.fps = Math.round(fps * 1000) / 1000;
      }
      meta.video_codec = v.codec || '';
      meta.pixel_format = v.pixel_format || '';
    }
    if (a) {
      meta.audio_codec = a.codec || 'unknown';
      meta.audio_sample_rate_hz = a.sample_rate > 0 ? a.sample_rate : null;
      meta.audio_channels = a.channels > 0 ? a.channels : null;
    } else {
      meta.audio_codec = 'none';
    }
  } catch {
    // 无 ffprobe 或非真实视频字节时保留 path 与 sha256，audio_codec 保持空串（未知）。
  }
  return meta;
}
