/**
 * 模拟胶片与故障后处理（MIT）的 filmstyle.Source 实现。
 *
 * 全部 WebGL 2 着色器、Canvas 2D 回退管线、DSL 解析器、filters.json、模板与海报均随内置插件下发，
 * 零 Three.js、零外网 CDN，通过 runtimeAssets: ['analog-fx'] 自动经项目内容池共享至镜头目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { GuideFile, type Source, type Style, StyleFile } from '../../filmstyle';
import { MissingError } from '../../prereq';
import {
  catalog,
  entryStyle,
  find,
  PinnedVersion,
  pluginAssetsDir,
  posterAssetPath,
  runtimeFilesFor,
  SourceID,
  SourceName,
} from './analog_fx';
import { renderAttributionMD, renderSkillMD, renderStyleJSON, renderStyleMD } from './render';

function copyRegularFile(from: string, to: string): void {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) throw new Error(`analog-fx 内置资源不能是符号链接：${from}`);
  if (!stat.isFile()) throw new Error(`analog-fx 内置资源不是普通文件：${from}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, fs.readFileSync(from), { mode: 0o644 });
}

export const analogFxSource: Source = {
  runtimeAssets: ['analog-fx'],
  id: () => SourceID,
  name: () => SourceName,
  gallery: () => '',
  catalog: () => catalog().map(entryStyle),
  location: () => pluginAssetsDir(),
  check: () => {
    const base = pluginAssetsDir();
    const required = new Set<string>(['LICENSE', 'ATTRIBUTION.md', 'THIRD_PARTY_NOTICES.md']);
    for (const entry of catalog()) {
      for (const rel of runtimeFilesFor(entry)) required.add(rel);
    }
    for (const rel of required) {
      const file = path.join(base, rel);
      if (!fs.existsSync(file)) throw new MissingError('模拟胶片与故障内置风格资产', `analog-fx 内置资产缺失：${file}`);
    }
  },
  prepare: async () => {
    // 全部离线 WebGL 2 多 Pass 引擎、filters.json、模板与海报随包内置下发，无需联网准备。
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
    if (!entry) throw new Error(`模拟胶片与故障风格库里没有 ${style.slug}`);
    const base = pluginAssetsDir();
    for (const rel of runtimeFilesFor(entry)) {
      const from = path.join(base, rel);
      if (!fs.existsSync(from)) throw new MissingError('模拟胶片与故障运行资源', `analog-fx 缺少运行资源：${rel}`);
      copyRegularFile(from, path.join(dir, rel));
    }
    copyRegularFile(path.join(base, 'LICENSE'), path.join(dir, 'LICENSE'));
    copyRegularFile(path.join(base, 'THIRD_PARTY_NOTICES.md'), path.join(dir, 'THIRD_PARTY_NOTICES.md'));
    const poster = posterAssetPath(entry.slug);
    if (fs.existsSync(poster)) copyRegularFile(poster, path.join(dir, 'poster.jpg'));
    fs.writeFileSync(path.join(dir, StyleFile), renderStyleMD(entry), 'utf8');
    fs.writeFileSync(path.join(dir, GuideFile), renderSkillMD(entry), 'utf8');
    fs.writeFileSync(path.join(dir, 'style.json'), renderStyleJSON(entry), 'utf8');
    fs.writeFileSync(path.join(dir, 'ATTRIBUTION.md'), renderAttributionMD(entry), 'utf8');
    return PinnedVersion;
  },
};
