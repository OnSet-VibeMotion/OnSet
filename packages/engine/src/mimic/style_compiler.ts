import fs from 'node:fs';
import path from 'node:path';
import { envMap } from '../envutil';
import { DirectorySource, type Style } from '../filmstyle';
import { checkFiles, readManifest, StationsDirEnv, stationsDir } from '../flow/fetch';
import { InstalledFile, recordInstalled, roleOf } from '../flow/installed';
import { loadStations } from '../flow/load';
import { pluginStyleSource } from '../flow/styles';
import { atomicWrite } from '../fsutil';
import { cleanupWithWarning, type PathSwap, swapPaths } from './directory_swap';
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

function prepareTarget(target: string, pluginId: string, slug: string): string {
  const resolved = path.resolve(target);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const parent = fs.realpathSync(path.dirname(resolved));
  const realTarget = path.join(parent, path.basename(resolved));
  if (!fs.existsSync(realTarget)) return realTarget;
  if (fs.lstatSync(realTarget).isSymbolicLink() || !fs.statSync(realTarget).isDirectory())
    throw new Error(`风格输出目录不能是符号链接或文件：${realTarget}`);
  const raw = JSON.parse(fs.readFileSync(path.join(realTarget, 'plugin.json'), 'utf8')) as {
    kind?: unknown;
    slug?: unknown;
  };
  const manifest = readManifest(realTarget);
  if (raw.kind !== 'onset-mimic-style' || raw.slug !== slug || manifest.id !== pluginId) {
    throw new Error(`拒绝覆盖身份不匹配的 onset mimic 插件目录：${realTarget}`);
  }
  for (const dir of [path.join(realTarget, 'styles'), path.join(realTarget, 'styles', slug)]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new Error(`风格目录不能是符号链接或文件：${dir}`);
  }
  return realTarget;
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
  const realStore = options.install ? fs.realpathSync(store) : store;
  let target: string;
  if (options.outDir) target = path.resolve(options.outDir);
  else if (options.install) target = containedPluginTarget(realStore, pluginId);
  else target = path.join(path.resolve(options.probeDir), 'compiled', pluginId);
  const pluginDir = prepareTarget(target, pluginId, slug);
  if (options.install && !options.outDir) {
    const relative = path.relative(realStore, pluginDir);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      throw new Error('插件安装路径越界');
  }

  const registryFile = path.join(realStore, InstalledFile);
  const previousRegistry = options.install && fs.existsSync(registryFile) ? fs.readFileSync(registryFile) : null;
  const staging = fs.mkdtempSync(path.join(path.dirname(pluginDir), `.${path.basename(pluginDir)}.mimic-stage-`));
  let swap: PathSwap | undefined;
  let installAttempted = false;
  let preserveRollbackBackup = false;
  try {
    writeStyleFiles({ pluginDir: staging, slug, pluginId, title, notes: options.notes?.trim() ?? '', dna });
    let style = validateCompiledPlugin(staging, pluginId, slug);
    swap = swapPaths([{ staging, target: pluginDir }]);
    if (options.install) {
      installAttempted = true;
      const manifest = readManifest(pluginDir);
      recordInstalled(realStore, {
        id: pluginId,
        version: manifest.version,
        source: `link:${pluginDir}`,
        commit: '',
        digest: '',
        role: roleOf(manifest),
      });
      const loadEnv = { ...env, [StationsDirEnv]: realStore };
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
  } catch (error) {
    let failure = error;
    if (swap) {
      try {
        swap.rollback();
      } catch (rollbackError) {
        preserveRollbackBackup = true;
        failure = new Error(`插件目录回滚失败：${String(rollbackError)}`, { cause: error });
      }
    }
    if (installAttempted) {
      try {
        if (previousRegistry === null) fs.rmSync(registryFile, { force: true });
        else atomicWrite(registryFile, previousRegistry, 0o644);
      } catch (registryError) {
        failure = new Error(`插件注册表回滚失败：${String(registryError)}`, { cause: failure });
      }
    }
    throw failure;
  } finally {
    if (!preserveRollbackBackup && swap) {
      const handle = swap;
      cleanupWithWarning('插件旧目录备份清理未完成', () => handle.cleanup());
    }
    cleanupWithWarning('插件暂存目录清理未完成', () => fs.rmSync(staging, { recursive: true, force: true }));
  }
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
