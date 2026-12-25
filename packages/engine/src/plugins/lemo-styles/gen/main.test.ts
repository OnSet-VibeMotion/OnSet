// 生成器的前置检查，以及（设了 ONSET_LEMO_SRC 时）提交的 catalog.json 与固定 commit 的检出逐字节一致。
// 升级上游：检出新 commit、改 PinnedCommit 后，先在检出里 npm ci --ignore-scripts，再设
// ONSET_UPDATE_GOLDEN=1 ONSET_LEMO_SRC=<检出> 重跑本测试；真实检出也会试装一种新风格。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fill, renderSkill } from '../fill';
import { entryStyle, find, PinnedCommit } from '../lemo';
import { buildCatalog, catalogJSON, defaultCatalogPath, generateCatalog } from './main';

const hasGit = spawnSync('sh', ['-c', 'command -v git']).status === 0;
const src = process.env.ONSET_LEMO_SRC ?? '';
// 更新金样的同一进程里 lemo.ts 的静态 JSON 引入仍是旧值；真实检出测试直接读新生成的数据。
const sourceEntries = src === '' ? null : buildCatalog(src);
function entry(slug: string) {
  return sourceEntries ? sourceEntries.find((item) => item.slug === slug) : find(slug);
}
const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-lemo-gen-'));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

describe('generateCatalog', () => {
  it('requires a source checkout', () => {
    expect(() => generateCatalog('')).toThrow('必须用 -src 指定 lemo-opuscar 检出目录');
  });

  it.skipIf(!hasGit)('rejects a checkout that is not at the pinned commit', () => {
    const repo = tempDir();
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
      GIT_CONFIG_GLOBAL: '/dev/null',
    };
    execFileSync('git', ['init', '-q'], { cwd: repo, env });
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'x'], { cwd: repo, env });
    const out = path.join(repo, 'catalog.json');
    expect(() => generateCatalog(repo, out)).toThrow('与 lemo.PinnedCommit');
    expect(fs.existsSync(out)).toBe(false);
  });

  it('carries image-generation requirements and contributor metadata', () => {
    const manga = entry('manga-panels');
    expect(manga?.needs).toEqual(['image-generation']);
    expect(manga && entryStyle(manga).tags).toContain('image-generation');
    expect(entry('crayon-world')?.by).toEqual({ name: '2nd1st', url: 'https://github.com/2nd1st' });
    expect(entry('memphis-diorama')?.by).toEqual({ name: 'EianLu', url: 'https://x.com/EianLu' });
    expect(entry('risograph')?.cn).toBe('Risograph 孔版印刷');
  });

  it.skipIf(src === '')('matches the pinned checkout byte-for-byte and is idempotent', () => {
    if (process.env.ONSET_UPDATE_GOLDEN === '1') generateCatalog(src);
    const expected = catalogJSON(buildCatalog(src));
    expect(fs.readFileSync(defaultCatalogPath(), 'utf8')).toBe(expected);
    const first = path.join(tempDir(), 'first.json');
    const second = path.join(tempDir(), 'second.json');
    generateCatalog(src, first);
    generateCatalog(src, second);
    expect(fs.readFileSync(first, 'utf8')).toBe(expected);
    expect(fs.readFileSync(second, 'utf8')).toBe(expected);
  });
});

describe.skipIf(src === '')('lemo against the pinned upstream', () => {
  it('fills a new contributed three.js style with its notices and attribution', () => {
    const style = entry('crayon-world');
    expect(style).toBeDefined();
    const out = tempDir();
    fill(out, style!, { dir: src, commit: PinnedCommit, managed: false });
    for (const rel of [
      'STYLE.md',
      'SKILL.md',
      'ATTRIBUTION.md',
      'LICENSE',
      'LICENSES/MIT.txt',
      'LICENSES/CC-BY-NC-4.0.txt',
      'LICENSES/CC-BY-4.0.txt',
      'REUSE.toml',
      'node_modules/three/build/three.module.js',
    ]) {
      expect(fs.existsSync(path.join(out, rel)), `技能目录缺少 ${rel}`).toBe(true);
    }
    const attribution = fs.readFileSync(path.join(out, 'ATTRIBUTION.md'), 'utf8');
    expect(attribution).toContain(
      'Crayon World 3D by [2nd1st](https://github.com/2nd1st), in Lemo-Opuscar by Lemomo (LemoLab)',
    );
    expect(attribution).toContain('CC BY-NC 4.0');
    expect(attribution).not.toContain('代码与文档：MIT');
    expect(fs.readFileSync(path.join(out, 'SKILL.md'), 'utf8')).not.toContain('这种风格需要图像生成工具');
  });

  it('renders the image-generation requirement only for styles that declare it', () => {
    const style = entry('manga-panels');
    expect(style?.needs).toEqual(['image-generation']);
    const out = tempDir();
    renderSkill(out, style!, PinnedCommit);
    const skill = fs.readFileSync(path.join(out, 'SKILL.md'), 'utf8');
    expect(skill).toContain('这种风格需要图像生成工具，或用户提供的等效图片');
    expect(skill).toContain('两者都没有就明确说明这种风格无法开工');
  });
});
