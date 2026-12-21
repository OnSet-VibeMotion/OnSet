/**
 * 机器可读模拟滤镜参数目录（assets/plugins/analog-fx-styles/analog-fx/filters.json）加载与查询。
 *
 * 供声明式滤镜链 DSL 解析器、导演 Agent 按需检索参数范围与单元测试共同消费。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../../assets';

export interface AnalogFilterParamSpec {
  type: 'number';
  default: number;
  min: number;
  max: number;
  step: number;
  description: string;
}

export interface AnalogFilterEntry {
  id: string;
  cn: string;
  en: string;
  category: 'tape' | 'display' | 'optics' | 'film' | 'synth' | 'transition';
  stage_order: number;
  summary: string;
  params: Record<string, AnalogFilterParamSpec>;
}

export interface AnalogFilterCatalog {
  schema_version: number;
  version: string;
  license: string;
  dsl_syntax: string;
  filters: AnalogFilterEntry[];
  presets: Record<string, string>;
}

export const ANALOG_FILTER_IDS = [
  'vhs-tape',
  'crt-tube',
  'chroma-lens',
  'film-grain',
  'scan-synth',
  'tape-glitch-wipe',
  'signal-dropout',
  'anamorphic-bloom',
] as const;

export type AnalogFilterID = (typeof ANALOG_FILTER_IDS)[number];

let cachedCatalog: AnalogFilterCatalog | null = null;
let cachedPath = '';

export function filtersCatalogPath(): string {
  return path.join(assetsBase(), 'assets', 'plugins', 'analog-fx-styles', 'analog-fx', 'filters.json');
}

/** 读取并缓存机器可读 filters.json 参数目录。 */
export function loadAnalogFilterCatalog(customPath?: string): AnalogFilterCatalog {
  const file = path.resolve(customPath ?? filtersCatalogPath());
  if (cachedCatalog && cachedPath === file) return cachedCatalog;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as AnalogFilterCatalog;
  if (!customPath) {
    cachedCatalog = raw;
    cachedPath = file;
  }
  return raw;
}

/** 列出全部内置模拟滤镜条目（深拷贝，避免调用方误改缓存）。 */
export function listAnalogFilters(): AnalogFilterEntry[] {
  return loadAnalogFilterCatalog().filters.map((f) => ({
    ...f,
    params: Object.fromEntries(Object.entries(f.params).map(([k, v]) => [k, { ...v }])),
  }));
}

/** 按滤镜 ID 检索单个物理建模滤镜的参数规格。 */
export function getAnalogFilter(id: string): AnalogFilterEntry | undefined {
  return listAnalogFilters().find((f) => f.id === id);
}
