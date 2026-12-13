/**
 * agy 非交互调用指令构造、JSON/NDJSON 输出解析与 brain 产物路径确定性定位。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lookPath, MissingToolPrefix } from '../envutil';
import type { LayerImageRequest } from './types';

export const ImageExts = new Set(['.png', '.webp', '.jpg', '.jpeg']);

export interface ParsedAgyOutput {
  conversationId?: string;
  imagePaths: string[];
  raw: unknown;
}

/** 解析 AGY_BIN 或 PATH 中的 agy 可执行文件。 */
export function resolveAgyBinary(env: Record<string, string>): string {
  const override = (env.AGY_BIN ?? '').trim();
  if (override) {
    if (path.isAbsolute(override) || override.includes(path.sep) || override.includes('/')) {
      const resolved = path.resolve(override);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
      throw new Error(`${MissingToolPrefix} AGY_BIN 指向的文件不存在：${override}`);
    }
    return lookPath(override, env.PATH ?? '');
  }
  return lookPath('agy', env.PATH ?? '');
}

/** 解析 agy brain 产物根目录（支持 AGY_BRAIN_DIR 覆盖）。 */
export function resolveAgyBrainDir(env: Record<string, string>): string {
  const override = (env.AGY_BRAIN_DIR ?? '').trim();
  if (override) return path.resolve(override);
  const home = (env.HOME || env.USERPROFILE || os.homedir()).trim();
  return path.join(home, '.gemini', 'antigravity-cli', 'brain');
}

/** 构造发给 agy 非交互会话的精确图像生成指令（含逐字 Prompt / ImageName / AspectRatio / 绝对 ImagePaths）。 */
export function buildAgyInstruction(
  req: LayerImageRequest,
  imageName: string,
  stagedRefs: readonly string[],
  retryAlphaReminder: boolean,
): string {
  const promptBody = retryAlphaReminder
    ? `${req.prompt}\nCRITICAL RETRY REQUIREMENT: The previous output had a solid opaque background. You MUST output a genuine transparent RGBA PNG with empty alpha (alpha = 0) outside the subject.`
    : req.prompt;

  return [
    'Generate ONE image using your image generation tool (generate_image) with these exact verbatim parameters. Do not edit, summarize, or omit any parameter.',
    `ImageName: ${imageName}`,
    `AspectRatio: ${req.aspectRatio}`,
    `ImagePaths: ${JSON.stringify(stagedRefs)}`,
    'Prompt:',
    promptBody,
    '',
    'After the image is saved, reply with a single JSON object containing {"image_path": "<absolute saved image path>"}.',
  ].join('\n');
}

function extractImagePathsFromText(text: string): string[] {
  const hits: string[] = [];
  const re = /(?:[A-Za-z]:\\|\/)[^\s"'`<>|]+\.(?:png|webp|jpe?g)/gi;
  for (const m of text.matchAll(re)) {
    if (m[0]) hits.push(m[0]);
  }
  return hits;
}

/** 从 agy `--output-format json`（单对象或 NDJSON）中确定性提取会话 ID 与产物路径。 */
export function parseAgyJsonOutput(stdout: string): ParsedAgyOutput {
  const trimmed = stdout.trim();
  const objects: Record<string, unknown>[] = [];
  if (trimmed) {
    try {
      const whole = JSON.parse(trimmed);
      if (whole && typeof whole === 'object' && !Array.isArray(whole)) {
        objects.push(whole as Record<string, unknown>);
      }
    } catch {
      for (const line of trimmed.split(/\r?\n/)) {
        const s = line.trim();
        if (!s.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(s);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            objects.push(parsed as Record<string, unknown>);
          }
        } catch {
          // 忽略非 JSON 日志行
        }
      }
    }
  }

  let conversationId: string | undefined;
  const imagePaths: string[] = [];
  const visit = (node: unknown): void => {
    if (!node) return;
    if (typeof node === 'string') {
      for (const p of extractImagePathsFromText(node)) imagePaths.push(p);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      for (const key of ['conversation_id', 'conversationId', 'session_id', 'sessionId']) {
        if (typeof rec[key] === 'string' && rec[key]!.trim() !== '') {
          conversationId = rec[key]!.trim();
        }
      }
      for (const key of ['image_path', 'imagePath', 'artifact_path', 'artifactPath', 'file_path', 'path']) {
        if (typeof rec[key] === 'string' && ImageExts.has(path.extname(rec[key]!).toLowerCase())) {
          imagePaths.push(rec[key]!);
        }
      }
      for (const val of Object.values(rec)) visit(val);
    }
  };
  for (const obj of objects) visit(obj);
  if (imagePaths.length === 0 && trimmed) {
    imagePaths.push(...extractImagePathsFromText(trimmed));
  }
  return {
    conversationId,
    imagePaths: [...new Set(imagePaths)],
    raw: objects.length === 1 ? objects[0] : objects.length > 1 ? objects : trimmed,
  };
}

function listImagesInDir(dir: string): string[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const out: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isFile() && ImageExts.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

function isUnderDir(file: string, dir: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/** 确定性定位 agy 生成的图像文件（优先 JSON 返回路径 -> brain/<conversation_id>/ -> 临时工作区）。 */
export function locateAgyArtifact(
  parsed: ParsedAgyOutput,
  imageName: string,
  brainDir: string,
  workDir: string,
  refsDir: string,
): string | null {
  const notRef = (p: string): boolean => !isUnderDir(p, refsDir);
  for (const candidate of parsed.imagePaths) {
    const abs = path.resolve(candidate);
    if (notRef(abs) && fs.existsSync(abs) && fs.statSync(abs).isFile() && fs.statSync(abs).size > 0) {
      return abs;
    }
  }

  const pickBest = (files: string[]): string | null => {
    const valid = files.filter((f) => notRef(f) && fs.statSync(f).size > 0);
    if (valid.length === 0) return null;
    const prefix = imageName.toLowerCase();
    const matched = valid.filter((f) => path.basename(f).toLowerCase().startsWith(prefix));
    const pool = matched.length > 0 ? matched : valid;
    pool.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs || a.localeCompare(b));
    return pool[0]!;
  };

  if (parsed.conversationId) {
    const convDir = path.join(brainDir, parsed.conversationId);
    const hit = pickBest(listImagesInDir(convDir));
    if (hit) return hit;
  }

  return pickBest(listImagesInDir(workDir));
}
