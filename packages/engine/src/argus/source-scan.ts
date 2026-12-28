/**
 * Local-reference-expanding scanner for standalone JS and .htm entries in Argus.
 * Reuses determinism's lexer, rules, and matchers directly without duplicating rule definitions.
 */
import fs from 'node:fs';
import path from 'node:path';
import { goTrimSpace } from '../determinism/gostd';
import {
  attrSrc,
  attrType,
  cssURL,
  fetchesHref,
  firstNonEmpty,
  fontDisplay,
  fontFaceBlock,
  htmlTag,
  indicesOf,
  jsImport,
  jsonURL,
  nonScriptTypes,
  resolveLocalRef,
  resourceAttr,
  scriptBlock,
  submatch,
  vendored,
} from '../determinism/match';
import { AllowMarker, isIgnoredRef, isRemote, remoteProblem, scriptRules } from '../determinism/rules';
import { blank, lexJS, stripCSSComments, stripHTMLComments } from '../determinism/strip';
import type { ArgusIssue } from './types';

export interface SourceScanResult {
  blocking: ArgusIssue[];
  files: string[];
  skipped: string[];
}

interface SourceFile {
  rel: string;
  issueFile: string;
  raw: string;
  lines: string[];
}

function isFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function toPosix(root: string, target: string): string {
  const rel = path.relative(root, target).split(path.sep).join('/');
  return rel === '' ? '.' : rel;
}

function lineOf(raw: string, offset: number): number {
  const end = Math.min(offset, raw.length);
  let line = 1;
  for (let i = 0; i < end; i++) {
    if (raw.charCodeAt(i) === 10) line++;
  }
  return line;
}

function isEscapedLocalRef(resolved: string): boolean {
  return resolved === '' || resolved === '.' || resolved === '..' || resolved.startsWith('../');
}

/**
 * Scan one or more entry files relative to `baseDir`, expanding local imports/refs
 * without scanning unrelated files in `baseDir`.
 */
