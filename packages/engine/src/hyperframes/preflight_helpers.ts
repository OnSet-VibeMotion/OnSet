// Pure HTML/JS lexical scanning and bounded local asset/module helpers for HyperFrames static preflight.
import fs from 'node:fs';
import path from 'node:path';
import { resolveMountedAsset, type SharedMountConfig } from './shared-mount';
import { hasBlockedRealSegment, isInsideAny } from './shared-mount-guard';

export { inspectPositions, type RootElementInfo } from './preflight_css';

export const MAX_EXTERNAL_FILES = 16;
export const MAX_EXTERNAL_BYTES = 512 * 1024;
const REMOTE_URL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
export const OPENING_TAG_RE = /<([a-zA-Z][\w-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const ATTR_RE = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
export const SCRIPT_TAG_RE = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi;
export const STYLE_TAG_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
export const LINK_TAG_RE = /<link\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'new',
  'yield',
  'await',
  'of',
  'else',
  'do',
]);

export function parseAttrs(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const match of raw.matchAll(ATTR_RE)) {
    const key = match[1]!.toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.set(key, val);
  }
  return attrs;
}

function isJsIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isJsIdentPart(ch: string): boolean {
  return isJsIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function scanQuoted(source: string, start: number, quote: string): { end: number; text: string } {
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '\\' && i + 1 < source.length) {
      i += 2;
      continue;
    }
    i++;
    if (ch === quote) break;
  }
  return { end: i, text: source.slice(start, i) };
}

function scanRegexLiteral(source: string, start: number): { end: number; text: string } {
  let i = start + 1;
  let inClass = false;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '\n' || ch === '\r') break; // JS regex literals cannot span unescaped newlines.
    if (ch === '\\' && i + 1 < source.length) {
      i += 2;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      i++;
      continue;
    }
    if (ch === ']') {
      inClass = false;
      i++;
      continue;
    }
    if (ch === '/' && !inClass) {
      i++;
      while (i < source.length && /[a-z]/i.test(source[i]!)) i++;
      break;
    }
    i++;
  }
  return { end: i, text: source.slice(start, i) };
}

function scanJs(source: string, maskStrings: boolean): string {
  let out = '';
  let i = 0;
  let canStartRegex = true;
  const templateBraceDepths: number[] = [];
  let braceDepth = 0;

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (
      ch === '`' ||
      (ch === '}' &&
        templateBraceDepths.length > 0 &&
        templateBraceDepths[templateBraceDepths.length - 1] === braceDepth)
    ) {
      if (ch === '}') {
        templateBraceDepths.pop();
        out += maskStrings ? ' ' : ch;
      } else {
        out += maskStrings ? '`' : ch;
      }
      i++;
      while (i < source.length) {
        const cur = source[i]!;
        if (cur === '\\' && i + 1 < source.length) {
          out += maskStrings ? '  ' : cur + source[i + 1]!;
          i += 2;
          continue;
        }
        if (cur === '$' && source[i + 1] === '{') {
          templateBraceDepths.push(braceDepth);
          out += maskStrings ? '${' : '${';
          i += 2;
          canStartRegex = true;
          break;
        }
        if (cur === '`') {
          out += maskStrings ? '`' : cur;
          i++;
          canStartRegex = false;
          break;
        }
        out += maskStrings && cur !== '\n' ? ' ' : cur;
        i++;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const scanned = scanQuoted(source, i, ch);
      out += maskStrings
        ? ch +
          ' '.repeat(Math.max(0, scanned.text.length - 2)) +
          (scanned.text.endsWith(ch) && scanned.text.length > 1 ? ch : '')
        : scanned.text;
      i = scanned.end;
      canStartRegex = false;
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
      out += ' ';
      continue;
    }

    if (ch === '/' && canStartRegex) {
      const scanned = scanRegexLiteral(source, i);
      out += maskStrings ? ' ' : scanned.text;
      i = scanned.end;
      canStartRegex = false;
      continue;
    }

    if (isJsIdentStart(ch)) {
      const start = i;
      i++;
      while (i < source.length && isJsIdentPart(source[i]!)) i++;
      const word = source.slice(start, i);
      out += word;
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word);
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      const start = i;
      i++;
      while (i < source.length && /[0-9a-fA-FxXoObB._n]/.test(source[i]!)) i++;
      out += source.slice(start, i);
      canStartRegex = false;
      continue;
    }

    if (ch === '{') braceDepth++;
    else if (ch === '}' && braceDepth > 0) braceDepth--;

    out += ch;
    i++;
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
      canStartRegex = !(ch === ')' || ch === ']');
    }
  }
  return out;
}

/** Strip JS line/block comments while distinguishing strings, template literals, and regex literals. */
export function stripJsComments(source: string): string {
  return scanJs(source, false);
}

