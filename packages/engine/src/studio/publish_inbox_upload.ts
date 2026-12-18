/**
 * 独立发布收件箱的导入与文件上传请求处理（支持 JSON 路径与 multipart/form-data）。
 *
 * - 文件流分块写盘处理短写（writeAllSync 循环）
 * - multipart 文本字段独立设字节预算（防大文本字段 OOM）
 * - 主路径类型错误统一在 400 处理块捕获
 * - POST /cover 要求显式提供字符串 path，缺失或 null 不得误清已有封面
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTree } from '../fsutil';
import { PublishBundleZipLimits } from '../publishbundle';
import { DecodeError, decodeJSON, fieldString, goMap, methodNotAllowed, writeError, writeJSON } from './http';
import { addLocalVideoToInbox, importBundleToInbox, importFolderToInbox } from './publish_inbox_import';
import { serializeInboxItem } from './publish_inbox_status';
import { replaceInboxCoverBuffer, updateInboxItem } from './publish_inbox_store';
import { disposition, multipartBoundary, readMultipart } from './uploads_multipart';

const MaxCoverUploadBytes = 25 * 1024 * 1024;
const MaxMultipartTextFieldBytes = 256 * 1024;
const MaxMultipartTotalTextBytes = 512 * 1024;

function writeAllSync(fd: number, chunk: Buffer): void {
  let offset = 0;
  while (offset < chunk.length) {
    const written = fs.writeSync(fd, chunk, offset, chunk.length - offset);
    if (written <= 0) throw new Error('写入上传临时文件失败（短写且无进展）');
    offset += written;
  }
}

export function asStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

export function asTagsRecord(raw: unknown): Record<string, string[]> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) out[k] = v.map(String);
  }
  return out;
}

async function readMultipartFieldsAndFiles(
  request: Request,
  limit: number,
  tmpDir: string,
): Promise<{ fields: Record<string, string>; files: Record<string, { path: string; name: string }> }> {
  const boundary = multipartBoundary(request.headers.get('Content-Type') ?? '');
  if (!boundary || !request.body) throw new Error('请求必须是 multipart/form-data');

  const fields: Record<string, string> = {};
  const files: Record<string, { path: string; name: string }> = {};
  let currentField = '';
  let currentFileName = '';
  let currentFd: number | null = null;
  let currentFilePath = '';
  let textChunks: Buffer[] = [];
  let fieldTextBytes = 0;
  let totalTextBytes = 0;
  let seq = 0;

  const closeFd = () => {
    if (currentFd !== null) {
      fs.closeSync(currentFd);
      currentFd = null;
    }
  };

  try {
    await readMultipart(request.body, boundary, limit, {
      start(headers) {
        const disp = disposition(headers['content-disposition'] ?? '');
        currentField = disp.formName;
        currentFileName = disp.fileName;
        textChunks = [];
        fieldTextBytes = 0;
        closeFd();
        if (!currentField) return false;
        if (currentFileName) {
          seq++;
          const ext = path.extname(currentFileName).replace(/[^a-zA-Z0-9.]/g, '') || '.bin';
          currentFilePath = path.join(tmpDir, `upload-${seq}${ext}`);
          currentFd = fs.openSync(currentFilePath, 'w', 0o600);
        }
        return true;
      },
      data(chunk) {
        if (currentFd !== null) {
          writeAllSync(currentFd, chunk);
          return;
        }
        fieldTextBytes += chunk.length;
        totalTextBytes += chunk.length;
        if (fieldTextBytes > MaxMultipartTextFieldBytes || totalTextBytes > MaxMultipartTotalTextBytes) {
          throw new Error(`表单文本字段超出大小上限（单字段 ${MaxMultipartTextFieldBytes} 字节）`);
        }
        textChunks.push(Buffer.from(chunk));
      },
      end() {
        if (currentFd !== null) {
          closeFd();
          files[currentField] = { path: currentFilePath, name: currentFileName };
        } else if (currentField) {
          fields[currentField] = Buffer.concat(textChunks).toString('utf8');
        }
        currentField = '';
        currentFileName = '';
        textChunks = [];
        fieldTextBytes = 0;
      },
    });
  } finally {
    closeFd();
  }
  return { fields, files };
}

export async function handleImportBundle(request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const ct = request.headers.get('Content-Type') ?? '';
  if (multipartBoundary(ct)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-inbox-upload-'));
    try {
      const { fields, files } = await readMultipartFieldsAndFiles(request, PublishBundleZipLimits.maxBytes, tmp);
      const uploaded = files.file ?? files.bundle ?? Object.values(files)[0];
      if (!uploaded) return writeError(400, 'invalid_request', '请上传 .onset-publish.zip 发布包文件');
      const meta = importBundleToInbox(uploaded.path, { label: fields.label });
      return writeJSON(201, goMap({ item: serializeInboxItem(meta) }));
    } catch (err) {
      return writeError(400, 'import_bundle_failed', (err as Error).message);
    } finally {
      removeTree(tmp);
    }
  }
  let bundlePath: string;
  let label: string;
  try {
    const body = await decodeJSON(request);
    bundlePath = fieldString(body, 'path').trim();
    label = fieldString(body, 'label');
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }
  if (!bundlePath) return writeError(400, 'invalid_request', '请提供发布包路径 path');
  try {
    const abs = path.resolve(bundlePath);
    const meta =
      fs.existsSync(abs) && fs.statSync(abs).isDirectory()
        ? importFolderToInbox(abs, { label })
        : importBundleToInbox(abs, { label });
    return writeJSON(201, goMap({ item: serializeInboxItem(meta) }));
  } catch (err) {
    return writeError(400, 'import_bundle_failed', (err as Error).message);
  }
}

export async function handleFromLocal(request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const ct = request.headers.get('Content-Type') ?? '';
  if (multipartBoundary(ct)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-inbox-video-'));
    try {
      const { fields, files } = await readMultipartFieldsAndFiles(request, PublishBundleZipLimits.maxBytes, tmp);
      const video = files.video ?? files.file;
      if (!video) return writeError(400, 'invalid_request', '请选择视频文件');
      const cover = files.cover;
      const fallbackTitle = path.basename(video.name, path.extname(video.name));
      const meta = addLocalVideoToInbox({
        videoPath: video.path,
        coverPath: cover?.path,
        title: fields.title?.trim() || fallbackTitle,
        content: fields.content ?? '',
        tags: fields.tags ?? '',
        platform: fields.platform,
        label: fields.label?.trim() || fields.title?.trim() || fallbackTitle,
      });
      return writeJSON(201, goMap({ item: serializeInboxItem(meta) }));
    } catch (err) {
      return writeError(400, 'from_local_failed', (err as Error).message);
    } finally {
      removeTree(tmp);
    }
  }
  let body: Record<string, unknown>;
  let videoPath: string;
  let coverPath: string;
  let title: string;
  let platform: string;
  let label: string;
  try {
    body = await decodeJSON(request);
    videoPath = (fieldString(body, 'video_path') || fieldString(body, 'path')).trim();
    coverPath = fieldString(body, 'cover_path');
    title = fieldString(body, 'title') || fieldString(body, 'primary_title');
    platform = fieldString(body, 'platform');
    label = fieldString(body, 'label');
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }
  if (!videoPath) return writeError(400, 'invalid_request', '请提供本地视频路径 video_path');
  const tagsRaw = body.tags ?? body.hashtags;
  const tags = Array.isArray(tagsRaw) ? tagsRaw.map(String) : typeof tagsRaw === 'string' ? tagsRaw : undefined;
  try {
    const meta = addLocalVideoToInbox({
      videoPath,
      coverPath: coverPath || undefined,
      title: title || undefined,
      content:
        typeof body.content === 'string'
          ? body.content
          : typeof body.introduction === 'string'
            ? body.introduction
            : undefined,
      tags,
      platform: platform || undefined,
      platformTitles: asStringRecord(body.platform_titles),
      platformHashtags: asTagsRecord(body.platform_hashtags),
      label: label || undefined,
    });
    return writeJSON(201, goMap({ item: serializeInboxItem(meta) }));
  } catch (err) {
    return writeError(400, 'from_local_failed', (err as Error).message);
  }
}

export async function handleCoverUpdate(
  id: string,
  request: Request,
  withHostWrite: <T>(fn: () => T) => T = (fn) => fn(),
): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const ct = request.headers.get('Content-Type') ?? '';
  if (multipartBoundary(ct)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-inbox-cover-'));
    try {
      const { files } = await readMultipartFieldsAndFiles(request, MaxCoverUploadBytes, tmp);
      const cover = files.file ?? files.cover ?? Object.values(files)[0];
      if (!cover) return writeError(400, 'invalid_request', '请上传封面图片');
      const buf = fs.readFileSync(cover.path);
      const meta = withHostWrite(() => replaceInboxCoverBuffer(id, cover.name, buf));
      return writeJSON(200, goMap({ item: serializeInboxItem(meta) }));
    } catch (err) {
      return writeError(400, 'cover_update_failed', (err as Error).message);
    } finally {
      removeTree(tmp);
    }
  }
  let body: Record<string, unknown>;
  try {
    body = await decodeJSON(request);
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }
  if (typeof body.path !== 'string') {
    return writeError(400, 'invalid_request', '请明确提供字符串字段 path（传空串 "" 清除封面）');
  }
  const coverPath = body.path;
  try {
    const meta = withHostWrite(() => updateInboxItem(id, { cover_path: coverPath }));
    return writeJSON(200, goMap({ item: serializeInboxItem(meta) }));
  } catch (err) {
    return writeError(400, 'cover_update_failed', (err as Error).message);
  }
}
