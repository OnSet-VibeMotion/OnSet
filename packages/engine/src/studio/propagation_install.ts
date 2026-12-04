import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, ProjectSkippedDirs } from '../fsutil';
import { compareBytes, marshal, marshalIndent } from '../gojson';
import * as assets from '../renderassets';
import * as scene from '../scene';
import { relative } from './propagation_store';

interface BackupFile {
  path: string;
  existed: boolean;
}

interface Journal {
  guarded: true;
  files: BackupFile[];
  archive: string;
}

function copy(source: string, destination: string): void {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { preserveTimestamps: true, verbatimSymlinks: true });
}

/** Leaf symlinks are managed resources. Parent links could redirect project writes and are never followed. */
function destinationFor(root: string, rel: string): string {
  const destination = path.resolve(root, rel);
  if (!relative(root, destination) || !destination.startsWith(root + path.sep)) throw new Error('候选文件路径越界');
  let dir = path.dirname(destination);
  while (dir !== root) {
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) throw new Error(`镜头目录不可写入：${dir}`);
    dir = path.dirname(dir);
  }
  return destination;
}

function replaceFile(source: string, destination: string, updated = false): void {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const staging = fs.mkdtempSync(path.join(path.dirname(destination), '.onset-adopt-'));
  try {
    const file = path.join(staging, 'file');
    copy(source, file);
    // 制作路线用正式镜头的更新时间识别拼接产物已过期。
    if (updated) fs.utimesSync(file, new Date(), new Date());
    fs.renameSync(file, destination);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function renderedFiles(candidate: scene.Scene, target: scene.Scene): Map<string, string> {
  const managed = new Set(assets.paths(candidate.directory));
  const excluded = new Set([
    'frame.md',
    'scene.json',
    scene.RecordFile,
    ...scene.inputFiles(target).map((p) => p.split(path.sep).join('/')),
  ]);
  const folders = scene.blockExtraInputDirs(candidate).map((p) => p.split(path.sep).join('/'));
  if (folders.some((f) => path.isAbsolute(f) || f === '..' || f.startsWith('../'))) throw new Error('候选输入目录越界');
  const files = new Map<string, string>();
  for (const file of managed) {
    if (excluded.has(file)) throw new Error(`渲染资源与镜头输入相冲突：${file}`);
    files.set(file, path.join(candidate.directory, file));
  }
  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareBytes(a.name, b.name));
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      const rel = relative(candidate.directory, file);
      if (
        entry.name.startsWith('.') ||
        ProjectSkippedDirs.has(entry.name) ||
        folders.includes(rel) ||
        excluded.has(rel) ||
        files.has(rel) ||
        /^(?:render|design)-/.test(entry.name)
      )
        continue;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) files.set(rel, file);
      else throw new Error(`候选包含无法安全换入的链接或特殊文件：${rel}`);
    }
  };
  walk(candidate.directory);
  return files;
}

export function propagationArtifactDigest(candidate: scene.Scene, target = candidate): string {
  const hash = createHash('sha256');
  const output = relative(candidate.directory, scene.outputPath(candidate));
  const files = renderedFiles(candidate, target);
  files.delete(output);
  for (const name of [...files.keys()].sort(compareBytes)) {
    const data = fs.readFileSync(files.get(name)!);
    hash.update(`${name}\0${data.length}\0`).update(data);
  }
  return hash.digest('hex');
}

