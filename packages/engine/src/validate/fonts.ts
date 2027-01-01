/**
 * HyperFrames 0.10.85 自动内联的规范字体清单（CANONICAL_FONTS）与别名映射（FONT_ALIAS_MAP）。
 *
 * 与上游两处保持同步：
 *   - packages/core/src/fonts/deterministicFonts.ts（CANONICAL_FONTS，21 族）
 *   - packages/parsers/src/fontAliases.ts（FONT_ALIAS_MAP 与 CANONICAL_FONT_DISPLAY_NAMES）
 *
 * 0.10.43 起上游新增简体中文（noto-sans-sc）、繁体中文（noto-sans-tc）与韩文（noto-sans-kr）
 * 三族及其系统字体别名，并补全了日文系统字体别名。
 *
 * 注意：上游通过 @fontsource/* 随包内联的只是拉丁子集与有限字重（CJK 族为 400 / 700）；
 * 非拉丁字符（中文、韩文、日文）和其他字重在渲染时仍由 HyperFrames 向 Google Fonts 补充抓取。
 * 因此在无外网或离线确定性渲染场景下，中韩日文字体仍应由项目通过 @font-face 指向本地字体文件。
 */

export interface CanonicalFontInfo {
  readonly slug: string;
  readonly displayName: string;
  readonly bundledWeights: readonly string[];
  readonly cjk?: boolean;
}

/** HyperFrames 0.10.85 的 21 个规范字体族（CANONICAL_FONTS）。对照 v0.10.85 与 0.10.71，清单逐字相同。 */
export const canonicalFonts: Readonly<Record<string, CanonicalFontInfo>> = {
  inter: { slug: 'inter', displayName: 'Inter', bundledWeights: ['400', '700', '900'] },
  montserrat: { slug: 'montserrat', displayName: 'Montserrat', bundledWeights: ['400', '700', '900'] },
  outfit: { slug: 'outfit', displayName: 'Outfit', bundledWeights: ['400', '700', '900'] },
  nunito: { slug: 'nunito', displayName: 'Nunito', bundledWeights: ['400', '700', '900'] },
  oswald: { slug: 'oswald', displayName: 'Oswald', bundledWeights: ['400', '700'] },
  'league-gothic': { slug: 'league-gothic', displayName: 'League Gothic', bundledWeights: ['400'] },
  'archivo-black': { slug: 'archivo-black', displayName: 'Archivo Black', bundledWeights: ['400'] },
  'space-mono': { slug: 'space-mono', displayName: 'Space Mono', bundledWeights: ['400', '700'] },
  'ibm-plex-mono': { slug: 'ibm-plex-mono', displayName: 'IBM Plex Mono', bundledWeights: ['400', '700'] },
  'jetbrains-mono': { slug: 'jetbrains-mono', displayName: 'JetBrains Mono', bundledWeights: ['400', '700'] },
  'eb-garamond': { slug: 'eb-garamond', displayName: 'EB Garamond', bundledWeights: ['400', '700'] },
  'playfair-display': {
    slug: 'playfair-display',
    displayName: 'Playfair Display',
    bundledWeights: ['400', '700', '900'],
  },
  'source-code-pro': { slug: 'source-code-pro', displayName: 'Source Code Pro', bundledWeights: ['400', '700'] },
  'noto-sans-jp': { slug: 'noto-sans-jp', displayName: 'Noto Sans JP', bundledWeights: ['400', '700'], cjk: true },
  'noto-sans-sc': { slug: 'noto-sans-sc', displayName: 'Noto Sans SC', bundledWeights: ['400', '700'], cjk: true },
  'noto-sans-tc': { slug: 'noto-sans-tc', displayName: 'Noto Sans TC', bundledWeights: ['400', '700'], cjk: true },
  'noto-sans-kr': { slug: 'noto-sans-kr', displayName: 'Noto Sans KR', bundledWeights: ['400', '700'], cjk: true },
  roboto: { slug: 'roboto', displayName: 'Roboto', bundledWeights: ['400', '700', '900'] },
  'open-sans': { slug: 'open-sans', displayName: 'Open Sans', bundledWeights: ['400', '700'] },
  lato: { slug: 'lato', displayName: 'Lato', bundledWeights: ['400', '700', '900'] },
  poppins: { slug: 'poppins', displayName: 'Poppins', bundledWeights: ['400', '700', '900'] },
};

