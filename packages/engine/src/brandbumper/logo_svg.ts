/**
 * 纯 Node 离线 SVG 安全清洗器、规范化与极简语义分块器（Minimal Vectorizer）。
 *
 * - 严格安全清洗：剥离 <script>、<foreignObject>、<iframe>、<image>、SMIL 动画、事件属性（on*）、
 *   外链 href/xlink:href、@import 与非本地片段 url(...)，确保 100% 离线零网络请求、零 XSS 注入；
 * - 规范化 viewBox 与尺寸，解析顶层语义图形组/路径并按绘制序拆分为最多 8 层独立自包含 SVG 片段；
 * - 所有分块共享原 <defs>/<style> 与同一 viewBox，合集与完整静态 SVG 逐像素一致（Final Frame Contract）。
 */
import { parseCssColor, type RgbSample, selectDominantAccentColor } from './logo_color';

export const MaxSvgTextBytes = 2 * 1024 * 1024;
const MaxChoreographedParts = 8;

const ForbiddenContainerTags = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'audio',
  'video',
  'link',
  'meta',
  'base',
  'image',
  'animate',
  'set',
  'animatetransform',
  'animatemotion',
  'discard',
  'handler',
]);

const GraphicTags = new Set(['g', 'path', 'circle', 'ellipse', 'rect', 'polygon', 'polyline', 'line', 'text', 'use']);

const DefsTags = new Set(['defs', 'style', 'title', 'desc', 'metadata']);

export interface SvgSemanticPart {
  index: number;
  tag: string;
  /** 仅包含共享 defs/style 与本语义层的独立离线 SVG。 */
  svg: string;
  /** 可直接喂给浏览器 Image.src 的 base64 data URI。 */
  dataUri: string;
}

export interface SanitizedBrandSvg {
  sanitizedSvg: string;
  dataUri: string;
  viewBox: [number, number, number, number];
  width: number;
  height: number;
  aspectRatio: number;
  parts: SvgSemanticPart[];
  detectedAccent: string | null;
  isDarkLogo: boolean;
}

function sanitizeCssText(css: string): string {
  return css
    .replace(/@import\b[^;{}]*;?/gi, '')
    .replace(/@font-face\s*\{[^}]*\}/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/behavior\s*:[^;{}]+;?/gi, '')
    .replace(/-moz-binding\s*:[^;{}]+;?/gi, '')
    .replace(/(?:javascript|vbscript|data)\s*:/gi, '')
    .replace(/url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi, 'none');
}

function sanitizeStyleAttr(value: string): string {
  return sanitizeCssText(value).trim();
}

