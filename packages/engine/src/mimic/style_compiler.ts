import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { DirectorySource, type Style } from '../filmstyle';
import { checkFiles, readManifest, StationsDirEnv, stationsDir } from '../flow/fetch';
import { recordInstalled, roleOf } from '../flow/installed';
import { loadStations } from '../flow/load';
import { pluginStyleSource } from '../flow/styles';
import { readStyleDNA } from './probe';
import { writeStyleFiles } from './style_files';
import type { StyleDNA } from './types';

export interface CompileStyleOptions {
  probeDir: string;
  name: string;
  title?: string;
  notes?: string;
  outDir?: string;
  install?: boolean;
  pluginsDir?: string;
  env?: Record<string, string>;
}

export interface CompileStyleResult {
  pluginDir: string;
  pluginId: string;
  styleKey: string;
  installed: boolean;
  style: Style;
  dna: StyleDNA;
}

export interface MimicStyleListItem {
  id: string;
  title: string;
  styleKey: string;
  pluginDir: string;
  installed: boolean;
}

export function validateStyleSlug(slug: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(slug) || slug.includes('..') || slug.endsWith('-')) {
    throw new Error('style slug 必须是 1–32 位小写字母、数字或连字符，以字母/数字开头和结尾，且不能包含路径');
  }
  return slug;
}

function cleanTitle(title: string | undefined, slug: string): string {
  const value = (title ?? slug).trim();
  if (!value || [...value].length > 120 || /[\x00-\x1f\x7f]/.test(value))
    throw new Error('title 必须是 1–120 字符的单行文本');
  return value;
}

function prepareTarget(target: string, allowExistingMimic: boolean): string {
  const resolved = path.resolve(target);
  if (fs.existsSync(resolved)) {
    if (fs.lstatSync(resolved).isSymbolicLink() || !fs.statSync(resolved).isDirectory())
      throw new Error(`风格输出目录不能是符号链接或文件：${resolved}`);
    if (!allowExistingMimic) throw new Error(`输出目录已经存在：${resolved}`);
    const marker = path.join(resolved, 'plugin.json');
    if (!fs.existsSync(marker)) throw new Error(`拒绝覆盖不是 onset mimic 生成的目录：${resolved}`);
    const raw = JSON.parse(fs.readFileSync(marker, 'utf8')) as { kind?: unknown };
    if (raw.kind !== 'onset-mimic-style') throw new Error(`拒绝覆盖不是 onset mimic 生成的目录：${resolved}`);
  } else {
    fs.mkdirSync(resolved, { recursive: true });
  }
  return fs.realpathSync(resolved);
}

function containedPluginTarget(root: string, pluginId: string): string {
  fs.mkdirSync(root, { recursive: true });
  const realRoot = fs.realpathSync(root);
  const target = path.join(realRoot, pluginId);
  const relative = path.relative(realRoot, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
    throw new Error('插件安装路径越界');
  return target;
}

function validateCompiledPlugin(pluginDir: string, pluginId: string, slug: string): Style {
  const manifest = readManifest(pluginDir);
  if (manifest.id !== pluginId) throw new Error('编译后的插件 ID 不一致');
  checkFiles(pluginDir, manifest);
  const source = new DirectorySource({
    id: `x-${pluginId}`,
    name: manifest.film_styles!.name,
    dir: path.join(pluginDir, manifest.film_styles!.dir),
    version: `${pluginId}@1.0.0`,
    origin: 'onset mimic clean-room compiler',
  });
  const style = source.catalog().find((item) => item.slug === slug);
  if (!style) throw new Error('OnSet film-style registry 未能发现编译后的风格');
  const staging = fs.mkdtempSync(path.join(pluginDir, '.registry-check-'));
  try {
    source.fill(staging, style);
    for (const required of [
      'STYLE.md',
      'SKILL.md',
      'tokens.css',
      'motion-presets.js',
      'template.html',
      'style-dna.json',
    ]) {
      if (!fs.existsSync(path.join(staging, required))) throw new Error(`风格安装校验缺文件：${required}`);
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return style;
}

export function compileStyle(options: CompileStyleOptions): CompileStyleResult {
  const slug = validateStyleSlug(options.name);
  const title = cleanTitle(options.title, slug);
  const dna = readStyleDNA(options.probeDir);
  const pluginId = `mimic-${slug}`;
  const env = options.env ?? envMap();
  const store = path.resolve(options.pluginsDir ?? stationsDir(env));
  if (options.install) fs.mkdirSync(store, { recursive: true });
  let target: string;
  if (options.outDir) target = path.resolve(options.outDir);
  else if (options.install) target = containedPluginTarget(store, pluginId);
  else target = path.join(path.resolve(options.probeDir), 'compiled', pluginId);
  if (options.install && !options.outDir) target = containedPluginTarget(store, pluginId);
  const pluginDir = prepareTarget(target, true);
  if (options.install) {
    const realStore = fs.realpathSync(store);
    const relative = path.relative(realStore, pluginDir);
    if (!options.outDir && (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)))
      throw new Error('插件安装路径越界');
  }
  writeStyleFiles({ pluginDir, slug, pluginId, title, notes: options.notes?.trim() ?? '', dna });
  let style = validateCompiledPlugin(pluginDir, pluginId, slug);
  if (options.install) {
    const manifest = readManifest(pluginDir);
    recordInstalled(store, {
      id: pluginId,
      version: manifest.version,
      source: `link:${pluginDir}`,
      commit: '',
      digest: '',
      role: roleOf(manifest),
    });
    const loadEnv = { ...env, [StationsDirEnv]: store };
    const loaded = loadStations(loadEnv);
    const station = loaded.stations.find((item) => !item.builtin && item.manifest.id === pluginId);
    if (!station) throw new Error(`安装后 OnSet 插件注册表未加载 ${pluginId}`);
    style = pluginStyleSource(station)
      .catalog()
      .find((item) => item.slug === slug)!;
  }
  return {
    pluginDir,
    pluginId,
    styleKey: `${style.source}/${style.slug}`,
    installed: options.install === true,
    style,
    dna,
  };
}

export function listMimicStyles(
  options: { pluginsDir?: string; env?: Record<string, string> } = {},
): MimicStyleListItem[] {
  const env = options.env ?? envMap();
  const store = path.resolve(options.pluginsDir ?? stationsDir(env));
  const loaded = loadStations({ ...env, [StationsDirEnv]: store });
  const items: MimicStyleListItem[] = [];
  for (const station of loaded.stations) {
    if (station.builtin || !station.manifest.id.startsWith('mimic-') || !station.manifest.film_styles) continue;
    for (const style of pluginStyleSource(station).catalog()) {
      items.push({
        id: station.manifest.id,
        title: station.manifest.name,
        styleKey: `${style.source}/${style.slug}`,
        pluginDir: station.dir,
        installed: true,
      });
    }
  }
  return items.sort((a, b) => (a.styleKey < b.styleKey ? -1 : a.styleKey > b.styleKey ? 1 : 0));
}
