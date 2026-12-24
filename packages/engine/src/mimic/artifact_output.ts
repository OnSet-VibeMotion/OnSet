import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** Create an owned, non-symlink output directory without overwriting unrelated user files. */
export function prepareMimicArtifacts(
  input: string,
  requested: string | undefined,
  suffix: string,
  kind: string,
): string {
  const resolvedInput = fs.realpathSync(path.resolve(input));
  const out = path.resolve(requested ?? `${resolvedInput}${suffix}`);
  if (fs.existsSync(out)) {
    const stat = fs.lstatSync(out);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`mimic 输出目录不能是符号链接或文件：${out}`);
  } else {
    fs.mkdirSync(out, { recursive: true });
  }
  const real = fs.realpathSync(out);
  if (fs.statSync(resolvedInput).isFile() && inside(real, resolvedInput))
    throw new Error(`mimic 输出目录不能包含输入文件：${real}`);
  const marker = path.join(real, '.onset-mimic-artifacts.json');
  let owned = false;
  try {
    const value = JSON.parse(fs.readFileSync(marker, 'utf8')) as { schema_version?: unknown; kind?: unknown };
    owned = value.schema_version === 1 && value.kind === kind;
  } catch {
    owned = false;
  }
  if (fs.readdirSync(real).length > 0 && !owned) throw new Error(`拒绝使用非空且不是 ${kind} 拥有的输出目录：${real}`);
  if (!owned) atomicWrite(marker, `${marshalIndent({ schema_version: 1, kind })}\n`, 0o644);
  return real;
}

export function assertArtifactTarget(outDir: string, filename: string): string {
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(filename)) throw new Error(`不安全的产物文件名：${filename}`);
  const target = path.join(outDir, filename);
  if (!inside(outDir, target)) throw new Error(`产物路径越界：${filename}`);
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`产物文件不能是符号链接：${target}`);
  return target;
}