/**
 * HyperFrames 0.10.85 自动识别的规范字体族（小写显示名，与 CANONICAL_FONTS 一一对应）。
 * 对照 v0.10.85 与 0.10.71，显示名集合逐字相同。
 * 0.10.43 起新增 noto sans sc、noto sans tc、noto sans kr（共 21 族）。
 */
export const autoEmbeddedFonts: ReadonlySet<string> = new Set(
  Object.values(canonicalFonts).map((font) => font.displayName.toLowerCase()),
);

/** 上游 FONT_ALIAS_MAP（小写字体名 → canonicalFonts 的 slug）。 */
export const canonicalFontAliases: Readonly<Record<string, string>> = {
  // Canonical bundled fonts (self-referencing)
  inter: 'inter',
  montserrat: 'montserrat',
  outfit: 'outfit',
  nunito: 'nunito',
  oswald: 'oswald',
  'league gothic': 'league-gothic',
  'archivo black': 'archivo-black',
  'space mono': 'space-mono',
  'ibm plex mono': 'ibm-plex-mono',
  'jetbrains mono': 'jetbrains-mono',
  'eb garamond': 'eb-garamond',
  'playfair display': 'playfair-display',
  'source code pro': 'source-code-pro',
  'noto sans jp': 'noto-sans-jp',
  'noto sans sc': 'noto-sans-sc',
  'noto sans tc': 'noto-sans-tc',
  'noto sans kr': 'noto-sans-kr',
  roboto: 'roboto',
  'open sans': 'open-sans',
  lato: 'lato',
  poppins: 'poppins',

  // Common Latin aliases
  'helvetica neue': 'inter',
  helvetica: 'inter',
  arial: 'inter',
  'helvetica bold': 'inter',
  futura: 'montserrat',
  'din alternate': 'montserrat',
  'arial black': 'montserrat',
  'bebas neue': 'league-gothic',
  'courier new': 'jetbrains-mono',
  courier: 'jetbrains-mono',
  garamond: 'eb-garamond',

  // Japanese aliases → noto-sans-jp
  'noto sans japanese': 'noto-sans-jp',
  'noto sans cjk jp': 'noto-sans-jp',
  'source han sans jp': 'noto-sans-jp',
  'yu gothic': 'noto-sans-jp',
  meiryo: 'noto-sans-jp',
  'hiragino sans': 'noto-sans-jp',
  'hiragino kaku gothic pro': 'noto-sans-jp',
  'hiragino kaku gothic pron': 'noto-sans-jp',
  'ms gothic': 'noto-sans-jp',
  'ms pgothic': 'noto-sans-jp',
  'ms mincho': 'noto-sans-jp',
  'ms pmincho': 'noto-sans-jp',
  'yu mincho': 'noto-sans-jp',
  'meiryo ui': 'noto-sans-jp',

  // Simplified Chinese aliases → noto-sans-sc (v0.10.43+)
  'noto sans simplified chinese': 'noto-sans-sc',
  'noto sans cjk sc': 'noto-sans-sc',
  'source han sans sc': 'noto-sans-sc',
  'source han sans cn': 'noto-sans-sc',
  思源黑体: 'noto-sans-sc',
  'microsoft yahei': 'noto-sans-sc',
  微软雅黑: 'noto-sans-sc',
  simhei: 'noto-sans-sc',
  黑体: 'noto-sans-sc',
  'heiti sc': 'noto-sans-sc',
  stheiti: 'noto-sans-sc',
  'hiragino sans gb': 'noto-sans-sc',
  'wenquanyi micro hei': 'noto-sans-sc',
  dengxian: 'noto-sans-sc',
  等线: 'noto-sans-sc',
  'pingfang sc': 'noto-sans-sc',
  '苹方-简': 'noto-sans-sc',
  'songti sc': 'noto-sans-sc',
  stsong: 'noto-sans-sc',
  simsun: 'noto-sans-sc',
  宋体: 'noto-sans-sc',
  nsimsun: 'noto-sans-sc',
  新宋体: 'noto-sans-sc',
  kaiti: 'noto-sans-sc',
  楷体: 'noto-sans-sc',
  仿宋: 'noto-sans-sc',

  // Traditional Chinese aliases → noto-sans-tc (v0.10.43+)
  'noto sans traditional chinese': 'noto-sans-tc',
  'noto sans cjk tc': 'noto-sans-tc',
  'source han sans tc': 'noto-sans-tc',
  思源黑體: 'noto-sans-tc',
  'microsoft jhenghei': 'noto-sans-tc',
  微軟正黑體: 'noto-sans-tc',
  'heiti tc': 'noto-sans-tc',
  'pingfang tc': 'noto-sans-tc',
  'pingfang hk': 'noto-sans-tc',
  '苹方-繁': 'noto-sans-tc',
  'songti tc': 'noto-sans-tc',
  pmingliu: 'noto-sans-tc',
  mingliu: 'noto-sans-tc',
  新細明體: 'noto-sans-tc',
  細明體: 'noto-sans-tc',
  'dfkai-sb': 'noto-sans-tc',
  標楷體: 'noto-sans-tc',

  // Korean aliases → noto-sans-kr (v0.10.43+)
  'noto sans korean': 'noto-sans-kr',
  'noto sans cjk kr': 'noto-sans-kr',
  'source han sans kr': 'noto-sans-kr',
  'apple sd gothic neo': 'noto-sans-kr',
  'malgun gothic': 'noto-sans-kr',
  '맑은 고딕': 'noto-sans-kr',
  'nanum gothic': 'noto-sans-kr',
  나눔고딕: 'noto-sans-kr',
  dotum: 'noto-sans-kr',
  돋움: 'noto-sans-kr',
  dotumche: 'noto-sans-kr',
  gulim: 'noto-sans-kr',
  굴림: 'noto-sans-kr',
  gulimche: 'noto-sans-kr',
  batang: 'noto-sans-kr',
  바탕: 'noto-sans-kr',
  gungsuh: 'noto-sans-kr',
  궁서: 'noto-sans-kr',
  applegothic: 'noto-sans-kr',

  // System sans-serif / monospace / serif fallbacks
  'segoe ui': 'roboto',
  'sf pro': 'inter',
  'sf pro display': 'inter',
  'sf pro text': 'inter',
  'sf pro rounded': 'inter',
  avenir: 'inter',
  'avenir next': 'inter',
  'lucida grande': 'inter',
  geneva: 'inter',
  optima: 'inter',
  verdana: 'inter',
  tahoma: 'inter',
  'trebuchet ms': 'inter',
  calibri: 'inter',
  candara: 'inter',
  corbel: 'inter',
  'lucida sans': 'inter',
  'lucida sans unicode': 'inter',
  'noto sans': 'inter',
  'dejavu sans': 'inter',
  'liberation sans': 'inter',
  'sf mono': 'jetbrains-mono',
  menlo: 'jetbrains-mono',
  monaco: 'jetbrains-mono',
  consolas: 'jetbrains-mono',
  'lucida console': 'jetbrains-mono',
  'lucida sans typewriter': 'jetbrains-mono',
  'andale mono': 'jetbrains-mono',
  'dejavu sans mono': 'jetbrains-mono',
  'liberation mono': 'jetbrains-mono',
  georgia: 'eb-garamond',
  palatino: 'eb-garamond',
  'palatino linotype': 'eb-garamond',
  'book antiqua': 'eb-garamond',
  cambria: 'eb-garamond',
  times: 'eb-garamond',
  'times new roman': 'eb-garamond',
  'dejavu serif': 'eb-garamond',
  'liberation serif': 'eb-garamond',
};