function allowedRootsFromConfig(cfg: SharedMountConfig): string[] {
  return [cfg.realSceneRoot, ...cfg.mounts.map((m) => m.realPath), ...(cfg.poolDir ? [cfg.poolDir] : [])];
}

function resolveLocalAsset(rawRef: string, mountConfig: SharedMountConfig, baseDir: string): string | null {
  const clean = rawRef.split(/[?#]/)[0]!.trim();
  if (clean === '' || REMOTE_URL_RE.test(clean) || clean.includes('\0') || clean.includes('\\')) return null;
  if (clean.startsWith('/')) {
    const mounted = resolveMountedAsset(mountConfig, clean);
    return mounted ? mounted.realPath : null;
  }
  const candidate = path.resolve(baseDir, clean);
  let real: string;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (hasBlockedRealSegment(real)) return null;
  if (!isInsideAny(allowedRootsFromConfig(mountConfig), real)) return null;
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
  mountConfig: SharedMountConfig,
  sceneDir: string,
  budget: { files: number; bytes: number },
): { contents: string[]; incomplete: boolean } {
  const contents: string[] = [];
  let incomplete = false;
  const seen = new Set<string>();
  for (const ref of refs) {
    if (REMOTE_URL_RE.test(ref.trim())) {
      incomplete = true;
      continue;
    }
    if (budget.files >= MAX_EXTERNAL_FILES || budget.bytes >= MAX_EXTERNAL_BYTES) {
      incomplete = true;
      break;
    }
    const file = resolveLocalAsset(ref, mountConfig, sceneDir);
    if (!file) {
      incomplete = true;
      continue;
    }
    if (seen.has(file)) continue;
    seen.add(file);
    try {
      const size = fs.statSync(file).size;
      if (budget.bytes + size > MAX_EXTERNAL_BYTES) {
        incomplete = true;
        continue;
      }
      contents.push(fs.readFileSync(file, 'utf8'));
      budget.files++;
      budget.bytes += size;
    } catch {
      incomplete = true;
    }
  }
  return { contents, incomplete };
}

const STATIC_IMPORT_RE =
  /(?:^|[;\n{}])\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\bfrom\s+|)['"]([^'"]+)['"]|\bimport\s*\(\s*(['"])([^'"]+)\2\s*\)/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\((?!\s*(['"])[^'"]+\1\s*\))/;

function extractModuleImports(rawSource: string): { refs: string[]; hasDynamic: boolean } {
  const noComments = stripJsComments(rawSource);
  const refs: string[] = [];
  for (const match of noComments.matchAll(STATIC_IMPORT_RE)) {
    const spec = match[1] ?? match[3];
    if (spec && spec.trim() !== '') refs.push(spec.trim());
  }
  const masked = scanJs(rawSource, true);
  return { refs, hasDynamic: DYNAMIC_IMPORT_RE.test(masked) };
}

/** Read HTML-referenced scripts plus bounded transitive local ES module imports. */
export function readBoundedScripts(
  scriptRefs: readonly string[],
  inlineScripts: readonly string[],
  mountConfig: SharedMountConfig,
  sceneDir: string,
  budget: { files: number; bytes: number },
): { strippedScripts: string[]; incomplete: boolean } {
  const strippedScripts: string[] = [];
  let incomplete = false;
  const seen = new Set<string>();
  const queue: Array<{ ref: string; baseDir: string }> = scriptRefs.map((ref) => ({ ref, baseDir: sceneDir }));

  for (const inline of inlineScripts) {
    strippedScripts.push(stripJsComments(inline));
    const found = extractModuleImports(inline);
    if (found.hasDynamic) incomplete = true;
    for (const ref of found.refs) queue.push({ ref, baseDir: sceneDir });
  }

  for (let idx = 0; idx < queue.length; idx++) {
    const { ref, baseDir } = queue[idx]!;
    if (REMOTE_URL_RE.test(ref.trim())) {
      incomplete = true;
      continue;
    }
    if (budget.files >= MAX_EXTERNAL_FILES || budget.bytes >= MAX_EXTERNAL_BYTES) {
      incomplete = true;
      break;
    }
    const file = resolveLocalAsset(ref, mountConfig, baseDir);
    if (!file) {
      incomplete = true;
      continue;
    }
    if (seen.has(file)) continue;
    seen.add(file);
    try {
      const size = fs.statSync(file).size;
      if (budget.bytes + size > MAX_EXTERNAL_BYTES) {
        incomplete = true;
        continue;
      }
      const source = fs.readFileSync(file, 'utf8');
      budget.files++;
      budget.bytes += size;
      strippedScripts.push(stripJsComments(source));
      const found = extractModuleImports(source);
      if (found.hasDynamic) incomplete = true;
      const nextBase = path.dirname(file);
      for (const imp of found.refs) queue.push({ ref: imp, baseDir: nextBase });
    } catch {
      incomplete = true;
    }
  }

  return { strippedScripts, incomplete };
}
