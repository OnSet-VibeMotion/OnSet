/**
 * 像素微缩浮岛（MIT）的 filmstyle.Source 实现。
 *
 * 仅拷入轻量 pixel-worlds 辅助模块 + 起步模板与契约文件；重型 three@0.187.0 + onset-fx 全部经公共离线池
 * （assets/runtime/three + assets/runtime/onset-fx）通过 sharedRuntimes 软链挂载，与 shader3d-styles
 * 完全同款共享机制，安装包中 three.module.js 永远保持单份。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../../assets';
import { GuideFile, type Source, type Style, StyleFile } from '../../filmstyle';
import {
  CoreRuntimeFiles,
  catalog,
  entryStyle,
  find,
  PinnedVersion,
  pluginAssetsDir,
  posterAssetPath,
  runtimeFilesFor,
  SharedRuntimes,
  SourceID,
  SourceName,
  templateAssetPath,
} from './pixel_worlds';
import { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';

function copyRegularFile(from: string, to: string): void {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) throw new Error(`pixel-worlds 内置资源不能是符号链接：${from}`);
  if (!stat.isFile()) throw new Error(`pixel-worlds 内置资源不是普通文件：${from}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, fs.readFileSync(from), { mode: 0o644 });
}

export const pixelWorldsSource: Source = {
  runtimeAssets: ['pixel-worlds'],
  sharedRuntimes: SharedRuntimes,
  id: () => SourceID,
  name: () => SourceName,
  gallery: () => '',
  catalog: () => catalog().map(entryStyle),
  location: () => pluginAssetsDir(),
  check: () => {
    const base = pluginAssetsDir();
    if (!fs.existsSync(path.join(base, 'LICENSE'))) {
      throw new Error(`pixel-worlds 内置风格资产缺失：${path.join(base, 'LICENSE')}`);
    }
    for (const rel of CoreRuntimeFiles) {
      const file = path.join(base, rel);
      if (!fs.existsSync(file)) throw new Error(`pixel-worlds 内置辅助运行时缺失：${file}`);
    }
    for (const entry of catalog()) {
      const tmpl = templateAssetPath(entry.template);
      if (!fs.existsSync(tmpl)) throw new Error(`pixel-worlds 内置模板缺失：${tmpl}`);
    }
    // 公共离线池：与 shader3d-styles 完全相同的依赖清单（仅核心材质/后处理/舞台宿主）。
    const runtimeRoot = path.join(assetsBase(), 'assets', 'runtime');
    for (const rel of [
      'three/three.module.js',
      'three/LICENSE',
      'three/addons/postprocessing/EffectComposer.js',
      'three/addons/postprocessing/RenderPass.js',
      'three/addons/postprocessing/ShaderPass.js',
      'three/addons/postprocessing/UnrealBloomPass.js',
      'three/addons/shaders/CopyShader.js',
      'three/addons/shaders/LuminosityHighPassShader.js',
      'three/addons/utils/BufferGeometryUtils.js',
      'onset-fx/materials.js',
      'onset-fx/post.js',
      'onset-fx/stage-host.js',
    ]) {
      const file = path.join(runtimeRoot, rel);
      if (!fs.existsSync(file)) throw new Error(`pixel-worlds 依赖的公共离线运行时缺失：${file}`);
    }
  },
  prepare: async () => {
    // 全部模板与公共运行时均随包内置下发，零 CDN，无需联网准备。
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
    if (!entry) throw new Error(`pixel-worlds 风格库里没有 ${style.slug}`);
    const base = pluginAssetsDir();
    for (const rel of runtimeFilesFor(entry)) {
      const from = path.join(base, rel);
      if (!fs.existsSync(from)) throw new Error(`pixel-worlds 风格库缺少运行资源：${rel}`);
      copyRegularFile(from, path.join(dir, rel));
    }
    copyRegularFile(path.join(base, 'LICENSE'), path.join(dir, 'LICENSE'));
    const poster = posterAssetPath(entry.slug);
    if (fs.existsSync(poster)) copyRegularFile(poster, path.join(dir, 'poster.jpg'));
    fs.writeFileSync(path.join(dir, StyleFile), renderStyleMD(entry), 'utf8');
    fs.writeFileSync(path.join(dir, GuideFile), renderSkillMD(entry), 'utf8');
    fs.writeFileSync(path.join(dir, 'style.json'), renderStyleJSON(entry), 'utf8');
    fs.writeFileSync(path.join(dir, 'ATTRIBUTION.md'), renderAttributionMD(entry), 'utf8');
    return PinnedVersion;
  },
};