export function scanSourceEntries(
  root: string,
  baseDir: string,
  entryRels: readonly string[],
  alreadyScanned?: ReadonlySet<string>,
): SourceScanResult {
  const seen = new Set<string>();
  const reported = new Set<string>();
  const queue: string[] = [];
  const blocking: ArgusIssue[] = [];
  const files: string[] = [];
  const skipped: string[] = [];

  for (const rel of entryRels) {
    const normalized = rel.split(path.sep).join('/');
    if (!normalized) continue;
    queue.push(normalized);
  }

  const addIssue = (src: SourceFile, offset: number, code: string, message: string): void => {
    const line = lineOf(src.raw, offset);
    const lineText = line - 1 < src.lines.length ? src.lines[line - 1]! : '';
    if (lineText.includes(AllowMarker)) return;
    let snippet = goTrimSpace(lineText);
    const runes = [...snippet];
    if (runes.length > 120) snippet = `${runes.slice(0, 120).join('')}…`;
    const key = `${src.issueFile}:${line}:${code}:${message}`;
    if (reported.has(key)) return;
    reported.add(key);
    blocking.push({
      check: 'determinism',
      severity: 'blocking',
      code,
      message: `${message}: ${snippet}`,
      file: src.issueFile,
      line,
    });
  };

  const handleRef = (src: SourceFile, offset: number, rawRef: string): void => {
    const ref = goTrimSpace(rawRef);
    if (isIgnoredRef(ref)) return;
    if (isRemote(ref)) {
      const [rule, message] = remoteProblem(ref);
      if (rule !== '') addIssue(src, offset, rule, `${message}（${ref}）`);
      return;
    }
    const resolved = resolveLocalRef(src.rel, ref);
    if (isEscapedLocalRef(resolved)) return;
    const ext = path.posix.extname(resolved).toLowerCase();
    if (ext !== '.html' && ext !== '.htm' && ext !== '.js' && ext !== '.mjs' && ext !== '.cjs' && ext !== '.css') {
      return;
    }
    const full = path.join(baseDir, resolved);
    if (isFile(full) && !seen.has(resolved) && !alreadyScanned?.has(path.resolve(full))) {
      queue.push(resolved);
    }
  };

  const scanScript = (src: SourceFile, script: string, baseOffset: number): void => {
    const { withStrings, codeOnly } = lexJS(script);
    for (const rule of scriptRules) {
      const text = rule.needsStrings ? withStrings : codeOnly;
      for (const m of text.matchAll(rule.pattern)) {
        addIssue(src, baseOffset + m.index!, rule.id, rule.message);
      }
    }
    for (const m of withStrings.matchAll(jsImport)) {
      const [gs, ge] = indicesOf(m)[1]!;
      handleRef(src, baseOffset + gs, withStrings.slice(gs, ge));
    }
  };

  const scanFontFaces = (src: SourceFile, css: string, baseOffset: number): void => {
    for (const blockMatch of css.matchAll(fontFaceBlock)) {
      const [blockStart, blockEnd] = indicesOf(blockMatch)[1]!;
      const body = css.slice(blockStart, blockEnd);
      const displayMatch = fontDisplay.exec(body);
      if (displayMatch) {
        const [vs, ve] = indicesOf(displayMatch)[1]!;
        const value = body.slice(vs, ve).toLowerCase();
        if (value !== 'block' && value !== 'auto') {
          addIssue(
            src,
            baseOffset + blockStart + displayMatch.index,
            'font-display',
            `@font-face 使用了 font-display: ${value}；并行抽帧时部分帧会抓到回退字体，请改为 block`,
          );
        }
      }
      for (const u of body.matchAll(cssURL)) {
        const [value, start] = submatch(body, indicesOf(u));
        const ref = goTrimSpace(value);
        if (isIgnoredRef(ref) || isRemote(ref)) continue;
        const resolved = resolveLocalRef(src.rel, ref);
        if (resolved === '') continue;
        const missing = isEscapedLocalRef(resolved) ? resolved : isFile(path.join(baseDir, resolved)) ? '' : resolved;
        if (missing !== '') {
          addIssue(
            src,
            baseOffset + blockStart + start,
            'font-missing',
            `@font-face 的字体文件不在镜头目录里（${missing}）；渲染时静默 404，字体回退且不报错`,
          );
        }
      }
    }
  };

  const scanCss = (src: SourceFile, css: string, baseOffset: number): void => {
    for (const m of css.matchAll(cssURL)) {
      const [value, start] = submatch(css, indicesOf(m));
      handleRef(src, baseOffset + start, value);
    }
    scanFontFaces(src, css, baseOffset);
  };

  const scanHtml = (src: SourceFile): void => {
    const text = stripHTMLComments(src.raw);
    const markup = text.split('');
    for (const match of text.matchAll(scriptBlock)) {
      const loc = indicesOf(match);
      const [attrStart, attrEnd] = loc[1]!;
      const [bodyStart, bodyEnd] = loc[2]!;
      const attrs = text.slice(attrStart, attrEnd);
      blank(markup, bodyStart, bodyEnd);
      const srcMatch = attrSrc.exec(attrs);
      if (srcMatch) {
        handleRef(src, attrStart, firstNonEmpty(...srcMatch.slice(1)));
        continue;
      }
      const typeMatch = attrType.exec(attrs);
      const kind = typeMatch ? typeMatch[1]!.toLowerCase() : '';
      const body = text.slice(bodyStart, bodyEnd);
      if (kind === 'importmap') {
        for (const m of body.matchAll(jsonURL)) {
          const [gs, ge] = indicesOf(m)[1]!;
          handleRef(src, bodyStart + gs, body.slice(gs, ge));
        }
      } else if (!nonScriptTypes.has(kind)) {
        scanScript(src, body, bodyStart);
      }
    }
    const rest = markup.join('');
    for (const tagMatch of rest.matchAll(htmlTag)) {
      const tag = indicesOf(tagMatch);
      const name = rest.slice(tag[1]![0], tag[1]![1]).toLowerCase();
      const [attrsStart, attrsEnd] = tag[2]!;
      const attrs = rest.slice(attrsStart, attrsEnd);
      for (const m of attrs.matchAll(resourceAttr)) {
        const idx = indicesOf(m);
        const attr = attrs.slice(idx[1]![0], idx[1]![1]).toLowerCase();
        if (attr.endsWith('href') && !fetchesHref(name, attrs)) continue;
        const [value, start] = submatch(attrs, [idx[1], ...idx.slice(2)]);
        handleRef(src, attrsStart + start, value);
      }
    }
    scanCss(src, stripCSSComments(rest), 0);
  };

  while (queue.length > 0) {
    const rel = queue.shift()!;
    if (seen.has(rel)) continue;
    const full = path.join(baseDir, rel);
    const abs = path.resolve(full);
    if (alreadyScanned?.has(abs) || !isFile(full)) continue;
    seen.add(rel);
    const raw = fs.readFileSync(full, 'utf8');
    const src: SourceFile = { rel, issueFile: toPosix(root, full), raw, lines: raw.split('\n') };
    files.push(rel);
    const ext = path.posix.extname(rel).toLowerCase();
    if (ext === '.html' || ext === '.htm') {
      scanHtml(src);
    } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
      if (vendored(rel, raw)) {
        skipped.push(rel);
      } else {
        scanScript(src, raw, 0);
      }
    } else if (ext === '.css') {
      scanCss(src, stripCSSComments(raw), 0);
    }
  }

  return { blocking, files, skipped };
}