function sanitizeUrlAttr(value: string): string {
  const trimmed = value.trim();
  // 仅放行本地片段引用（如 url(#grad1) 或 #symbolId），阻断全部外部/协议 URL。
  if (/^#[A-Za-z_][A-Za-z0-9_.:-]*$/.test(trimmed)) return trimmed;
  if (/^url\(\s*['"]?#[A-Za-z_][A-Za-z0-9_.:-]*['"]?\s*\)$/i.test(trimmed)) return trimmed;
  return '';
}

function parseAttributes(attrSource: string): Array<{ name: string; value: string }> {
  const attrs: Array<{ name: string; value: string }> = [];
  const re = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (let m: RegExpExecArray | null; (m = re.exec(attrSource)) !== null; ) {
    const name = m[1]!;
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    attrs.push({ name, value });
  }
  return attrs;
}

function escapeAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function sanitizeTagAttributes(attrSource: string): string {
  const out: string[] = [];
  for (const { name, value } of parseAttributes(attrSource)) {
    const lower = name.toLowerCase();
    if (lower.startsWith('on')) continue;
    if (lower === 'src' || lower === 'action' || lower === 'formaction' || lower === 'poster') continue;
    if (lower === 'href' || lower === 'xlink:href') {
      const safe = sanitizeUrlAttr(value);
      if (safe) out.push(`${name}="${escapeAttr(safe)}"`);
      continue;
    }
    if (lower === 'style') {
      const safe = sanitizeStyleAttr(value);
      if (safe) out.push(`style="${escapeAttr(safe)}"`);
      continue;
    }
    if (/url\s*\(/i.test(value)) {
      const cleaned = value.replace(/url\(\s*(['"]?)(?!#)[^)]*\1\s*\)/gi, 'none');
      if (/(?:javascript|vbscript|data)\s*:/i.test(cleaned)) continue;
      out.push(`${name}="${escapeAttr(cleaned)}"`);
      continue;
    }
    if (/^\s*(?:javascript|vbscript)\s*:/i.test(value)) continue;
    out.push(`${name}="${escapeAttr(value)}"`);
  }
  return out.length > 0 ? ' ' + out.join(' ') : '';
}

/** 剥离危险标签（含配对内容与自闭合标签）并逐标签清洗属性。 */
function stripDangerousAndSanitizeMarkup(input: string): string {
  let s = input
    .replace(/^\uFEFF/, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\])?\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // 循环剥离嵌套/大小写混合的禁止元素，避免截断残留。
  let prev = '';
  while (prev !== s) {
    prev = s;
    for (const tag of ForbiddenContainerTags) {
      const paired = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi');
      const selfClosing = new RegExp(`<${tag}(?:\\s[^>]*)?\\/?>`, 'gi');
      s = s.replace(paired, '').replace(selfClosing, '');
    }
  }

  // 清洗 <style> 块正文。
  s = s.replace(/<style(\s[^>]*)?>([\s\S]*?)<\/style\s*>/gi, (_full, attrs: string | undefined, css: string) => {
    const cleanCss = sanitizeCssText(css).trim();
    if (!cleanCss) return '';
    return `<style${sanitizeTagAttributes(attrs ?? '')}>${cleanCss}</style>`;
  });

  // 清洗全部剩余元素的属性。
  s = s.replace(/<(\/?)([A-Za-z][A-Za-z0-9:._-]*)(\s[^>]*?)?(\s*\/?)>/g, (_full, slash, name, attrs, close) => {
    if (slash) return `</${name}>`;
    if (ForbiddenContainerTags.has(String(name).toLowerCase())) return '';
    const cleanAttrs = attrs ? sanitizeTagAttributes(String(attrs)) : '';
    const selfClose = String(close).includes('/') ? ' /' : '';
    return `<${name}${cleanAttrs}${selfClose}>`;
  });

  return s.trim();
}

function parseLength(raw: string | undefined): number {
  if (!raw) return 0;
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*(?:px)?\s*$/i.exec(raw);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function extractViewBox(svgOpenAttrs: string): [number, number, number, number] {
  const attrs = parseAttributes(svgOpenAttrs);
  const vbRaw = attrs.find((a) => a.name.toLowerCase() === 'viewbox')?.value;
  if (vbRaw) {
    const nums = vbRaw
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (nums.length === 4 && nums.every((n) => Number.isFinite(n)) && nums[2]! > 0 && nums[3]! > 0) {
      return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
    }
  }
  const w = parseLength(attrs.find((a) => a.name.toLowerCase() === 'width')?.value);
  const h = parseLength(attrs.find((a) => a.name.toLowerCase() === 'height')?.value);
  if (w > 0 && h > 0) return [0, 0, w, h];
  return [0, 0, 240, 240];
}

interface TopElement {
  tag: string;
  raw: string;
  openAttrs: string;
  inner: string;
}

/** 按平衡标签深度扫描一层直接子元素，不依赖外部 XML DOM 库。 */
function splitDirectElements(markup: string): TopElement[] {
  const out: TopElement[] = [];
  const tagRe = /<(\/?)([A-Za-z][A-Za-z0-9:._-]*)(\s[^>]*?)?(\s*\/?)>/g;
  let depth = 0;
  let startIdx = -1;
  let openEndIdx = -1;
  let rootTag = '';
  let rootAttrs = '';

  for (let m: RegExpExecArray | null; (m = tagRe.exec(markup)) !== null; ) {
    const isClose = m[1] === '/';
    const tag = m[2]!.toLowerCase();
    const attrs = m[3] ?? '';
    const isSelfClose = m[4]!.includes('/');

    if (!isClose) {
      if (depth === 0) {
        if (isSelfClose) {
          out.push({ tag, raw: m[0], openAttrs: attrs, inner: '' });
          continue;
        }
        rootTag = tag;
        rootAttrs = attrs;
        startIdx = m.index;
        openEndIdx = m.index + m[0].length;
        depth = 1;
      } else if (!isSelfClose) {
        depth++;
      }
    } else if (depth > 0) {
      depth--;
      if (depth === 0 && startIdx >= 0) {
        const endIdx = m.index + m[0].length;
        out.push({
          tag: rootTag,
          raw: markup.slice(startIdx, endIdx),
          openAttrs: rootAttrs,
          inner: markup.slice(openEndIdx, m.index),
        });
        startIdx = -1;
        openEndIdx = -1;
      }
    }
  }
  return out;
}

function collectSvgColorSamples(sanitizedSvg: string): RgbSample[] {
  const samples: RgbSample[] = [];
  const attrRe = /\b(?:fill|stroke|stop-color|color)\s*=\s*["']([^"']+)["']/gi;
  for (let m: RegExpExecArray | null; (m = attrRe.exec(sanitizedSvg)) !== null; ) {
    const rgb = parseCssColor(m[1]!);
    if (rgb) samples.push({ r: rgb[0], g: rgb[1], b: rgb[2], weight: 2 });
  }
  const cssRe = /(?:fill|stroke|stop-color|color)\s*:\s*([^;}"']+)/gi;
  for (let m: RegExpExecArray | null; (m = cssRe.exec(sanitizedSvg)) !== null; ) {
    const rgb = parseCssColor(m[1]!);
    if (rgb) samples.push({ r: rgb[0], g: rgb[1], b: rgb[2], weight: 1 });
  }
  return samples;
}

function buildSvgShell(viewBox: [number, number, number, number], extraAttrs: string, body: string): string {
  const [x, y, w, h] = viewBox;
  const preserved = parseAttributes(extraAttrs)
    .filter((a) => !['xmlns', 'viewbox', 'width', 'height', 'preserveaspectratio'].includes(a.name.toLowerCase()))
    .map((a) => `${a.name}="${escapeAttr(a.value)}"`)
    .join(' ');
  const tail = preserved ? ' ' + preserved : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid meet"${tail}>${body}</svg>`;
}

/** 清洗 SVG、规范化 viewBox、按绘制序提取语义分块并确定性推导主强调色。 */
export function sanitizeBrandSvg(rawSvg: string): SanitizedBrandSvg {
  if (Buffer.byteLength(rawSvg, 'utf8') > MaxSvgTextBytes) {
    throw new Error('自定义 SVG Logo 超过 2 MiB 大小限制');
  }
  const cleaned = stripDangerousAndSanitizeMarkup(rawSvg);
  const svgMatch = /<svg(\s[^>]*)?>([\s\S]*)<\/svg\s*>/i.exec(cleaned);
  if (!svgMatch) {
    throw new Error('无效的 SVG 文件：缺少合法的 <svg>...</svg> 根节点');
  }

  const openAttrs = svgMatch[1] ?? '';
  const inner = svgMatch[2] ?? '';
  const viewBox = extractViewBox(openAttrs);
  const width = viewBox[2];
  const height = viewBox[3];
  const aspectRatio = width / Math.max(1e-6, height);

  const topElements = splitDirectElements(inner);
  const sharedHeader = topElements
    .filter((el) => DefsTags.has(el.tag))
    .map((el) => el.raw)
    .join('');

  let graphicElements = topElements.filter((el) => GraphicTags.has(el.tag));
  let wrapperOpen = '';
  let wrapperClose = '';

  // Figma / Illustrator 导出常见单层 <g> 包裹全部路径：解包一层并保留其 transform / 样式属性。
  if (graphicElements.length === 1 && graphicElements[0]!.tag === 'g') {
    const nested = splitDirectElements(graphicElements[0]!.inner);
    const nestedGraphics = nested.filter((el) => GraphicTags.has(el.tag));
    const nestedDefs = nested
      .filter((el) => DefsTags.has(el.tag))
      .map((el) => el.raw)
      .join('');
    if (nestedGraphics.length > 1) {
      wrapperOpen = `<g${graphicElements[0]!.openAttrs}>${nestedDefs}`;
      wrapperClose = '</g>';
      graphicElements = nestedGraphics;
    }
  }

  // 合并超出上限的元素为顺序分桶，严格保持绘制序（z-order）。
  const buckets: Array<{ tag: string; markup: string }> = [];
  if (graphicElements.length <= MaxChoreographedParts) {
    for (const el of graphicElements) {
      buckets.push({ tag: el.tag, markup: `${wrapperOpen}${el.raw}${wrapperClose}` });
    }
  } else {
    const perBucket = Math.ceil(graphicElements.length / MaxChoreographedParts);
    for (let i = 0; i < graphicElements.length; i += perBucket) {
      const slice = graphicElements.slice(i, i + perBucket);
      buckets.push({
        tag: slice.length === 1 ? slice[0]!.tag : 'g',
        markup: `${wrapperOpen}${slice.map((el) => el.raw).join('')}${wrapperClose}`,
      });
    }
  }

  const sanitizedSvg = buildSvgShell(viewBox, openAttrs, inner);
  const dataUri = 'data:image/svg+xml;base64,' + Buffer.from(sanitizedSvg, 'utf8').toString('base64');

  const parts: SvgSemanticPart[] =
    buckets.length > 0
      ? buckets.map((bucket, index) => {
          const partSvg = buildSvgShell(viewBox, openAttrs, sharedHeader + bucket.markup);
          return {
            index,
            tag: bucket.tag,
            svg: partSvg,
            dataUri: 'data:image/svg+xml;base64,' + Buffer.from(partSvg, 'utf8').toString('base64'),
          };
        })
      : [{ index: 0, tag: 'svg', svg: sanitizedSvg, dataUri }];

  const colorInfo = selectDominantAccentColor(collectSvgColorSamples(sanitizedSvg));
  return {
    sanitizedSvg,
    dataUri,
    viewBox,
    width,
    height,
    aspectRatio,
    parts,
    detectedAccent: colorInfo.accent,
    isDarkLogo: colorInfo.isDark,
  };
}
