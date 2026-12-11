/**
 * 品牌片头/片尾（Scheme C）内容寻址缓存管理。
 *
 * 缓存键覆盖模板版本号、方案、类型（intro/outro）、分辨率、帧率与音视频规格；
 * 缓存在用户共享数据目录 `<dataDir>/cache/brand-bumpers/`（ONSET_BRAND_BUMPER_CACHE_DIR 可覆盖），
 * 重复导出或切换开关时毫秒级命中，绝不重新渲染任何正片镜头或重复启动无头浏览器。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDir } from '../envutil';
import { marshal } from '../gojson';
import {
  BumperCacheDirEnv,
  type BumperCacheEntry,
  BumperChannels,
  BumperCodec,
  BumperPixelFormat,
  BumperSampleRate,
  BumperScheme,
  type BumperSpec,
  BumperVersion,
  bumperDurationSeconds,
  bumperFrameCount,
  CustomBumperVersion,
} from './types';

/** 共享缓存目录：ONSET_BRAND_BUMPER_CACHE_DIR 优先，其次 `<dataDir>/cache/brand-bumpers`。 */
export function bumperCacheDir(env: Record<string, string | undefined>): string {
  const explicit = env[BumperCacheDirEnv]?.trim();
  if (explicit) return path.resolve(explicit);
  const base = dataDir(env) || dataDir({ HOME: os.homedir() });
  return path.join(base, 'cache', 'brand-bumpers');
}

/** 计算给定规格的内容寻址 SHA-256 缓存键（跨平台、逐字节稳定）。 */
export function bumperCacheKey(spec: BumperSpec): string {
  const withAudio = spec.audio !== false;
  const custom = spec.customBrand;
  const canonical = custom
    ? marshal({
        audio: withAudio,
        brand_accent: custom.accentExplicit ? custom.accentColor : '',
        brand_logo_kind: custom.logoKind,
        brand_logo_sha256: custom.logoSha256,
        brand_tagline: custom.tagline,
        brand_title: custom.title,
        channels: withAudio ? BumperChannels : 0,
        codec: BumperCodec,
        custom_version: CustomBumperVersion,
        fps: spec.fps,
        height: spec.heightPx,
        kind: spec.kind,
        pixel_format: BumperPixelFormat,
        sample_rate: withAudio ? BumperSampleRate : 0,
        scheme: BumperScheme,
        version: BumperVersion,
        width: spec.widthPx,
      })
    : marshal({
        audio: withAudio,
        channels: withAudio ? BumperChannels : 0,
        codec: BumperCodec,
        fps: spec.fps,
        height: spec.heightPx,
        kind: spec.kind,
        pixel_format: BumperPixelFormat,
        sample_rate: withAudio ? BumperSampleRate : 0,
        scheme: BumperScheme,
        version: BumperVersion,
        width: spec.widthPx,
      });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/** 对应规格的缓存 MP4 绝对路径。 */
export function bumperCachePath(env: Record<string, string | undefined>, spec: BumperSpec): string {
  const key = bumperCacheKey(spec);
  const withAudio = spec.audio !== false;
  const prefix = spec.customBrand ? 'custom-' : '';
  const tag = `${prefix}${spec.kind}-${spec.widthPx}x${spec.heightPx}-${spec.fps}fps-${withAudio ? 'av' : 'silent'}-${key.slice(0, 16)}.mp4`;
  return path.join(bumperCacheDir(env), tag);
}

/** 查询内容寻址缓存；命中且文件非空时返回缓存条目，否则返回 null。 */
export function readBumperCache(env: Record<string, string | undefined>, spec: BumperSpec): BumperCacheEntry | null {
  const filePath = bumperCachePath(env, spec);
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 0) return null;
  } catch {
    return null;
  }
  const frames = bumperFrameCount(spec.kind, spec.fps);
  return {
    kind: spec.kind,
    path: filePath,
    key: bumperCacheKey(spec),
    widthPx: spec.widthPx,
    heightPx: spec.heightPx,
    fps: spec.fps,
    frames,
    durationSeconds: bumperDurationSeconds(spec.kind, spec.fps),
    audio: spec.audio !== false,
    cacheHit: true,
  };
}
