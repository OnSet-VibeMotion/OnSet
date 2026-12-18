/**
 * 便携发布包（.onset-publish.zip）的校验、检视与安全解包。
 *
 * 严格防护 zip-slip / 路径穿越、符号链接、文件数与体积超限、SHA-256 篡改，并通过原子目录替换落盘。
 */
import fs from 'node:fs';
import path from 'node:path';
import { removeTree } from '../fsutil';
import { assertSafeZipPath, readZip, type ZipLimits } from '../projectzip';
import { parsePublishDraft, sha256Buffer } from './draft';
import {
  type InspectPublishBundleResult,
  type PublishBundleFileEntry,
  type PublishBundleManifest,
  PublishBundleManifestFile,
  PublishBundleSchema,
  PublishBundleZipLimits,
  type PublishDraftData,
  type UnpackPublishBundleOptions,
  type UnpackPublishBundleResult,
} from './types';

function stripMacNoise(raw: Map<string, Buffer>): Map<string, Buffer> {
  const cleaned = new Map<string, Buffer>();
  for (const [name, buf] of raw.entries()) {
    const parts = name.split('/');
    if (
      parts[0] === '__MACOSX' ||
      parts[parts.length - 1] === '.DS_Store' ||
      parts[parts.length - 1].startsWith('._')
    ) {
      continue;
    }
    cleaned.set(name, buf);
  }
  return cleaned;
}

export interface ValidatedPublishBundle {
  manifest: PublishBundleManifest;
  draft: PublishDraftData;
  files: Map<string, Buffer>;
}

/** 严格校验便携发布包字节流：ZIP 结构、路径安全、清单字段、逐文件字节数与 SHA-256、publish.md 完整性。 */
export function validatePublishBundleBytes(
  data: Buffer,
  limits: ZipLimits = PublishBundleZipLimits,
): ValidatedPublishBundle {
  const raw = readZip(data, limits);
  const files = stripMacNoise(raw);
  const manifestBuf = files.get(PublishBundleManifestFile);
  if (!manifestBuf) {
    throw new Error(`发布包缺少清单文件 ${PublishBundleManifestFile}`);
  }
  let manifest: PublishBundleManifest;
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8')) as PublishBundleManifest;
  } catch (err) {
    throw new Error(`发布包清单 ${PublishBundleManifestFile} 不是合法 JSON`, { cause: err });
  }
  if (!manifest || typeof manifest !== 'object' || manifest.schema !== PublishBundleSchema) {
    throw new Error(`不受支持的发布包清单版本：${String((manifest as { schema?: unknown })?.schema)}`);
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('发布包清单缺少 files 列表');
  }
  if (typeof manifest.videoPath !== 'string' || manifest.videoPath.trim() === '') {
    throw new Error('发布包清单缺少 videoPath');
  }
  const safeVideoPath = assertSafeZipPath(manifest.videoPath);

  const declared = new Map<string, PublishBundleFileEntry>();
  for (const item of manifest.files) {
    if (
      !item ||
      typeof item.path !== 'string' ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 0 ||
      !/^[a-f0-9]{64}$/.test(item.sha256)
    ) {
      throw new Error(`发布包清单条目无效：${JSON.stringify(item)}`);
    }
    const clean = assertSafeZipPath(item.path);
    if (clean === PublishBundleManifestFile) throw new Error('发布包清单不得列出清单文件自身');
    if (declared.has(clean)) throw new Error(`发布包清单包含重复条目：${clean}`);
    declared.set(clean, item);
  }

  const payload = new Map<string, Buffer>();
  for (const [name, buf] of files.entries()) {
    if (name === PublishBundleManifestFile) continue;
    const spec = declared.get(name);
    if (!spec) throw new Error(`发布包包含清单未登记的文件：${name}`);
    if (buf.length !== spec.bytes || sha256Buffer(buf) !== spec.sha256) {
      throw new Error(`发布包文件校验失败（字节数或 SHA-256 不符）：${name}`);
    }
    payload.set(name, buf);
  }
  for (const missing of declared.keys()) {
    if (!payload.has(missing)) throw new Error(`发布包缺少清单登记的文件：${missing}`);
  }

  const videoBuf = payload.get(safeVideoPath);
  if (!videoBuf) {
    throw new Error(`发布包缺少视频文件：${safeVideoPath}`);
  }
  if (manifest.videoSha256 && sha256Buffer(videoBuf) !== manifest.videoSha256) {
    throw new Error(`发布包视频 SHA-256 校验失败：${safeVideoPath}`);
  }

  const publishMd = payload.get('publish.md');
  if (!publishMd) {
    throw new Error('发布包缺少 publish.md');
  }
  const draft = parsePublishDraft(publishMd.toString('utf8'));
  if (!draft.video.path) {
    throw new Error('发布包内的 publish.md 缺少 video.path');
  }
  const draftVideo = assertSafeZipPath(draft.video.path);
  if (!payload.has(draftVideo)) {
    throw new Error(`publish.md 引用的视频不在发布包内：${draftVideo}`);
  }
  if (draft.cover_path) {
    const draftCover = assertSafeZipPath(draft.cover_path);
    if (!payload.has(draftCover)) {
      throw new Error(`publish.md 引用的封面不在发布包内：${draftCover}`);
    }
  }

  return { manifest, draft, files: payload };
}

