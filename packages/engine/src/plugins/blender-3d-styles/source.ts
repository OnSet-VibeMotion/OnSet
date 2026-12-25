/** Offline DirectorySource-like implementation with shared Cinema/Three.js runtimes. */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../../assets';
import { GuideFile, type Source, type Style, StyleFile } from '../../filmstyle';
import {
  catalog,
  entryStyle,
  find,
  GuideFiles,
  PinnedVersion,
  pluginAssetsDir,
  posterAssetPath,
  SharedRuntimes,
  SourceID,
  SourceName,
  templateAssetPath,
} from './blender_3d';
import { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';

function copyRegularFile(from: string, to: string): void {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Blender 内置资源不是普通文件：${from}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, fs.readFileSync(from), { mode: 0o644 });
}

export const blender3DSource: Source = {
  runtimeAssets: ['blender-3d'],
  sharedRuntimes: SharedRuntimes,
  id: () => SourceID,
  name: () => SourceName,
  gallery: () => '',
  catalog: () => catalog().map(entryStyle),
  location: () => pluginAssetsDir(),
  check: () => {
    const base = pluginAssetsDir();
    for (const rel of ['LICENSE', 'THIRD_PARTY_NOTICES.md', ...GuideFiles]) {
      if (!fs.existsSync(path.join(base, rel))) throw new Error(`Blender 内置风格资源缺失：${rel}`);
    }
    if (!fs.existsSync(templateAssetPath())) throw new Error('Blender Three.js 回退模板缺失');
    const runtimeRoot = path.join(assetsBase(), 'assets', 'runtime');
    for (const rel of [
      'three/three.module.js',
      'three/LICENSE',
      'onset-fx/cinematic-dof.js',
      'onset-fx/cinematic-dof-shader.js',
      'stage/index.js',
      'stage/cinema-renderer.js',
      'stage/cinema-shaders.js',
      'stage/ibl-studio.js',
      'stage/pbr-materials.js',
      'stage/contact-shadow.js',
    ]) {
      if (!fs.existsSync(path.join(runtimeRoot, rel))) throw new Error(`Blender 回退共享运行时缺失：${rel}`);
    }
  },
  prepare: async () => {
    // Curated docs, posters, templates and shared runtimes are already shipped offline.
  },
  poster(_env, slug) {
    const file = posterAssetPath(slug);
    if (!fs.existsSync(file)) {
      throw Object.assign(new Error(`风格 ${slug} 缺少海报：${file}`), { code: 'ENOENT' });
    }
    return file;
  },
  fill(dir: string, style: Style): string {
    const entry = find(style.slug);
    if (!entry) throw new Error(`Blender 风格库里没有 ${style.slug}`);
    const base = pluginAssetsDir();
    copyRegularFile(templateAssetPath(), path.join(dir, 'blender-3d', entry.template));
    for (const rel of GuideFiles) copyRegularFile(path.join(base, rel), path.join(dir, rel));
    for (const rel of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) copyRegularFile(path.join(base, rel), path.join(dir, rel));
    copyRegularFile(posterAssetPath(entry.slug), path.join(dir, 'poster.jpg'));
    fs.writeFileSync(path.join(dir, StyleFile), renderStyleMD(entry), 'utf8');
    fs.writeFileSync(path.join(dir, GuideFile), renderSkillMD(entry), 'utf8');
    fs.writeFileSync(path.join(dir, 'style.json'), renderStyleJSON(entry), 'utf8');
    fs.writeFileSync(path.join(dir, 'ATTRIBUTION.md'), renderAttributionMD(entry), 'utf8');
    return PinnedVersion;
  },
};
