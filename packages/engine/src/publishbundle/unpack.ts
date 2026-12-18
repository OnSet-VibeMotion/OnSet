/**
 * 便携发布包（.onset-publish.zip）的校验、检视与安全解包。
 *
 * 严格防护 zip-slip / 路径穿越、符号链接、文件数与体积超限、SHA-256 篡改、
 * 伪造插件运行态文件注入，并通过备份-提交-清理实现安全原子替换。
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

const Sha256Hex = /^[a-f0-9]{64}$/;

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

/** 严格校验便携发布包字节流：ZIP 结构、清单必填字段、逐文件 SHA-256、媒体引用一致性与最小载荷边界。 */
export function validatePublishBundleBytes(
  data: Buffer,
  limits: ZipLimits = PublishBundleZipLimits,
): ValidatedPublishBundle {
  const raw = readZip(data, limits);
  const files = stripMacNoise(raw);
  const manifestBuf = files.get(PublishBundleManifestFile);
  if (!manifestBuf) throw new Error(`发布包缺少清单文件 ${PublishBundleManifestFile}`);

  let manifest: PublishBundleManifest;
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8')) as PublishBundleManifest;
  } catch (err) {
    throw new Error(`发布包清单 ${PublishBundleManifestFile} 不是合法 JSON`, { cause: err });
  }
  if (!manifest || typeof manifest !== 'object' || manifest.schema !== PublishBundleSchema) {
    throw new Error(`不受支持的发布包清单版本：${String((manifest as { schema?: unknown })?.schema)}`);
  }
  if (typeof manifest.createdAt !== 'string' || manifest.createdAt.trim() === '') {
    throw new Error('发布包清单缺少 createdAt');
  }
  if (typeof manifest.sourceAppVersion !== 'string' || manifest.sourceAppVersion.trim() === '') {
    throw new Error('发布包清单缺少 sourceAppVersion');
  }
  if (manifest.sourceKind !== 'project' && manifest.sourceKind !== 'local-video') {
    throw new Error(`发布包清单 sourceKind 无效：${String(manifest.sourceKind)}`);
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Error('发布包清单缺少 files 列表');
  }
  if (typeof manifest.videoPath !== 'string' || manifest.videoPath.trim() === '') {
    throw new Error('发布包清单缺少 videoPath');
  }
  if (typeof manifest.videoSha256 !== 'string' || !Sha256Hex.test(manifest.videoSha256)) {
    throw new Error('发布包清单缺少有效的 64 位 videoSha256');
  }
  const safeVideoPath = assertSafeZipPath(manifest.videoPath);

  const declared = new Map<string, PublishBundleFileEntry>();
  for (const item of manifest.files) {
    if (
      !item ||
      typeof item.path !== 'string' ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes < 0 ||
      !Sha256Hex.test(item.sha256)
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
  if (!videoBuf) throw new Error(`发布包缺少视频文件：${safeVideoPath}`);
  if (sha256Buffer(videoBuf) !== manifest.videoSha256) {
    throw new Error(`发布包视频 SHA-256 校验失败：${safeVideoPath}`);
  }

  const publishMd = payload.get('publish.md');
  if (!publishMd) throw new Error('发布包缺少 publish.md');
  const draft = parsePublishDraft(publishMd.toString('utf8'));
  if (!draft.video.path) throw new Error('发布包内的 publish.md 缺少 video.path');

  const draftVideo = assertSafeZipPath(draft.video.path);
  if (draftVideo !== safeVideoPath) {
    throw new Error(`清单 videoPath（${safeVideoPath}）与 publish.md video.path（${draftVideo}）不一致`);
  }
  if (draft.video.sha256 && draft.video.sha256 !== manifest.videoSha256) {
    throw new Error('publish.md 中的 video.sha256 与清单 videoSha256 不一致');
  }

  // 收集并交叉校验所有封面引用（主封面、平台封面、cover.images 以及 manifest 声明的封面）。
  const allowedPayload = new Set<string>(['publish.md', safeVideoPath]);
  const checkCoverRef = (rel: string, label: string): string => {
    const safe = assertSafeZipPath(rel);
    if (!payload.has(safe)) throw new Error(`${label} 引用的封面不在发布包内：${safe}`);
    allowedPayload.add(safe);
    return safe;
  };

  let draftCoverSafe = '';
  if (draft.cover_path) draftCoverSafe = checkCoverRef(draft.cover_path, 'publish.md cover.path');
  if (manifest.coverPath !== undefined) {
    if (typeof manifest.coverPath !== 'string' || manifest.coverPath.trim() === '') {
      throw new Error('发布包清单 coverPath 无效');
    }
    const manifestCoverSafe = checkCoverRef(manifest.coverPath, '清单 coverPath');
    if (draftCoverSafe && manifestCoverSafe !== draftCoverSafe) {
      throw new Error(`清单 coverPath（${manifestCoverSafe}）与 publish.md 封面（${draftCoverSafe}）不一致`);
    }
  }
  for (const [plat, rel] of Object.entries(draft.platform_covers ?? {})) {
    checkCoverRef(rel, `publish.md platform_covers.${plat}`);
  }
  for (const [idx, img] of (draft.cover_images ?? []).entries()) {
    checkCoverRef(img.path, `publish.md cover.images[${idx}]`);
  }
  if (manifest.platformCovers !== undefined) {
    if (
      !manifest.platformCovers ||
      typeof manifest.platformCovers !== 'object' ||
      Array.isArray(manifest.platformCovers)
    ) {
      throw new Error('发布包清单 platformCovers 无效');
    }
    for (const [plat, rel] of Object.entries(manifest.platformCovers)) {
      if (typeof rel !== 'string' || rel.trim() === '') {
        throw new Error(`发布包清单 platformCovers.${plat} 无效`);
      }
      const safe = checkCoverRef(rel, `清单 platformCovers.${plat}`);
      const draftPlat = draft.platform_covers?.[plat];
      if (draftPlat && assertSafeZipPath(draftPlat) !== safe) {
        throw new Error(`清单 platformCovers.${plat} 与 publish.md 不一致`);
      }
    }
  }

  // 严格限定载荷仅包含 publish.md 与经验证的媒体引用，拒绝附带插件运行状态或未知载荷。
  for (const rel of payload.keys()) {
    if (!allowedPayload.has(rel)) {
      throw new Error(`发布包包含未经 publish.md 引用的多余文件：${rel}`);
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

/** 安全原子解包 .onset-publish.zip 到目标目录（--overwrite 先移备份、提交成功后再删备份，失败可回滚）。 */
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

  const parent = path.dirname(absDest);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, '.onset-publish-unpack-'));
  const realStaging = fs.realpathSync(staging);
  let backup = '';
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
      backup = path.join(parent, `.onset-publish-backup-${Date.now()}-${process.pid}`);
      fs.renameSync(absDest, backup);
    }
    fs.renameSync(staging, absDest);
  } catch (err) {
    removeTree(staging);
    if (backup && fs.existsSync(backup) && !fs.existsSync(absDest)) {
      try {
        fs.renameSync(backup, absDest);
      } catch (restoreErr) {
        throw new Error(
          `解包替换失败（${(err as Error).message}），且恢复旧目录失败（${(restoreErr as Error).message}）；旧目录备份保留在：${backup}`,
          { cause: err },
        );
      }
    }
    throw err;
  }
  if (backup) removeTree(backup);

  return {
    destination: absDest,
    manifest: validated.manifest,
    draft: validated.draft,
    file_count: validated.files.size,
    bytes: totalBytes,
  };
}
