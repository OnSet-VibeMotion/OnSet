/**
 * Shader 3D 离线风格库（MIT）的 filmstyle.Source 实现。
 *
 * 仅拷入轻量模板与契约文件，重型 three@0.187.0 与 onset-fx 全部由公共离线池
 * （assets/runtime/three + assets/runtime/onset-fx）经 sharedRuntimes 软链共享。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../../assets';
import { SHADER_LIB_MODULES } from '../../determinism';
import { GuideFile, type Source, type Style, StyleFile } from '../../filmstyle';
import { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';
import {
  catalog,
  entryStyle,
  find,
  PinnedVersion,
  pluginAssetsDir,
  posterAssetPath,
  SharedRuntimes,
  SourceID,
  SourceName,
  templateAssetPath,
} from './shader3d';

function copyRegularFile(from: string, to: string): void {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) throw new Error(`shader3d 内置资源不能是符号链接：${from}`);
  if (!stat.isFile()) throw new Error(`shader3d 内置资源不是普通文件：${from}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, fs.readFileSync(from), { mode: 0o644 });
}

export const shader3dSource: Source = {
  runtimeAssets: ['shader3d'],
  sharedRuntimes: SharedRuntimes,
  id: () => SourceID,
  name: () => SourceName,
  gallery: () => '',
  catalog: () => catalog().map(entryStyle),
  location: () => pluginAssetsDir(),
  check: () => {
    const base = pluginAssetsDir();
    if (!fs.existsSync(path.join(base, 'LICENSE'))) {
      throw new Error(`Shader 3D 内置风格资产缺失：${path.join(base, 'LICENSE')}`);
    }
    for (const entry of catalog()) {
      const tmpl = templateAssetPath(entry.template);
      if (!fs.existsSync(tmpl)) throw new Error(`Shader 3D 内置模板缺失：${tmpl}`);
    }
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
      'onset-fx/vfx.js',
      'onset-fx/vfx-shaders.js',
      'onset-fx/vfx-primitives.js',
      'onset-fx/env-spread.js',
      'onset-fx/cinematic-dof.js',
      'onset-fx/cinematic-dof-shader.js',
      'onset-fx/fire-fx.js',
      'onset-fx/fire-shaders.js',
      'onset-fx/index.js',
      'onset-fx/stage-host.js',
      'shader-lib/LICENSE',
      ...SHADER_LIB_MODULES.map((mod) => `shader-lib/${mod}.glsl`),
    ]) {
      const file = path.join(runtimeRoot, rel);
      if (!fs.existsSync(file)) throw new Error(`Shader 3D 依赖的公共离线运行时缺失：${file}`);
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
    if (!entry) throw new Error(`Shader 3D 风格库里没有 ${style.slug}`);
    const base = pluginAssetsDir();
    copyRegularFile(templateAssetPath(entry.template), path.join(dir, 'shader3d', entry.template));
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
