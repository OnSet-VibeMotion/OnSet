/**
 * 独立发布收件箱的导入与文件上传请求处理（支持 JSON 路径与 multipart/form-data）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTree } from '../fsutil';
import { PublishBundleZipLimits } from '../publishbundle';
import { DecodeError, decodeJSON, fieldString, goMap, methodNotAllowed, writeError, writeJSON } from './http';
import { serializeInboxItem } from './publish_inbox_status';
import {
  addLocalVideoToInbox,
  importBundleToInbox,
  importFolderToInbox,
  replaceInboxCoverBuffer,
  updateInboxItem,
} from './publish_inbox_store';
import { disposition, multipartBoundary, readMultipart } from './uploads_multipart';

const MaxCoverUploadBytes = 25 * 1024 * 1024;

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
        if (currentFd !== null) fs.writeSync(currentFd, chunk);
        else textChunks.push(Buffer.from(chunk));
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
  let body: Record<string, unknown>;
  try {
    body = await decodeJSON(request);
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }
  const bundlePath = fieldString(body, 'path').trim();
  if (!bundlePath) return writeError(400, 'invalid_request', '请提供发布包路径 path');
  try {
    const abs = path.resolve(bundlePath);
    const meta =
      fs.existsSync(abs) && fs.statSync(abs).isDirectory()
        ? importFolderToInbox(abs, { label: fieldString(body, 'label') })
        : importBundleToInbox(abs, { label: fieldString(body, 'label') });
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
  try {
    body = await decodeJSON(request);
  } catch (err) {
    return writeError(400, 'invalid_json', err instanceof DecodeError ? err.message : (err as Error).message);
  }
  const videoPath = (fieldString(body, 'video_path') || fieldString(body, 'path')).trim();
  if (!videoPath) return writeError(400, 'invalid_request', '请提供本地视频路径 video_path');
  const tagsRaw = body.tags ?? body.hashtags;
  const tags = Array.isArray(tagsRaw) ? tagsRaw.map(String) : typeof tagsRaw === 'string' ? tagsRaw : undefined;
  try {
    const meta = addLocalVideoToInbox({
      videoPath,
      coverPath: fieldString(body, 'cover_path') || undefined,
      title: fieldString(body, 'title') || fieldString(body, 'primary_title') || undefined,
      content:
        typeof body.content === 'string'
          ? body.content
          : typeof body.introduction === 'string'
            ? body.introduction
            : undefined,
      tags,
      platform: fieldString(body, 'platform') || undefined,
      platformTitles: asStringRecord(body.platform_titles),
      platformHashtags: asTagsRecord(body.platform_hashtags),
      label: fieldString(body, 'label') || undefined,
    });
    return writeJSON(201, goMap({ item: serializeInboxItem(meta) }));
  } catch (err) {
    return writeError(400, 'from_local_failed', (err as Error).message);
  }
}

export async function handleCoverUpdate(id: string, request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const ct = request.headers.get('Content-Type') ?? '';
  if (multipartBoundary(ct)) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-inbox-cover-'));
    try {
      const { files } = await readMultipartFieldsAndFiles(request, MaxCoverUploadBytes, tmp);
      const cover = files.file ?? files.cover ?? Object.values(files)[0];
      if (!cover) return writeError(400, 'invalid_request', '请上传封面图片');
      const meta = replaceInboxCoverBuffer(id, cover.name, fs.readFileSync(cover.path));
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
  try {
    const meta = updateInboxItem(id, { cover_path: fieldString(body, 'path') });
    return writeJSON(200, goMap({ item: serializeInboxItem(meta) }));
  } catch (err) {
    return writeError(400, 'cover_update_failed', (err as Error).message);
  }
}