/** 检视发布包元数据与 publish.md 摘要，不向磁盘解包任何文件。 */
export function inspectPublishBundle(
  zipPath: string,
  limits: ZipLimits = PublishBundleZipLimits,
): InspectPublishBundleResult {
  const absZip = path.resolve(zipPath);
  if (!fs.existsSync(absZip)) throw new Error(`找不到发布包：${absZip}`);
  const st = fs.statSync(absZip);
  if (!st.isFile()) throw new Error(`发布包路径不是普通文件：${absZip}`);
  if (st.size > limits.maxBytes) throw new Error(`发布包体积超过上限（${limits.maxBytes} 字节）`);

  const raw = fs.readFileSync(absZip);
  const validated = validatePublishBundleBytes(raw, limits);
  return {
    bundle_path: absZip,
    manifest: validated.manifest,
    draft: validated.draft,
    files: validated.manifest.files,
  };
}

/** 安全原子解包 .onset-publish.zip 到目标目录（拒绝 zip-slip、SHA-256 校验通过后原子替换）。 */
export function unpackPublishBundle(
  zipPath: string,
  targetDir: string,
  opts: UnpackPublishBundleOptions = {},
): UnpackPublishBundleResult {
  const limits = opts.limits ?? PublishBundleZipLimits;
  const absZip = path.resolve(zipPath);
  const absDest = path.resolve(targetDir);

  if (!fs.existsSync(absZip)) throw new Error(`找不到发布包：${absZip}`);
  const st = fs.statSync(absZip);
  if (!st.isFile()) throw new Error(`发布包路径不是普通文件：${absZip}`);
  if (st.size > limits.maxBytes) throw new Error(`发布包体积超过上限（${limits.maxBytes} 字节）`);

  if (fs.existsSync(absDest)) {
    const destStat = fs.statSync(absDest);
    if (!destStat.isDirectory()) throw new Error(`目标路径已存在且不是目录：${absDest}`);
    const existing = fs.readdirSync(absDest);
    if (existing.length > 0 && !opts.overwrite) {
      throw new Error(`目标目录已存在且非空，拒绝覆盖：${absDest}`);
    }
  }

  const raw = fs.readFileSync(absZip);
  const validated = validatePublishBundleBytes(raw, limits);

  fs.mkdirSync(path.dirname(absDest), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(absDest), '.onset-publish-unpack-'));
  const realStaging = fs.realpathSync(staging);
  let totalBytes = 0;
  try {
    const allEntries = new Map(validated.files);
    allEntries.set(PublishBundleManifestFile, Buffer.from(JSON.stringify(validated.manifest, null, 2) + '\n', 'utf8'));

    for (const [rel, content] of allEntries.entries()) {
      const safe = assertSafeZipPath(rel);
      const target = path.resolve(realStaging, ...safe.split('/'));
      if (target !== realStaging && !target.startsWith(realStaging + path.sep)) {
        throw new Error(`拒绝越界解包路径：${rel}`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, { mode: 0o644 });
      totalBytes += content.length;
    }

    if (fs.existsSync(absDest)) {
      if (opts.overwrite) removeTree(absDest);
      else fs.rmdirSync(absDest);
    }
    fs.renameSync(staging, absDest);
  } catch (err) {
    removeTree(staging);
    throw err;
  }

  return {
    destination: absDest,
    manifest: validated.manifest,
    draft: validated.draft,
    file_count: validated.files.size,
    bytes: totalBytes,
  };
}
