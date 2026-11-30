/**
 * promoteStage()：将主镜头 export/stage-<id>/ 原子升级至项目 production/stages/<id>/。
 *
 * 约束：
 * - 上限 10 MB，拒收任何符号链接与特殊文件；
 * - 强制校验 stage.json 契约、入口 ESM 文件与 README.md；
 * - 若 production/stage-plan.json 已规划该舞台，仅允许指定的 source_scene 登记；
 * - 已有同名舞台且内容不同时须传 replace: true，先写入临时目录再原子换位，失败自动回滚。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { scan } from '../determinism';
import { listStageFiles, StagesDir, stageDir, stageExportRel, validateStageDirectory, verifyStageId } from './contract';
import { loadStagePlan } from './plan';

export interface PromoteStageResult {
  id: string;
  dir: string;
  entry: string;
  files: number;
  bytes: number;
  replaced: boolean;
  unchanged: boolean;
  sha256: string;
}

function digestStageFiles(dir: string, files: readonly string[]): string {
  const hash = crypto.createHash('sha256');
  for (const rel of files) {
    hash.update(rel + '\0');
    hash.update(fs.readFileSync(path.join(dir, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function sameStageTree(source: string, files: readonly string[], target: string): boolean {
  let existing: string[];
  try {
    existing = listStageFiles(target);
  } catch {
    return false;
  }
  if (existing.join('\n') !== files.join('\n')) return false;
  return files.every((rel) => fs.readFileSync(path.join(source, rel)).equals(fs.readFileSync(path.join(target, rel))));
}

/**
 * 将 sceneDir/<from>（缺省 export/stage-<stageId>/）原子升级至 root/production/stages/<stageId>/。
 */
export function promoteStage(
  root: string,
  sceneDir: string,
  stageId: string,
  from = '',
  replace = false,
): PromoteStageResult {
  verifyStageId(stageId);
  const realRoot = fs.realpathSync(root);
  const realScene = fs.realpathSync(sceneDir);

  const assignment = loadStagePlan(realRoot).find((row) => row.id === stageId);
  if (assignment) {
    const expectedScene = path.join(realRoot, 'scenes', assignment.source_scene);
    const realExpected = fs.existsSync(expectedScene) ? fs.realpathSync(expectedScene) : expectedScene;
    if (realScene !== realExpected) {
      throw new Error(`共享舞台 ${stageId} 只能由计划指定的主镜头 ${assignment.source_scene} 登记`);
    }
  }

  const defaultRel = stageExportRel(stageId);
  const source = path.resolve(realScene, from || defaultRel);
  const sourceStat = fs.lstatSync(source, { throwIfNoEntry: false });
  if (!sourceStat) throw new Error(`找不到要登记的共享舞台目录：${source}`);
  if (sourceStat.isSymbolicLink()) throw new Error(`共享舞台源目录不能是符号链接：${source}`);
  const realSource = fs.realpathSync(source);
  const relToScene = path.relative(realScene, realSource);
  if (relToScene === '' || relToScene.startsWith('..') || path.isAbsolute(relToScene)) {
    throw new Error(`共享舞台目录必须在镜头目录内：${source}`);
  }

  const { contract, files, bytes } = validateStageDirectory(realSource, stageId);

  // 若主镜头存在 HTML 合成入口且使用默认导出目录，校验主镜头自身实际引用了该导出入口。
  const normalizedRel = relToScene.split(path.sep).join('/');
  if (assignment && normalizedRel === defaultRel) {
    const scanned = scan(realScene);
    const prefix = `${defaultRel}/`;
    if (scanned.entries.length > 0 && !scanned.files.some((file) => file.startsWith(prefix))) {
      throw new Error(`主镜头须从 ${prefix} 实际导入共享舞台入口，再执行 stage_promote("${stageId}")`);
    }
  }

  const target = stageDir(realRoot, stageId);
  let walk = realRoot;
  for (const part of path.relative(realRoot, target).split(path.sep)) {
    walk = path.join(walk, part);
    if (fs.lstatSync(walk, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`共享舞台目标路径不能经过符号链接：${walk}`);
    }
  }

  const sha256 = digestStageFiles(realSource, files);
  const existed = fs.existsSync(target);
  const relTarget = `${StagesDir}/${stageId}`;
  if (existed && sameStageTree(realSource, files, target)) {
    return {
      id: stageId,
      dir: relTarget,
      entry: contract.entry,
      files: files.length,
      bytes,
      replaced: false,
      unchanged: true,
      sha256,
    };
  }
  if (existed && !replace) {
    throw new Error(
      `共享舞台 ${stageId} 已登记且内容不同；替换会使所有消费该舞台的机位镜头标为 Stale，确认替换请传 "replace": true`,
    );
  }

  const staging = `${target}.onset-tmp-${process.pid}-${Date.now()}`;
  const backup = `${target}.onset-old-${process.pid}-${Date.now()}`;
  fs.rmSync(staging, { recursive: true, force: true });
  try {
    for (const rel of files) {
      const dest = path.join(staging, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(realSource, rel), dest);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (existed) fs.renameSync(target, backup);
    try {
      fs.renameSync(staging, target);
    } catch (err) {
      if (existed && fs.existsSync(backup)) fs.renameSync(backup, target);
      throw err;
    }
    fs.rmSync(backup, { recursive: true, force: true });
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }

  return {
    id: stageId,
    dir: relTarget,
    entry: contract.entry,
    files: files.length,
    bytes,
    replaced: existed,
    unchanged: false,
    sha256,
  };
}
