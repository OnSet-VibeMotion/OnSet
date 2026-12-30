// Pure CSS selector matching and effective `position` extraction for HyperFrames static preflight.

export interface RootElementInfo {
  tag: string;
  id: string;
  compId: string;
  classes: ReadonlySet<string>;
  attrs: ReadonlyMap<string, string>;
}

interface PositionDecl {
  value: string;
  important: boolean;
}

function stripCssComments(css: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const ch = css[i]!;
    if (ch === '"' || ch === "'") {
      out += ch;
      i++;
      while (i < css.length) {
        const c = css[i]!;
        out += c;
        if (c === '\\' && i + 1 < css.length) {
          out += css[i + 1]!;
          i += 2;
          continue;
        }
        i++;
        if (c === ch) break;
      }
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      i += 2;
      while (i < css.length && !(css[i] === '*' && css[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let quote = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote !== '') {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === sep && paren === 0 && bracket === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function splitCombinators(selector: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let paren = 0;
  let bracket = 0;
  let quote = '';
  const flush = () => {
    const trimmed = cur.trim();
    if (trimmed !== '') tokens.push(trimmed);
    cur = '';
  };
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]!;
    if (quote !== '') {
      cur += ch;
      if (ch === '\\' && i + 1 < selector.length) cur += selector[++i]!;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(') {
      paren++;
      cur += ch;
    } else if (ch === ')' && paren > 0) {
      paren--;
      cur += ch;
    } else if (ch === '[') {
      bracket++;
      cur += ch;
    } else if (ch === ']' && bracket > 0) {
      bracket--;
      cur += ch;
    } else if (
      paren === 0 &&
      bracket === 0 &&
      (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '>' || ch === '+' || ch === '~')
    ) {
      flush();
    } else {
      cur += ch;
    }
  }
  flush();
  return tokens;
}

function isIdentChar(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '-' || ch === '_';
}

function unquoteAttr(raw: string): string {
  const t = raw.trim();
  if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) {
    return t.slice(1, -1);
  }
  return t;
}

function matchAttrSelector(raw: string, root: RootElementInfo): boolean {
  const inner = raw.trim();
  if (inner === '') return false;
  let opIdx = -1;
  let op = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === '=') {
      opIdx = i;
      op = '=';
      break;
    }
    if ((ch === '~' || ch === '|' || ch === '^' || ch === '$' || ch === '*') && inner[i + 1] === '=') {
      opIdx = i;
      op = ch + '=';
      break;
    }
  }
  if (opIdx < 0) return root.attrs.has(inner.toLowerCase());
  const attrName = inner.slice(0, opIdx).trim().toLowerCase();
  if (!root.attrs.has(attrName)) return false;
  let rhs = inner.slice(opIdx + op.length).trim();
  let caseInsensitive = false;
  if (/\s+[iI]$/.test(rhs)) {
    caseInsensitive = true;
    rhs = rhs.slice(0, -1).trim();
  } else if (/\s+[sS]$/.test(rhs)) {
    rhs = rhs.slice(0, -1).trim();
  }
  const actualRaw = root.attrs.get(attrName) ?? '';
  const expectedRaw = unquoteAttr(rhs);
  const actual = caseInsensitive ? actualRaw.toLowerCase() : actualRaw;
  const expected = caseInsensitive ? expectedRaw.toLowerCase() : expectedRaw;
  switch (op) {
    case '=':
      return actual === expected;
    case '~=':
      return actual.split(/\s+/).includes(expected);
    case '|=':
      return actual === expected || actual.startsWith(expected + '-');
    case '^=':
      return expected !== '' && actual.startsWith(expected);
    case '$=':
      return expected !== '' && actual.endsWith(expected);
    case '*=':
      return expected !== '' && actual.includes(expected);
    default:
      return false;
  }
}

function compoundMatchesRoot(compound: string, root: RootElementInfo): boolean {
  let i = 0;
  let matchedAny = false;
  while (i < compound.length) {
    const ch = compound[i]!;
    if (ch === '*') {
      matchedAny = true;
      i++;
    } else if (ch === '#') {
      i++;
      const start = i;
      while (i < compound.length && isIdentChar(compound[i]!)) i++;
      const id = compound.slice(start, i);
      if (id === '' || root.id === '' || id !== root.id) return false;
      matchedAny = true;
    } else if (ch === '.') {
      i++;
      const start = i;
      while (i < compound.length && isIdentChar(compound[i]!)) i++;
      const cls = compound.slice(start, i);
      if (cls === '' || !root.classes.has(cls)) return false;
      matchedAny = true;
    } else if (ch === '[') {
      const end = compound.indexOf(']', i + 1);
      if (end < 0) return false;
      if (!matchAttrSelector(compound.slice(i + 1, end), root)) return false;
      i = end + 1;
      matchedAny = true;
    } else if (ch === ':') {
      // Pseudo-elements and stateful pseudo-classes cannot be assumed to apply to the root box itself.
      return false;
    } else if (isIdentChar(ch)) {
      const start = i;
      while (i < compound.length && isIdentChar(compound[i]!)) i++;
      const tag = compound.slice(start, i).toLowerCase();
      if (tag !== root.tag) return false;
      matchedAny = true;
    } else {
      return false;
    }
  }
  return matchedAny;
}

function compoundsExplicitlyTargetRoot(compound: string, root: RootElementInfo): boolean {
  if (!compoundMatchesRoot(compound, root)) return false;
  if (root.id !== '' && compound.includes(`#${root.id}`)) return true;
  return compound.includes('[data-composition-id') || compound.includes('[data-hf-inner-root');
}

export function selectorTargetsRoot(selector: string, root: RootElementInfo): boolean {
  for (const part of splitTopLevel(selector, ',')) {
    const tokens = splitCombinators(part.trim());
    if (tokens.length === 0) continue;
    const subject = tokens[tokens.length - 1]!;
    if (!compoundMatchesRoot(subject, root)) continue;
    // If an ancestor/sibling explicitly identifies the composition root, the subject is NOT the root itself.
    const ancestors = tokens.slice(0, -1);
    if (ancestors.some((tok) => compoundsExplicitlyTargetRoot(tok, root))) continue;
    return true;
  }
  return false;
}

/** Extract the winning CSS `position` declaration honoring declaration order and `!important`. */
export function extractEffectivePosition(rawBody: string): PositionDecl | null {
  const body = stripCssComments(rawBody);
  let winner: PositionDecl | null = null;
  for (const decl of splitTopLevel(body, ';')) {
    const colon = decl.indexOf(':');
    if (colon < 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    if (prop !== 'position') continue;
    let val = decl.slice(colon + 1).trim();
    const importantMatch = /!\s*important$/i.exec(val);
    const important = importantMatch !== null;
    if (important) val = val.slice(0, importantMatch.index).trim();
    const keyword = val.toLowerCase();
    if (!/^[a-z-]+$/.test(keyword)) continue;
    if (winner === null || (important && !winner.important) || important === winner.important) {
      winner = { value: keyword, important };
    }
  }
  return winner;
}

function collectCssRules(css: string, out: Array<{ selector: string; body: string }>): void {
  let i = 0;
  while (i < css.length) {
    const braceOpen = css.indexOf('{', i);
    const semi = css.indexOf(';', i);
    if (braceOpen < 0) break;
    if (semi >= 0 && semi < braceOpen) {
      i = semi + 1;
      continue;
    }
    const header = css.slice(i, braceOpen).trim();
    let depth = 1;
    let j = braceOpen + 1;
    let quote = '';
    while (j < css.length && depth > 0) {
      const ch = css[j]!;
      if (quote !== '') {
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
      j++;
    }
    const body = css.slice(braceOpen + 1, Math.max(braceOpen + 1, j - 1));
    if (header.startsWith('@')) {
      const lower = header.toLowerCase();
      const skip =
        lower.startsWith('@keyframes') ||
        lower.startsWith('@-webkit-keyframes') ||
        lower.startsWith('@font-face') ||
        lower.startsWith('@media print');
      if (!skip && (lower.startsWith('@media') || lower.startsWith('@supports') || lower.startsWith('@layer'))) {
        collectCssRules(body, out);
      }
    } else if (header !== '') {
      out.push({ selector: header, body });
    }
    i = j;
  }
}

export function inspectPositions(
  cssText: string,
  rootInlineStyle: string,
  root: RootElementInfo,
): { rootPosition: string; hasAbsoluteOrFixedLayer: boolean } {
  const rules: Array<{ selector: string; body: string }> = [];
  collectCssRules(stripCssComments(cssText), rules);

  let rootDecl: { value: string; important: boolean; inline: boolean } | null = null;
  let hasAbsoluteOrFixedLayer = false;

  const applyRoot = (decl: PositionDecl, inline: boolean) => {
    if (decl.value === 'absolute' || decl.value === 'fixed') hasAbsoluteOrFixedLayer = true;
    if (rootDecl === null) {
      rootDecl = { ...decl, inline };
      return;
    }
    if (decl.important !== rootDecl.important) {
      if (decl.important) rootDecl = { ...decl, inline };
      return;
    }
    if (inline === rootDecl.inline || inline) {
      rootDecl = { ...decl, inline };
    }
  };

  for (const rule of rules) {
    const pos = extractEffectivePosition(rule.body);
    if (!pos) continue;
    if (pos.value === 'absolute' || pos.value === 'fixed') hasAbsoluteOrFixedLayer = true;
    if (selectorTargetsRoot(rule.selector, root)) applyRoot(pos, false);
  }

  const inlinePos = extractEffectivePosition(rootInlineStyle);
  if (inlinePos) applyRoot(inlinePos, true);

  return { rootPosition: rootDecl ? (rootDecl as { value: string }).value : '', hasAbsoluteOrFixedLayer };
}
