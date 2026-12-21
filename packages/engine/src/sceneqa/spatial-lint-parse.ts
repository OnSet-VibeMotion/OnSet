/**
 * 免浏览器 3D 空间静态预检（spatial-lint）的类型定义、脚本提取、依赖展开与词法剥离工具。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '../determinism';
import { type ExtractedScript, SpatialLintIgnoreMarker } from './spatial-lint-types';

export * from './spatial-lint-types';

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'else',
  'do',
  'yield',
  'await',
]);
const REGEX_PRECEDING_PUNCT = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '&',
  '|',
  '?',
  '+',
  '-',
  '*',
  '%',
  '^',
  '~',
  '<',
  '>',
]);

const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

/** 剥离 JS 注释与正则字面量并保留换行以维持精确行号；可选同时清空字符串内容。 */
export function stripJs(source: string, stripStrings: boolean): string {
  const out: string[] = [];
  let i = 0;
  const n = source.length;
  let lastSigChar = '';
  let lastWord = '';
  let inWord = false;
  const parenKinds: Array<'control' | 'expr'> = [];
  let lastClosedParen: 'control' | 'expr' | null = null;

  while (i < n) {
    const ch = source[i]!;
    const next = i + 1 < n ? source[i + 1] : '';
    if (ch === '/' && next === '/') {
      inWord = false;
      out.push('  ');
      i += 2;
      while (i < n && source[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      inWord = false;
      out.push('  ');
      i += 2;
      while (i < n) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out.push('  ');
          i += 2;
          break;
        }
        out.push(source[i] === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out.push(stripStrings ? ' ' : quote);
      i++;
      while (i < n) {
        const c = source[i]!;
        if (c === '\\' && i + 1 < n) {
          out.push(stripStrings ? '  ' : c + source[i + 1]!);
          i += 2;
          continue;
        }
        if (c === quote) {
          out.push(stripStrings ? ' ' : quote);
          i++;
          break;
        }
        out.push(c === '\n' ? '\n' : stripStrings ? ' ' : c);
        i++;
      }
      lastSigChar = quote;
      lastWord = '';
      inWord = false;
      lastClosedParen = null;
      continue;
    }
    const canStartRegex =
      lastSigChar === '' ||
      REGEX_PRECEDING_PUNCT.has(lastSigChar) ||
      REGEX_PRECEDING_KEYWORDS.has(lastWord) ||
      (lastSigChar === ')' && lastClosedParen === 'control');
    if (ch === '/' && canStartRegex) {
      // 消费正则字面量（尊重转义与 [...] 字符类），防止 /"/ 把后续代码误吞成字符串。
      out.push(stripStrings ? ' ' : '/');
      i++;
      let inClass = false;
      while (i < n && source[i] !== '\n') {
        const c = source[i]!;
        if (c === '\\' && i + 1 < n && source[i + 1] !== '\n') {
          out.push(stripStrings ? '  ' : c + source[i + 1]!);
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          out.push(stripStrings ? ' ' : '/');
          i++;
          while (i < n && /[a-z]/i.test(source[i]!)) {
            out.push(stripStrings ? ' ' : source[i]!);
            i++;
          }
          break;
        }
        out.push(stripStrings ? ' ' : c);
        i++;
      }
      lastSigChar = '/';
      lastWord = '';
      inWord = false;
      lastClosedParen = null;
      continue;
    }

    out.push(ch);
    if (ch === '(') {
      parenKinds.push(CONTROL_PAREN_KEYWORDS.has(lastWord) ? 'control' : 'expr');
      lastSigChar = ch;
      lastWord = '';
      inWord = false;
      lastClosedParen = null;
    } else if (ch === ')') {
      lastClosedParen = parenKinds.pop() ?? 'expr';
      lastSigChar = ch;
      lastWord = '';
      inWord = false;
    } else if (/[A-Za-z0-9_$]/.test(ch)) {
      lastWord = inWord ? lastWord + ch : ch;
      inWord = true;
      lastSigChar = ch;
      lastClosedParen = null;
    } else if (/\s/.test(ch)) {
      // 空白作为单词边界，保留最近完整关键字（如 else if 中的 if），避免将相邻关键字拼成 elseif。
      inWord = false;
    } else {
      lastSigChar = ch;
      lastWord = '';
      inWord = false;
      lastClosedParen = null;
    }
    i++;
  }
  return out.join('');
}

/** 仅在真实 HTML 上下文中屏蔽 `<!-- ... -->` 注释（跳过 `<script>` 内部字符串，保留换行以维持精确行号）。 */
export function maskHtmlComments(raw: string): string {
  const out: string[] = [];
  const lower = raw.toLowerCase();
  let i = 0;
  const n = raw.length;
  while (i < n) {
    if (raw.startsWith('<!--', i)) {
      const close = raw.indexOf('-->', i + 4);
      const end = close >= 0 ? close + 3 : n;
      for (let k = i; k < end; k++) out.push(raw[k] === '\n' ? '\n' : ' ');
      i = end;
      continue;
    }
    if (lower.startsWith('<script', i) && (i + 7 >= n || /[\s>/]/.test(raw[i + 7]!))) {
      const closeTag = lower.indexOf('</script', i + 7);
      const end = closeTag >= 0 ? raw.indexOf('>', closeTag + 8) + 1 : n;
      const sliceEnd = end > 0 ? end : n;
      out.push(raw.slice(i, sliceEnd));
      i = sliceEnd;
      continue;
    }
    out.push(raw[i]!);
    i++;
  }
  return out.join('');
}

export function lineAt(source: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, source.length);
  for (let i = 0; i < end; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

export function extractScripts(file: string, raw: string): ExtractedScript {
  const ext = path.extname(file).toLowerCase();
  const rawLines = raw.split('\n');
  if (ext !== '.html' && ext !== '.htm') {
    return { file, rawLines, codeWithStrings: stripJs(raw, false), codeOnly: stripJs(raw, true) };
  }
  const unCommented = maskHtmlComments(raw);
  const mask: string[] = unCommented.split('').map((c) => (c === '\n' ? '\n' : ' '));
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const m of unCommented.matchAll(scriptRe)) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = /\btype\s*=\s*['"]([^'"]+)['"]/i.exec(attrs);
    const kind = typeMatch ? typeMatch[1]!.trim().toLowerCase() : '';
    if (kind && kind !== 'module' && kind !== 'text/javascript' && kind !== 'application/javascript') continue;
    const openEnd = m.index! + m[0].indexOf('>') + 1;
    for (let i = 0; i < body.length; i++) mask[openEnd + i] = body[i]!;
  }
  const combined = mask.join('');
  return { file, rawLines, codeWithStrings: stripJs(combined, false), codeOnly: stripJs(combined, true) };
}

function isVendoredScript(relPath: string, content: string): boolean {
  const norm = relPath.replace(/\\/g, '/').toLowerCase();
  if (/(?:^|\/)(?:vendor|vendors|lib|libs|third_party|node_modules)\//.test(norm)) return true;
  if (/\.(?:min|bundle|umd)\.(?:m?js|cjs)$/.test(norm)) return true;
  const head = content.slice(0, 400);
  if (/^\/\*[\s\S]*?(?:MIT License|Apache License|Copyright \(c\)|@license)/i.test(head)) return true;
  return false;
}

function isPathInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function findAllowedSharedPools(realSceneDir: string): string[] {
  const pools: string[] = [];
  let dir = realSceneDir;
  for (let i = 0; i < 8; i++) {
    if (
      fs.existsSync(path.join(dir, 'onset.conf')) ||
      fs.existsSync(path.join(dir, 'onset.flow.json')) ||
      fs.existsSync(path.join(dir, 'frame.md'))
    ) {
      try {
        const realProject = fs.realpathSync(dir);
        for (const segments of [
          ['.onset', 'resources'],
          ['production', 'shared'],
        ] as const) {
          const parentDir = path.join(realProject, segments[0]);
          const poolDir = path.join(parentDir, segments[1]);
          if (!fs.existsSync(poolDir)) continue;
          if (fs.lstatSync(parentDir).isSymbolicLink() || fs.lstatSync(poolDir).isSymbolicLink()) continue;
          const realPool = fs.realpathSync(poolDir);
          if (realPool !== realProject && isPathInside(realProject, realPool)) pools.push(realPool);
        }
      } catch {
        // 忽略不可访问的项目根目录探测
      }
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return pools;
}

function resolveLocalScriptRef(
  rootDir: string,
  realRoot: string,
  allowedPools: readonly string[],
  fromFile: string,
  ref: string,
): { abs: string; realPath: string } | null {
  const clean = ref.trim().split(/[?#]/)[0] ?? '';
  if (!clean || /^(?:https?:|data:|blob:|mailto:|\/\/)/i.test(clean)) return null;
  const abs = path.resolve(path.dirname(fromFile), clean);
  if (!isPathInside(rootDir, abs)) return null;
  const ext = path.extname(abs).toLowerCase();
  if (!['.js', '.mjs', '.cjs', '.ts'].includes(ext)) return null;
  let realPath: string;
  try {
    realPath = fs.realpathSync(abs);
    if (!fs.statSync(realPath).isFile()) return null;
  } catch {
    return null;
  }
  // 校验解析后的真实路径仍在场景目录或项目授权共享池内，拒绝逃逸到项目外的符号链接。
  const allowed = isPathInside(realRoot, realPath) || allowedPools.some((pool) => isPathInside(pool, realPath));
  return allowed ? { abs, realPath } : null;
}

/** 从单个 HTML 文件出发展开其同目录本地 `<script src>` 与 ES `import` 场景脚本（跳过第三方库与越界符号链接）。 */
export function collectHtmlEntryFiles(htmlAbsPath: string): Array<{ file: string; content: string }> {
  const rootDir = path.dirname(htmlAbsPath);
  const realRoot = fs.realpathSync(rootDir);
  const allowedPools = findAllowedSharedPools(realRoot);
  const seen = new Set<string>();
  const queue: Array<{ abs: string; realPath: string }> = [
    { abs: htmlAbsPath, realPath: fs.realpathSync(htmlAbsPath) },
  ];
  const out: Array<{ file: string; content: string }> = [];

  while (queue.length > 0) {
    const item = queue.shift()!;
    if (seen.has(item.abs)) continue;
    seen.add(item.abs);
    const rel = path.relative(rootDir, item.abs).split(path.sep).join('/');
    const content = fs.readFileSync(item.realPath, 'utf8');
    const ext = path.extname(item.abs).toLowerCase();

    if (ext !== '.html' && ext !== '.htm' && isVendoredScript(rel, content)) continue;
    out.push({ file: rel, content });

    const enqueue = (ref: string) => {
      const next = resolveLocalScriptRef(rootDir, realRoot, allowedPools, item.abs, ref);
      if (next && !seen.has(next.abs)) queue.push(next);
    };
    if (ext === '.html' || ext === '.htm') {
      const cleaned = maskHtmlComments(content);
      for (const m of cleaned.matchAll(/<script\b([^>]*)>/gi)) {
        const src = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(m[1] ?? '');
        enqueue(src ? (src[1] ?? src[2] ?? src[3] ?? '') : '');
      }
      const inline = extractScripts(rel, content).codeWithStrings;
      for (const m of inline.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
        enqueue(m[1] ?? '');
      }
    } else {
      const stripped = stripJs(content, false);
      for (const m of stripped.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g)) {
        enqueue(m[1] ?? '');
      }
    }
  }
  return out;
}

export function isLineExempt(lines: string[], line: number): boolean {
  const text = lines[line - 1] ?? '';
  return text.includes(determinism.AllowMarker) || text.includes(SpatialLintIgnoreMarker);
}

export function snippetOf(lines: string[], line: number): string {
  const text = (lines[line - 1] ?? '').trim();
  return text.length > 120 ? text.slice(0, 120) + '…' : text;
}

export function parseNumericLiteral(expr: string): number | null {
  const clean = expr.trim();
  return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(clean) ? Number(clean) : null;
}

export function findBlockHasExit(code: string, braceStart: number): boolean {
  let depth = 0;
  let end = code.length;
  for (let i = braceStart; i < code.length; i++) {
    const c = code[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  return /\b(?:break|return|throw)\b/.test(code.slice(braceStart, end));
}
