/**
 * agy 非交互调用指令构造、JSON/NDJSON 输出解析与 brain 产物路径确定性安全定位。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lookPath, MissingToolPrefix } from '../envutil';
import type { LayerImageRequest } from './types';

export const ImageExts = new Set(['.png', '.webp', '.jpg', '.jpeg']);
const SafeConversationIdRe = /^[a-zA-Z0-9._-]+$/;

export interface ParsedAgyOutput {
  conversationId?: string;
  /** 显式结构化字段（image_path / artifact_path 等）提取的候选路径，按结果逆序排列（最终记录优先）。 */
  structuredImagePaths: string[];
  /** 自由文本回退提取的候选路径，按结果逆序排列。 */
  textImagePaths: string[];
  /** 向后兼容的合并候选列表（structured 优先于 text）。 */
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

/** 从 agy `--output-format json`（单对象或 NDJSON）中确定性提取会话 ID 与产物路径（最终结构化结果优先于日志）。 */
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
  const structuredRaw: string[] = [];
  const textRaw: string[] = [];

  const visit = (node: unknown): void => {
    if (!node) return;
    if (typeof node === 'string') {
      // 若文本本身包含内嵌 JSON（如 {"image_path": "..."}），优先提取其中的结构化 image_path。
      const jsonObjRe = /\{\s*"(?:image_path|imagePath|artifact_path|artifactPath)"\s*:\s*"([^"]+)"\s*\}/g;
      for (const m of node.matchAll(jsonObjRe)) {
        if (m[1] && ImageExts.has(path.extname(m[1]).toLowerCase())) structuredRaw.push(m[1]);
      }
      for (const p of extractImagePathsFromText(node)) textRaw.push(p);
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
          structuredRaw.push(rec[key]!);
        }
      }
      for (const val of Object.values(rec)) visit(val);
    }
  };

  for (const obj of objects) visit(obj);
  if (structuredRaw.length === 0 && textRaw.length === 0 && trimmed) {
    textRaw.push(...extractImagePathsFromText(trimmed));
  }

  // 逆序去重：让最终 NDJSON 记录排在早期进度记录之前
  const structuredImagePaths = [...new Set(structuredRaw.reverse())];
  const textImagePaths = [...new Set(textRaw.reverse())];
  const imagePaths = [...new Set([...structuredImagePaths, ...textImagePaths])];

  return {
    conversationId,
    structuredImagePaths,
    textImagePaths,
    imagePaths,
    raw: objects.length === 1 ? objects[0] : objects.length > 1 ? objects : trimmed,
  };
}

function tryRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function isStrictlyUnder(realChild: string, realParent: string): boolean {
  const rel = path.relative(realParent, realChild);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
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

/**
 * 确定性且严格隔离地定位 agy 生成的图像文件：
 * - 仅允许读取本次会话目录（brainDir/<conversationId>/，须真实位于 brainDir 内）或临时 workDir 内、且不在 refsDir 内的真实文件；
 * - 优先使用最终结果中的结构化 image_path，其次文本回退、会话目录扫描与临时工作区扫描。
 */
export function locateAgyArtifact(
  parsed: ParsedAgyOutput,
  imageName: string,
  brainDir: string,
  workDir: string,
  refsDir: string,
): string | null {
  const realBrain = tryRealpath(brainDir);
  const realWork = tryRealpath(workDir);
  const realRefs = tryRealpath(refsDir);

  let realConvDir: string | null = null;
  if (parsed.conversationId && SafeConversationIdRe.test(parsed.conversationId) && realBrain) {
    const candidateConv = tryRealpath(path.join(realBrain, parsed.conversationId));
    if (candidateConv && isStrictlyUnder(candidateConv, realBrain) && fs.statSync(candidateConv).isDirectory()) {
      realConvDir = candidateConv;
    }
  }

  const allowedRoots = [realConvDir, realWork].filter((d): d is string => Boolean(d));
  const validateCandidate = (candidate: string): string | null => {
    const realFile = tryRealpath(path.resolve(candidate));
    if (!realFile) return null;
    if (realRefs && isStrictlyUnder(realFile, realRefs)) return null;
    if (!allowedRoots.some((root) => isStrictlyUnder(realFile, root))) return null;
    try {
      const stat = fs.statSync(realFile);
      if (!stat.isFile() || stat.size <= 0) return null;
    } catch {
      return null;
    }
    return realFile;
  };

  for (const candidate of parsed.structuredImagePaths) {
    const valid = validateCandidate(candidate);
    if (valid) return valid;
  }

  const pickBest = (files: string[]): string | null => {
    const valid = files.map(validateCandidate).filter((f): f is string => Boolean(f));
    if (valid.length === 0) return null;
    const prefix = imageName.toLowerCase();
    const matched = valid.filter((f) => path.basename(f).toLowerCase().startsWith(prefix));
    const pool = matched.length > 0 ? matched : valid;
    pool.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs || a.localeCompare(b));
    return pool[0]!;
  };

  if (realConvDir) {
    const hit = pickBest(listImagesInDir(realConvDir));
    if (hit) return hit;
  }

  for (const candidate of parsed.textImagePaths) {
    const valid = validateCandidate(candidate);
    if (valid) return valid;
  }

  return realWork ? pickBest(listImagesInDir(realWork)) : null;
}
