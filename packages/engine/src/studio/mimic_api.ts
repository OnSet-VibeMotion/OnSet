/** Projectless Video Mimic HTTP API. Runs and uploads live in the user data directory, never in a project. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, envMap } from '../envutil';
import type { ProbeOptions, StyleDNA } from '../mimic';
import { compileStyle, listMimicStyles, type MimicStyleListItem, probeVideo, validateStyleSlug } from '../mimic';
import { DecodeError, decodeJSON, goMap, methodNotAllowed, serveFile, writeError, writeJSON } from './http';
import { maxUploadBytes, safeFileName } from './uploads';
import { disposition, multipartBoundary, readMultipart } from './uploads_multipart';

export const MimicRunsDirEnv = 'ONSET_MIMIC_RUNS_DIR';
const ProbeTimeoutMs = 5 * 60_000;
const RunIDPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/;
const VideoExtensions = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v']);
const activeProbes = new Set<AbortController>();

class MimicError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface MimicRun {
  id: string;
  dir: string;
  probeDir: string;
}

export function cancelMimicProbes(): void {
  for (const controller of activeProbes) controller.abort(new Error('Studio 正在关闭'));
  activeProbes.clear();
}

function runsDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[MimicRunsDirEnv]?.trim();
  if (override) return path.resolve(override);
  const base = dataDir(env);
  if (!base) throw new Error('无法确定 Mimic 运行目录：缺少 HOME 或 ONSET_MIMIC_RUNS_DIR');
  return path.join(base, 'mimic', 'runs');
}

function createRun(): MimicRun {
  const root = runsDir();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const realRoot = fs.realpathSync(root);
  const id = crypto.randomUUID();
  const dir = path.join(realRoot, id);
  fs.mkdirSync(dir, { mode: 0o700 });
  fs.mkdirSync(path.join(dir, 'source'), { mode: 0o700 });
  return { id, dir, probeDir: path.join(dir, 'probe') };
}

function existingRun(id: string): MimicRun {
  if (!RunIDPattern.test(id) || id.includes('..')) throw new MimicError(400, 'invalid_run_id', '无效的 Mimic runId');
  const root = runsDir();
  if (!fs.existsSync(root)) throw new MimicError(404, 'run_not_found', `找不到 Mimic 分析：${id}`);
  const realRoot = fs.realpathSync(root);
  const dir = path.join(realRoot, id);
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) throw new MimicError(404, 'run_not_found', `找不到 Mimic 分析：${id}`);
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new MimicError(403, 'forbidden', 'Mimic 分析目录不能是符号链接');
  const realDir = fs.realpathSync(dir);
  if (path.dirname(realDir) !== realRoot) throw new MimicError(403, 'forbidden', 'Mimic 分析目录越界');
  return { id, dir: realDir, probeDir: path.join(realDir, 'probe') };
}

function errorResponse(error: unknown, fallback: string): Response {
  if (error instanceof MimicError) return writeError(error.status, error.code, error.message);
  if (error instanceof DecodeError) return writeError(400, 'invalid_json', error.message);
  const message = error instanceof Error ? error.message : String(error);
  return writeError(400, fallback, message);
}

function videoPath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new MimicError(400, 'invalid_request', '需要 videoPath');
  if (!VideoExtensions.has(path.extname(value).toLowerCase()))
    throw new MimicError(400, 'unsupported_video', '仅支持 MP4 / MOV / WebM / MKV / M4V 视频');
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(value));
  } catch {
    throw new MimicError(404, 'video_not_found', `找不到参考视频：${value}`);
  }
  if (!fs.statSync(real).isFile()) throw new MimicError(400, 'invalid_video', '参考视频必须是普通文件');
  if (fs.statSync(real).size > maxUploadBytes) throw new MimicError(413, 'video_too_large', '视频超过 512 MB');
  return real;
}

function probeOptions(body: Record<string, unknown>): Pick<ProbeOptions, 'maxShots' | 'sensitivity'> {
  const out: Pick<ProbeOptions, 'maxShots' | 'sensitivity'> = {};
  if (body.maxShots !== undefined) {
    if (typeof body.maxShots !== 'number') throw new MimicError(400, 'invalid_request', 'maxShots 必须是数字');
    out.maxShots = body.maxShots;
  }
  if (body.sensitivity !== undefined) {
    if (typeof body.sensitivity !== 'number') throw new MimicError(400, 'invalid_request', 'sensitivity 必须是数字');
    out.sensitivity = body.sensitivity;
  }
  return out;
}

function uploadedName(request: Request, multipartName = ''): string {
  let header = request.headers.get('X-Onset-Filename') ?? request.headers.get('X-File-Name') ?? '';
  try {
    header = decodeURIComponent(header);
  } catch {
    throw new MimicError(400, 'invalid_filename', '视频文件名编码无效');
  }
  const original = multipartName || header || 'reference.mp4';
  const basename = original.split(/[\\/]/).pop() || 'reference.mp4';
  const name = safeFileName(basename);
  if (!VideoExtensions.has(path.extname(name).toLowerCase()))
    throw new MimicError(400, 'unsupported_video', '上传文件名必须以 .mp4 / .mov / .webm / .mkv / .m4v 结尾');
  return name;
}

async function saveUpload(request: Request, run: MimicRun): Promise<string> {
  const type = request.headers.get('Content-Type') ?? '';
  const boundary = multipartBoundary(type);
  if (!request.body || (!boundary && !type.toLowerCase().startsWith('video/') && type !== 'application/octet-stream'))
    throw new MimicError(400, 'invalid_upload', '需要 video/*、application/octet-stream 或 multipart 视频上传');
  const length = Number(request.headers.get('Content-Length') ?? 0);
  if (length > maxUploadBytes) throw new MimicError(413, 'video_too_large', '视频超过 512 MB');
  let fd = -1;
  let size = 0;
  let target = '';
  const start = (name: string): void => {
    target = path.join(run.dir, 'source', uploadedName(request, name));
    fd = fs.openSync(target, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
  };
  const write = (chunk: Buffer): void => {
    size += chunk.length;
    if (size > maxUploadBytes) throw new MimicError(413, 'video_too_large', '视频超过 512 MB');
    fs.writeSync(fd, chunk);
  };
  try {
    if (boundary) {
      let seen = false;
      await readMultipart(request.body, boundary, maxUploadBytes + (1 << 20), {
        start(headers) {
          const part = disposition(headers['content-disposition'] ?? '');
          if ((part.formName !== 'file' && part.formName !== 'video') || !part.fileName) return false;
          if (seen) throw new MimicError(400, 'invalid_upload', '一次只能分析一个视频');
          seen = true;
          start(part.fileName);
          return true;
        },
        data: write,
        end() {
          if (size === 0) throw new MimicError(400, 'invalid_upload', '视频文件是空的');
          fs.closeSync(fd);
          fd = -1;
        },
      });
      if (!seen) throw new MimicError(400, 'no_file', '没有收到 file 或 video 字段');
    } else {
      start('');
      const reader = request.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        write(Buffer.from(value));
      }
      if (size === 0) throw new MimicError(400, 'invalid_upload', '视频文件是空的');
      fs.closeSync(fd);
      fd = -1;
    }
    return target;
  } finally {
    if (fd >= 0) fs.closeSync(fd);
  }
}

async function runProbe(
  run: MimicRun,
  source: string,
  options: Pick<ProbeOptions, 'maxShots' | 'sensitivity'>,
  request: Request,
) {
  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort(new Error('拉片分析已取消'));
  request.signal.addEventListener('abort', cancel, { once: true });
  if (request.signal.aborted) cancel();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('拉片分析超过 5 分钟'));
  }, ProbeTimeoutMs);
  timer.unref?.();
  activeProbes.add(controller);
  try {
    return await probeVideo(source, { ...options, outDir: run.probeDir, env: envMap(), signal: controller.signal });
  } catch (error) {
    if (timedOut) throw new MimicError(408, 'probe_timeout', '拉片分析超过 5 分钟，请换较短的视频');
    if (request.signal.aborted) throw new MimicError(499, 'request_cancelled', '拉片分析已取消');
    throw error;
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', cancel);
    activeProbes.delete(controller);
  }
}

function artifactURL(runId: string, relative: string): string {
  return `/api/mimic/artifact/${runId}/${relative.split('/').map(encodeURIComponent).join('/')}`;
}

function probeJSON(run: MimicRun, dna: StyleDNA, videoMDPath: string): Response {
  const urls = (paths: string[]): string[] => paths.filter(Boolean).map((file) => artifactURL(run.id, file));
  return writeJSON(
    200,
    goMap({
      runId: run.id,
      dna,
      videoMd: fs.readFileSync(videoMDPath, 'utf8'),
      artifacts: {
        keyframes: urls(dna.shots.map((shot) => shot.keyframePath)),
        bursts: urls(dna.shots.map((shot) => shot.burstPath)),
        seams: urls(dna.transitions.cuts.map((cut) => cut.seamSheetPath)),
      },
    }),
  );
}

export async function mimicProbeAPI(request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let run: MimicRun | undefined;
  try {
    const type = request.headers.get('Content-Type') ?? '';
    const json = type === '' || type.toLowerCase().includes('application/json');
    const body = json ? await decodeJSON(request) : {};
    run = createRun();
    const source = json ? videoPath(body.videoPath) : await saveUpload(request, run);
    const probed = await runProbe(run, source, probeOptions(body), request);
    return probeJSON(run, probed.dna, probed.videoMDPath);
  } catch (error) {
    if (run) fs.rmSync(run.dir, { recursive: true, force: true });
    return errorResponse(error, 'probe_failed');
  }
}

export function mimicArtifactAPI(request: Request, rest: string): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');
  try {
    const parts = rest.replace(/^\/+/, '').split('/');
    const run = existingRun(parts.shift() ?? '');
    const relative = parts.join('/');
    if (!/^(keyframes|bursts|seams)\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}\.png$/.test(relative) || relative.includes('..'))
      throw new MimicError(400, 'invalid_artifact', '只允许读取 keyframes / bursts / seams 下的 PNG');
    const file = path.join(run.probeDir, relative);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) throw new MimicError(404, 'artifact_not_found', '拉片图片不存在');
    if (stat.isSymbolicLink() || !stat.isFile()) throw new MimicError(403, 'forbidden', '拉片图片不能是符号链接');
    const realRoot = fs.realpathSync(run.probeDir);
    const realFile = fs.realpathSync(file);
    const rel = path.relative(realRoot, realFile);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
      throw new MimicError(403, 'forbidden', '拉片图片越出分析目录');
    return serveFile(request, realFile, {
      'Content-Type': 'image/png',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    });
  } catch (error) {
    return errorResponse(error, 'artifact_failed');
  }
}

function describeStyle(item: MimicStyleListItem): Record<string, unknown> {
  const slug = item.styleKey.slice(item.styleKey.lastIndexOf('/') + 1);
  const result: Record<string, unknown> = { id: item.id, slug, title: item.title, styleKey: item.styleKey };
  try {
    const file = path.join(item.pluginDir, 'styles', slug, 'style-dna.json');
    if (fs.statSync(file).size <= 2 << 20) {
      const dna = JSON.parse(fs.readFileSync(file, 'utf8')) as StyleDNA;
      result.palette = dna.palette;
      result.pacing = dna.cadence.pacing;
    }
    const stat = fs.statSync(file);
    result.createdAt = new Date(stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs).toISOString();
  } catch {
    // A damaged optional summary must not hide an otherwise installed style.
  }
  return result;
}

function styleList(): Record<string, unknown>[] {
  return listMimicStyles({ env: envMap() }).map(describeStyle);
}

export function mimicStylesAPI(request: Request): Response {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    return writeJSON(200, goMap({ styles: styleList() }));
  } catch (error) {
    return writeError(500, 'styles_unavailable', error instanceof Error ? error.message : String(error));
  }
}

export async function mimicExtractStyleAPI(request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let created: MimicRun | undefined;
  let probeFinished = false;
  try {
    const body = await decodeJSON(request);
    if (typeof body.name !== 'string') throw new MimicError(400, 'invalid_request', '需要风格标识 name');
    const name = validateStyleSlug(body.name);
    for (const key of ['title', 'notes']) {
      if (body[key] !== undefined && typeof body[key] !== 'string')
        throw new MimicError(400, 'invalid_request', `${key} 必须是字符串`);
    }
    let run: MimicRun;
    if (body.runId !== undefined && body.runId !== '') {
      if (typeof body.runId !== 'string' || body.videoPath)
        throw new MimicError(400, 'invalid_request', 'runId 与 videoPath 只能选一个');
      run = existingRun(body.runId);
    } else {
      created = createRun();
      run = created;
      const probed = await runProbe(run, videoPath(body.videoPath), probeOptions(body), request);
      probeFinished = true;
      run.probeDir = probed.outDir;
    }
    const result = compileStyle({
      probeDir: run.probeDir,
      name,
      title: body.title as string | undefined,
      notes: body.notes as string | undefined,
      install: true,
      env: envMap(),
    });
    const plugin = describeStyle({
      id: result.pluginId,
      title: result.style.cn,
      styleKey: result.styleKey,
      pluginDir: result.pluginDir,
      installed: true,
    });
    return writeJSON(201, goMap({ runId: run.id, plugin }));
  } catch (error) {
    if (created && !probeFinished) fs.rmSync(created.dir, { recursive: true, force: true });
    return errorResponse(error, 'extract_style_failed');
  }
}
