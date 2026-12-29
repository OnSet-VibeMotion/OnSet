/**
 * Clean-room, zero-GPL pluggable Image-to-3D `.glb` bridge.
 * Supports HTTP endpoint (multipart or JSON) and shell-free local CLI templates,
 * validates glTF v2 binary headers, optionally normalizes via headless Blender,
 * and auto-ingests into the content-addressed local Blender asset library.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { type AssetBoundsMm, type AssetLibraryEntry, addAsset } from './asset-library';
import type { BlenderRunnerFn } from './bridge';
import { type BlenderEnv, defaultExecFile, type ExecFileFn, resultCode, resultError } from './exec';
import {
  assertImage3dEndpointUrl,
  buildImage3dCommandArgv,
  buildImage3dSetupGuide,
  DefaultImage3dMaxBytes,
  DefaultImage3dTimeoutMs,
  type GlbValidationResult,
  type ImageTo3dSetupGuide,
  image3dNormalizePythonSource,
  imageMimeType,
  readBoundedResponseBytes,
  SupportedImageExts,
  sanitizeEndpointForMetadata,
  validateGlbBuffer,
  validateGlbFile,
} from './image-to-3d-helpers';
import { existingFile, outputPath } from './paths';
import { runBlender } from './runner';

export const Image3dUrlEnv = 'ONSET_IMAGE3D_URL';
export const Image3dCmdEnv = 'ONSET_IMAGE3D_CMD';
export const Image3dApiKeyEnv = 'ONSET_IMAGE3D_API_KEY';

export type Image3dRequestFormat = 'multipart' | 'json';

export interface ImageTo3dOptions {
  image: string;
  out?: string;
  endpoint?: string;
  cmd?: string;
  apiKey?: string;
  requestFormat?: Image3dRequestFormat;
  normalize?: boolean;
  targetSizeMeters?: number;
  saveToLib?: boolean;
  libDir?: string;
  name?: string;
  category?: string;
  license?: string;
  tags?: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  env?: BlenderEnv;
  projectDir?: string;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  execFileFn?: ExecFileFn;
  runnerFn?: BlenderRunnerFn;
}

export interface ImageTo3dUnconfiguredResult {
  ok: false;
  configured: false;
  error: string;
  setup_guide: ImageTo3dSetupGuide;
}

export interface ImageTo3dSuccessResult {
  ok: true;
  configured: true;
  backend: 'endpoint' | 'cmd';
  image: string;
  source_image_sha256: string;
  glb_path: string;
  bytes: number;
  glb_validation: GlbValidationResult;
  normalized: boolean;
  normalize_warning?: string;
  bounds_mm?: AssetBoundsMm;
  triangle_count?: number;
  library_entry?: AssetLibraryEntry;
  metadata: Record<string, string | number | boolean>;
  generated_at: string;
}

export type ImageTo3dResult = ImageTo3dUnconfiguredResult | ImageTo3dSuccessResult;

async function downloadGlbUrl(
  rawUrl: string,
  fetchImpl: typeof fetch,
  maxBytes: number,
  signal: AbortSignal,
  headers: Record<string, string>,
): Promise<Uint8Array> {
  let current = assertImage3dEndpointUrl(rawUrl).toString();
  for (let i = 0; i <= 3; i++) {
    const resp = await fetchImpl(current, { method: 'GET', redirect: 'manual', signal, headers });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      void resp.body?.cancel().catch(() => {});
      if (!loc || i === 3) throw new Error(`Image-to-3D GLB 下载重定向异常：${current}`);
      current = assertImage3dEndpointUrl(new URL(loc, current).toString()).toString();
      continue;
    }
    if (!resp.ok) {
      void resp.body?.cancel().catch(() => {});
      throw new Error(`Image-to-3D GLB 下载失败：HTTP ${resp.status}`);
    }
    return readBoundedResponseBytes(resp, maxBytes, signal);
  }
  throw new Error(`Image-to-3D GLB 下载重定向次数过多：${rawUrl}`);
}

async function fetchGlbFromEndpoint(
  endpointUrl: URL,
  imagePath: string,
  imageBytes: Buffer,
  opts: ImageTo3dOptions,
  timeoutMs: number,
  maxBytes: number,
): Promise<Uint8Array> {
  const fetchImpl = opts.fetchFn ?? fetch;
  const apiKey = opts.apiKey ?? opts.env?.[Image3dApiKeyEnv] ?? '';
  const authHeaders: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(opts.signal?.reason);
  if (opts.signal?.aborted) ctrl.abort(opts.signal.reason);
  else opts.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(new Error(`Image-to-3D 请求超时（${timeoutMs}ms）`)), timeoutMs);
  try {
    const format = opts.requestFormat ?? 'multipart';
    const mime = imageMimeType(imagePath);
    const filename = path.basename(imagePath);
    let body: string | FormData;
    const headers: Record<string, string> = { ...authHeaders };
    if (format === 'json') {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify({
        image_base64: imageBytes.toString('base64'),
        filename,
        mime_type: mime,
        format: 'glb',
      });
    } else {
      const form = new FormData();
      form.append('image', new Blob([new Uint8Array(imageBytes)], { type: mime }), filename);
      form.append('format', 'glb');
      body = form;
    }

    const response = await fetchImpl(endpointUrl.toString(), {
      method: 'POST',
      headers,
      body,
      signal: ctrl.signal,
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`Image-to-3D 服务返回 HTTP ${response.status}`);
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const raw = await readBoundedResponseBytes(response, maxBytes, ctrl.signal);
    if (contentType.includes('application/json') || (raw.byteLength > 0 && raw[0] === 0x7b)) {
      const parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
      if (typeof parsed.glb_base64 === 'string' && parsed.glb_base64.trim()) {
        return new Uint8Array(Buffer.from(parsed.glb_base64.trim(), 'base64'));
      }
      const glbUrl = [parsed.glb_url, parsed.model_url, parsed.url].find(
        (val): val is string => typeof val === 'string' && val.trim().length > 0,
      );
      if (glbUrl) {
        const resolvedUrl = new URL(glbUrl, endpointUrl).toString();
        return downloadGlbUrl(resolvedUrl, fetchImpl, maxBytes, ctrl.signal, authHeaders);
      }
      throw new Error('Image-to-3D JSON 响应缺少 glb_base64 或 glb_url 字段');
    }
    return raw;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

export async function runImageTo3d(opts: ImageTo3dOptions): Promise<ImageTo3dResult> {
  if (opts.endpoint && opts.cmd) throw new Error('--endpoint 与 --cmd 不能同时指定');
  const env = opts.env ?? process.env;
  const endpointRaw = opts.endpoint?.trim() || (!opts.cmd ? env[Image3dUrlEnv]?.trim() : '');
  const cmdRaw = opts.cmd?.trim() || (!opts.endpoint ? env[Image3dCmdEnv]?.trim() : '');
  if (!endpointRaw && !cmdRaw) {
    return {
      ok: false,
      configured: false,
      error: `未配置 Image-to-3D 后端（请传 --endpoint / --cmd 或设置 ${Image3dUrlEnv} / ${Image3dCmdEnv}）`,
      setup_guide: buildImage3dSetupGuide(),
    };
  }

  const imagePath = existingFile(opts.image, 'image');
  const imageExt = path.extname(imagePath).toLowerCase();
  if (!(SupportedImageExts as readonly string[]).includes(imageExt)) {
    throw new Error(`不支持的输入图片格式（仅支持 ${SupportedImageExts.join('/')}）：${opts.image}`);
  }
  const targetSize = opts.targetSizeMeters ?? 1.0;
  if (!Number.isFinite(targetSize) || targetSize < 0.001 || targetSize > 1000) {
    throw new Error('--target-size 必须是 0.001..1000 米之间的有限数字');
  }
  const timeoutMs = opts.timeoutMs ?? DefaultImage3dTimeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3_600_000) {
    throw new Error('timeoutMs 必须是 1..3600000 的整数');
  }
  const maxBytes = opts.maxBytes ?? DefaultImage3dMaxBytes;
  const outPath = outputPath(
    opts.out ?? path.join(path.dirname(imagePath), `${path.basename(imagePath, imageExt)}.glb`),
    '--out',
    '.glb',
  );

  const imageBytes = fs.readFileSync(imagePath);
  const sourceImageSha256 = crypto.createHash('sha256').update(imageBytes).digest('hex');
  const backend: 'endpoint' | 'cmd' = endpointRaw ? 'endpoint' : 'cmd';
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-image3d-'));

  try {
    const tempRawGlb = path.join(workDir, 'raw.glb');
    let backendTarget = '';
    if (backend === 'endpoint') {
      const endpointUrl = assertImage3dEndpointUrl(endpointRaw!);
      backendTarget = sanitizeEndpointForMetadata(endpointUrl);
      const glbBytes = await fetchGlbFromEndpoint(endpointUrl, imagePath, imageBytes, opts, timeoutMs, maxBytes);
      fs.writeFileSync(tempRawGlb, glbBytes);
    } else {
      const argv = buildImage3dCommandArgv(cmdRaw!, imagePath, tempRawGlb);
      backendTarget = path.basename(argv.file);
      const exec = opts.execFileFn ?? defaultExecFile;
      const run = await exec(argv.file, argv.args, {
        env,
        cwd: opts.projectDir,
        timeoutMs,
        signal: opts.signal,
      });
      if (resultCode(run) !== 0) {
        throw new Error(resultError(run, `Image-to-3D 本地命令执行失败（退出码 ${resultCode(run)}）`));
      }
      if (!fs.existsSync(tempRawGlb) || fs.statSync(tempRawGlb).size === 0) {
        throw new Error('Image-to-3D 本地命令未输出非空 .glb 文件');
      }
    }

    let finalTempGlb = tempRawGlb;
    let glbBytes = fs.readFileSync(finalTempGlb);
    let validation = validateGlbBuffer(glbBytes);
    if (!validation.valid) {
      throw new Error(`生成的 .glb 校验失败：${validation.reason}`);
    }

    let normalized = false;
    let normalizeWarning: string | undefined;
    let boundsMm: AssetBoundsMm | undefined;
    let triangleCount: number | undefined;
    if (opts.normalize) {
      const normScript = path.join(workDir, 'normalize.py');
      const tempNormGlb = path.join(workDir, 'normalized.glb');
      fs.writeFileSync(normScript, image3dNormalizePythonSource(), { mode: 0o600 });
      const run = await (opts.runnerFn ?? runBlender)({
        script: normScript,
        empty: true,
        args: ['--in', tempRawGlb, '--out', tempNormGlb, '--target-size', String(targetSize)],
        env,
        projectDir: opts.projectDir,
        timeoutMs,
        signal: opts.signal,
      });
      if (run.code === 2) {
        normalizeWarning = run.error ?? run.installHint ?? '未检测到可用 Blender，已保留原始有效 .glb';
      } else if (!run.ok) {
        throw new Error(run.error ?? `Blender GLB 归一化失败（退出码 ${run.code}）`);
      } else {
        const normValidation = validateGlbFile(tempNormGlb);
        if (!normValidation.valid) {
          throw new Error(`归一化后的 .glb 校验失败：${normValidation.reason}`);
        }
        finalTempGlb = tempNormGlb;
        glbBytes = fs.readFileSync(tempNormGlb);
        validation = normValidation;
        normalized = true;
        const bm = run.data?.bounds_mm as Record<string, unknown> | undefined;
        if (bm && typeof bm.x === 'number' && typeof bm.y === 'number' && typeof bm.z === 'number') {
          boundsMm = { x: bm.x, y: bm.y, z: bm.z };
        }
        if (typeof run.data?.triangle_count === 'number' && Number.isSafeInteger(run.data.triangle_count)) {
          triangleCount = run.data.triangle_count;
        }
      }
    }

    atomicWrite(outPath, glbBytes);
    const generatedAt = new Date().toISOString();
    const metadata: Record<string, string | number | boolean> = {
      source_image_sha256: sourceImageSha256,
      backend,
      backend_target: backendTarget,
      normalized,
      generated_at: generatedAt,
      ...(boundsMm ? { bounds_mm: `${boundsMm.x}x${boundsMm.y}x${boundsMm.z}` } : {}),
    };

    let libraryEntry: AssetLibraryEntry | undefined;
    if (opts.saveToLib !== false) {
      libraryEntry = addAsset(outPath, {
        workDir: opts.libDir ?? opts.projectDir ?? process.cwd(),
        name: opts.name?.trim() || path.basename(outPath, '.glb'),
        category: opts.category?.trim() || 'image-to-3d',
        license: opts.license?.trim() || undefined,
        tags: [...new Set([...(opts.tags ?? []), 'image-to-3d', backend])],
        boundsMm,
        polyCount: triangleCount,
        metadata,
      });
    }

    return {
      ok: true,
      configured: true,
      backend,
      image: imagePath,
      source_image_sha256: sourceImageSha256,
      glb_path: outPath,
      bytes: glbBytes.byteLength,
      glb_validation: validation,
      normalized,
      ...(normalizeWarning ? { normalize_warning: normalizeWarning } : {}),
      ...(boundsMm ? { bounds_mm: boundsMm } : {}),
      ...(triangleCount !== undefined ? { triangle_count: triangleCount } : {}),
      ...(libraryEntry ? { library_entry: libraryEntry } : {}),
      metadata,
      generated_at: generatedAt,
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
