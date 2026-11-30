/**
 * 共享舞台目录的文件系统安全校验与确定性目录哈希（无符号链接、防路径逃逸、10 MB 上限）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MaxStageBytes, parseStageContract, type StageContract, StageContractFile, StageReadmeFile } from './contract';

/** 递归列出舞台目录内的普通文件（跳过点开头，拒收符号链接与其他特殊文件）。 */
export function listStageFiles(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(path.join(dir, prefix)).sort()) {
    if (name.startsWith('.')) continue;
    const rel = prefix ? `${prefix}/${name}` : name;
    const info = fs.lstatSync(path.join(dir, rel));
    if (info.isSymbolicLink()) throw new Error(`共享舞台里不能包含符号链接：${rel}`);
    if (info.isDirectory()) out.push(...listStageFiles(dir, rel));
    else if (info.isFile()) out.push(rel);
    else throw new Error(`共享舞台里只能包含普通文件：${rel}`);
  }
  return out;
}

/** 计算舞台目录全部普通文件的确定性 SHA-256 摘要（与 promoteStage 同源）。 */
export function stageTreeSha256(dir: string, files?: readonly string[]): string {
  const list = files ?? listStageFiles(dir);
  const hash = crypto.createHash('sha256');
  for (const rel of list) {
    hash.update(rel + '\0');
    hash.update(fs.readFileSync(path.join(dir, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function assertContainedRegularFile(rootDir: string, relPosix: string, label: string): string {
  const realRoot = fs.realpathSync(rootDir);
  let walk = realRoot;
  for (const seg of relPosix.split('/')) {
    walk = path.join(walk, seg);
    const info = fs.lstatSync(walk, { throwIfNoEntry: false });
    if (!info) throw new Error(`共享舞台缺少 ${label}：${walk}`);
    if (info.isSymbolicLink()) throw new Error(`共享舞台路径不能包含符号链接（${label}）：${walk}`);
  }
  const info = fs.lstatSync(walk);
  if (!info.isFile()) throw new Error(`${label} 必须是普通文件：${walk}`);
  const realFile = fs.realpathSync(walk);
  const rel = path.relative(realRoot, realFile);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`共享舞台路径越界（${label}）：${walk}`);
  }
  return realFile;
}

/** 读取并校验舞台目录的 stage.json 与入口文件存在性（含父目录与中间段符号链接防护）。 */
export function loadStageContract(stageDirectory: string, expectedId?: string): StageContract {
  const dirInfo = fs.lstatSync(stageDirectory, { throwIfNoEntry: false });
  if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    throw new Error(`共享舞台目录不存在或为符号链接：${stageDirectory}`);
  }
  const contractFile = assertContainedRegularFile(stageDirectory, StageContractFile, StageContractFile);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(contractFile, 'utf8'));
  } catch (err) {
    throw new Error(`解析 ${StageContractFile} 失败：${(err as Error).message}`, { cause: err });
  }
  const contract = parseStageContract(raw, expectedId);
  assertContainedRegularFile(stageDirectory, contract.entry, `入口文件 ${contract.entry}`);
  return contract;
}

/** 完整校验舞台目录（普通文件、无符号链接、stage.json、README.md、入口 JS 与 10MB 上限）。 */
export function validateStageDirectory(
  stageDirectory: string,
  expectedId?: string,
): { contract: StageContract; files: string[]; bytes: number } {
  const stat = fs.lstatSync(stageDirectory, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`共享舞台必须是一个普通目录：${stageDirectory}`);
  }
  const files = listStageFiles(stageDirectory);
  if (!files.includes(StageContractFile)) {
    throw new Error(`共享舞台目录缺少 ${StageContractFile}：${stageDirectory}`);
  }
  if (!files.includes(StageReadmeFile)) {
    throw new Error(`共享舞台目录缺少 ${StageReadmeFile}：${stageDirectory}`);
  }
  const contract = loadStageContract(stageDirectory, expectedId);
  if (!files.includes(contract.entry)) {
    throw new Error(`共享舞台入口 ${contract.entry} 不在目录普通文件清单中：${stageDirectory}`);
  }
  let bytes = 0;
  for (const rel of files) bytes += fs.statSync(path.join(stageDirectory, rel)).size;
  if (bytes > MaxStageBytes) {
    throw new Error(`共享舞台体积超限（${bytes} 字节，上限 ${MaxStageBytes} 字节）：请将大模型或贴图精简后再登记`);
  }
  return { contract, files, bytes };
}