function guardOwner(target: scene.Scene): string {
  try {
    return fs.readFileSync(path.join(target.directory, scene.PendingAdoptionFile), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return '';
  }
}

export function recoverPropagationInstall(target: scene.Scene, work: string, committed = false): void {
  const file = path.join(work, 'install.json');
  const guard = path.join(target.directory, scene.PendingAdoptionFile);
  const owner = guardOwner(target);
  const ownsGuard = owner === relative(target.directory, work);
  if (!fs.existsSync(file)) {
    if (ownsGuard) throw new Error('候选换入缺少恢复日志，保留正式镜头待检查');
    return;
  }
  const journal = JSON.parse(fs.readFileSync(file, 'utf8')) as Journal;
  if (!journal.guarded) throw new Error('旧候选换入日志无法核实正式镜头状态，已保留备份');
  if (owner && !ownsGuard) throw new Error('正式镜头有另一份待恢复的候选换入');
  if (!ownsGuard || committed) {
    if (ownsGuard) fs.unlinkSync(guard);
    fs.unlinkSync(file);
    return;
  }
  for (const entry of journal.files) {
    const destination = destinationFor(target.directory, entry.path);
    if (entry.existed) replaceFile(path.join(work, 'backup', entry.path), destination);
    else fs.rmSync(destination, { force: true });
  }
  if (journal.archive && /^attempt-[0-9]+$/.test(journal.archive)) {
    fs.rmSync(destinationFor(target.directory, path.join('attempts', journal.archive)), {
      recursive: true,
      force: true,
    });
  }
  fs.unlinkSync(guard);
  fs.unlinkSync(file);
}

/** Journal the original files before using the normal attempt archive. Keep the original video live until its atomic replacement. */
export function installPropagation(
  target: scene.Scene,
  candidate: scene.Scene,
  work: string,
  inputs: () => scene.Inputs,
  commit: () => void,
): void {
  recoverPropagationInstall(target, work);
  if (guardOwner(target)) throw new Error('正式镜头有另一份待恢复的候选换入');
  const staging = fs.mkdtempSync(path.join(work, 'install-'));
  try {
    const files = renderedFiles(candidate, target);
    const managed = assets.paths(candidate.directory);
    if (
      managed.length &&
      marshal(assets.inputs(candidate.directory, [])) !== marshal(assets.inputs(target.directory, []))
    ) {
      assets.freeze(candidate.directory, staging);
      for (const file of [...managed, assets.ManifestFile]) files.set(file, path.join(staging, file));
    } else {
      for (const file of managed) files.delete(file);
    }
    const output = relative(target.directory, scene.outputPath(target));
    const next = files.get(output);
    if (!next) throw new Error('候选缺少要换入的正式视频');
    files.delete(output);
    const logs = [
      scene.attemptLog(target),
      scene.streamLog(target),
      scene.stderrLog(target),
      scene.userLog(target),
    ].map((file) => relative(target.directory, file));
    const backups = [...new Set([...files.keys(), ...logs, scene.RecordFile, output])].map((rel) => {
      const original = destinationFor(target.directory, rel);
      const st = fs.lstatSync(original, { throwIfNoEntry: false });
      if (st && !st.isFile() && !(st.isSymbolicLink() && assets.paths(target.directory).includes(rel))) {
        throw new Error(`正式镜头存在不能换入的文件：${rel}`);
      }
      if (st) copy(original, path.join(work, 'backup', rel));
      return { path: rel, existed: !!st };
    });
    const attempts = fs.lstatSync(path.join(target.directory, 'attempts'), { throwIfNoEntry: false });
    if (attempts && !attempts.isDirectory()) throw new Error('镜头归档目录不可写入');
    try {
      const archive = scene.archiveAttempt(target, true, (destination) => {
        const journal: Journal = { guarded: true, files: backups, archive: path.basename(destination) };
        atomicWrite(path.join(work, 'install.json'), marshalIndent(journal) + '\n');
        atomicWrite(path.join(target.directory, scene.PendingAdoptionFile), relative(target.directory, work));
      });
      if (
        !archive ||
        ![output, ...logs].every(
          (rel) =>
            !backups.find((f) => f.path === rel)?.existed || fs.existsSync(path.join(archive, path.basename(rel))),
        )
      )
        throw new Error('正式镜头归档未完成');
      copy(path.join(work, 'backup', scene.RecordFile), path.join(archive, scene.RecordFile));
      for (const [rel, source] of files) replaceFile(source, destinationFor(target.directory, rel));
      const verified = inputs();
      replaceFile(next, destinationFor(target.directory, output), true);
      scene.writeRecord(target, verified);
      commit();
    } catch (err) {
      recoverPropagationInstall(target, work);
      throw err;
    }
    // The saved adoption is the commit point. Its retained backup also preserves the original composition.
    try {
      recoverPropagationInstall(target, work, true);
    } catch {
      /* Adoptions with a saved decision are never rolled back. */
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