/** CSS 内建兜底关键字，不属于可抓取字体族。 */
export const genericFontFamilies: ReadonlySet<string> = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
]);

/** 去除引号与首尾空白并转小写，对齐上游 normalizeFamilyName。 */
export function normalizeFontFamily(family: string): string {
  return family
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim()
    .toLowerCase();
}

/** 解析单个字体族名对应的 HyperFrames 规范字体信息（支持规范名与系统别名）。 */
export function resolveCanonicalFont(family: string): CanonicalFontInfo | undefined {
  const normalized = normalizeFontFamily(family);
  if (normalized === '' || genericFontFamilies.has(normalized)) return undefined;
  if (!Object.hasOwn(canonicalFontAliases, normalized)) return undefined;
  const slug = canonicalFontAliases[normalized];
  return Object.hasOwn(canonicalFonts, slug) ? canonicalFonts[slug] : undefined;
}

/** 判断字体族是否属于 HyperFrames 自动内联规范清单（仅限规范名，含别名需传 includeAliases=true）。 */
export function isAutoEmbeddedFont(family: string, includeAliases = false): boolean {
  const normalized = normalizeFontFamily(family);
  if (normalized === '' || genericFontFamilies.has(normalized)) return false;
  if (autoEmbeddedFonts.has(normalized)) return true;
  return includeAliases && Object.hasOwn(canonicalFontAliases, normalized);
}
