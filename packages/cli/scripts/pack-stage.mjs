import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIPPED_NAMES = new Set(['.DS_Store', 'Thumbs.db']);
const REQUIRED_DIST_FILES = ['dist/onset.cjs', 'dist/onset-agent.cjs', 'dist/photon_rs_bg.wasm'];

function defaultDirs() {
  const cliDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const repoRoot = path.resolve(cliDir, '..', '..');
  return { cliDir, repoRoot };
}

function copyDirFiltered(srcDir, dstDir, seenDirs = new Set()) {
  const realSrc = fs.realpathSync(srcDir);
  if (seenDirs.has(realSrc)) {
    throw new Error(`发现循环符号链接目录，已中止复制：${srcDir}`);
  }
  seenDirs.add(realSrc);
  try {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (SKIPPED_NAMES.has(entry.name)) continue;
      const srcPath = path.join(srcDir, entry.name);
      const dstPath = path.join(dstDir, entry.name);
      if (entry.isDirectory()) {
        copyDirFiltered(srcPath, dstPath, seenDirs);
      } else if (entry.isFile()) {
        fs.copyFileSync(srcPath, dstPath);
      } else if (entry.isSymbolicLink()) {
        const stat = fs.statSync(srcPath);
        if (stat.isDirectory()) copyDirFiltered(srcPath, dstPath, seenDirs);
        else if (stat.isFile()) fs.copyFileSync(srcPath, dstPath);
      }
    }
  } finally {
    seenDirs.delete(realSrc);
  }
}

export function cleanPackResources({ cliDir } = defaultDirs()) {
  fs.rmSync(path.join(cliDir, 'assets'), { recursive: true, force: true });
  fs.rmSync(path.join(cliDir, 'skills'), { recursive: true, force: true });
}

export function stagePackResources({ cliDir, repoRoot } = defaultDirs()) {
  cleanPackResources({ cliDir });

  for (const rel of REQUIRED_DIST_FILES) {
    const full = path.join(cliDir, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`缺少构建产物 ${rel}：请先运行 npm run build -w @onset-vibemotion/cli`);
    }
  }

  const assetsSrc = path.join(repoRoot, 'assets');
  if (!fs.existsSync(path.join(assetsSrc, 'shared', 'onset.conf'))) {
    throw new Error(`找不到仓库 assets 目录：${assetsSrc}`);
  }

  const skillSrc = path.join(repoRoot, 'skills', 'onset-cli', 'SKILL.md');
  if (!fs.existsSync(skillSrc) || !fs.statSync(skillSrc).isFile()) {
    throw new Error(`找不到 CLI 技能文档：${skillSrc}`);
  }

  copyDirFiltered(assetsSrc, path.join(cliDir, 'assets'));

  const skillDst = path.join(cliDir, 'skills', 'onset-cli', 'SKILL.md');
  fs.mkdirSync(path.dirname(skillDst), { recursive: true });
  fs.copyFileSync(skillSrc, skillDst);
}

function main() {
  const mode = process.argv[2];
  if (mode === 'stage') {
    stagePackResources();
    return;
  }
  if (mode === 'clean') {
    cleanPackResources();
    return;
  }
  console.error('用法：node scripts/pack-stage.mjs <stage|clean>');
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
