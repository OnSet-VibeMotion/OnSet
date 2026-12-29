// Pure HTML/JS/CSS parsing and bounded local asset helpers for HyperFrames static preflight.
import fs from 'node:fs';
import path from 'node:path';
import { isInside } from './shared-mount';

export const MAX_EXTERNAL_FILES = 16;
export const MAX_EXTERNAL_BYTES = 512 * 1024;
const REMOTE_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
export const OPENING_TAG_RE = /<([a-zA-Z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR_RE = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
export const SCRIPT_TAG_RE = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script>/gi;
export const STYLE_TAG_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
export const LINK_TAG_RE = /<link\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;

export function parseAttrs(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const match of raw.matchAll(ATTR_RE)) {
    const key = match[1]!.toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.set(key, val);
  }
  return attrs;
}

export function stripJsComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < source.length) {
        const cur = source[i]!;
        out += cur;
        if (cur === '\\' && i + 1 < source.length) {
          out += source[i + 1]!;
          i += 2;
          continue;
        }
        i++;
        if (cur === quote) break;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function resolveLocalAsset(rawRef: string, allowedRoots: readonly string[], sceneDir: string): string | null {
  const clean = rawRef.split(/[?#]/)[0]!.trim();
  if (clean === '' || REMOTE_URL_RE.test(clean) || clean.includes('\0') || clean.includes('\\')) return null;
  const candidate = path.resolve(sceneDir, clean);
  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (!allowedRoots.some((root) => isInside(root, real))) return null;
  try {
    return fs.statSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

export function parsePositiveNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function readBoundedExternal(
  refs: readonly string[],
  allowedRoots: readonly string[],
  sceneDir: string,
  budget: { files: number; bytes: number },
): string[] {
  const contents: string[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (budget.files >= MAX_EXTERNAL_FILES || budget.bytes >= MAX_EXTERNAL_BYTES) break;
    const file = resolveLocalAsset(ref, allowedRoots, sceneDir);
    if (!file || seen.has(file)) continue;
    seen.add(file);
    try {
      const size = fs.statSync(file).size;
      if (budget.bytes + size > MAX_EXTERNAL_BYTES) continue;
      contents.push(fs.readFileSync(file, 'utf8'));
      budget.files++;
      budget.bytes += size;
    } catch {
      // Unreadable optional asset; skip during fast static preflight.
    }
  }
  return contents;
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rootSelectorMatches(selector: string, rootId: string, compId: string): boolean {
  const parts = selector
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    if (rootId !== '' && new RegExp(`#${escapeRe(rootId)}(?:$|[^\\w-])`).test(part)) return true;
    if (part === '[data-composition-id]' || part === '[data-hf-inner-root]') return true;
    if (compId !== '' && part.includes(`[data-composition-id="${compId}"]`)) return true;
    if (compId !== '' && part.includes(`[data-composition-id='${compId}']`)) return true;
  }
  return false;
}

export function inspectPositions(
  cssText: string,
  rootInlineStyle: string,
  rootId: string,
  compId: string,
): { rootPosition: string; hasAbsoluteOrFixedLayer: boolean } {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  let rootPosition = '';
  let hasAbsoluteOrFixedLayer = /\bposition\s*:\s*(?:absolute|fixed)\b/i.test(stripped);

  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1]!.trim();
    const body = match[2]!;
    const posMatch = /(?:^|;)\s*position\s*:\s*([a-z-]+)/i.exec(body);
    if (!posMatch) continue;
    const posVal = posMatch[1]!.toLowerCase();
    if (posVal === 'absolute' || posVal === 'fixed') hasAbsoluteOrFixedLayer = true;
    if (rootSelectorMatches(selector, rootId, compId)) rootPosition = posVal;
  }

  const inlinePos = /(?:^|;)\s*position\s*:\s*([a-z-]+)/i.exec(rootInlineStyle);
  if (inlinePos) rootPosition = inlinePos[1]!.toLowerCase();
  if (inlinePos && (inlinePos[1]!.toLowerCase() === 'absolute' || inlinePos[1]!.toLowerCase() === 'fixed')) {
    hasAbsoluteOrFixedLayer = true;
  }
  return { rootPosition, hasAbsoluteOrFixedLayer };
}
