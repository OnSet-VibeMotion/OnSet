// Package validate：项目文件校验共用的部分——YAML frontmatter 解析、项目内路径检查、图片尺寸、规范字体清单。

export type { CanonicalFontInfo } from './fonts';
export {
  autoEmbeddedFonts,
  canonicalFontAliases,
  canonicalFonts,
  genericFontFamilies,
  isAutoEmbeddedFont,
  normalizeFontFamily,
  resolveCanonicalFont,
} from './fonts';
export type { ImageConfig } from './imageconfig';
export { decodeConfig } from './imageconfig';
export { frontmatter, parseFrontmatter, resolveExisting, safeRelative } from './validate';
export type { GoMap } from './yamlany';
export { AnyMap, decodeFrontmatterYAML, deepEqual, formatV, GoFloat, toPlain, YamlDecodeError } from './yamlany';
