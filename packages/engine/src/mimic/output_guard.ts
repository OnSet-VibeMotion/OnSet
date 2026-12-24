import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';

export const ProbeMarkerFile = '.onset-mimic-probe.json';
const ProbeMarkerKind = 'onset-mimic-probe';

function contains(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function assertInputOutside(outDir: string, video: string): void {
  if (contains(outDir, video)) throw new Error(`probe 输出目录不能包含输入视频：${outDir}`);
}

function hasValidMarker(outDir: string): boolean {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(outDir, ProbeMarkerFile), 'utf8')) as {
      schema_version?: unknown;
      kind?: unknown;
    };
    return raw.schema_version === 1 && raw.kind === ProbeMarkerKind;
  } catch {
    return false;
  }
}

function realOutputDirectory(requested: string): string {
  const resolved = path.resolve(requested);
  if (fs.existsSync(resolved)) {
    if (fs.lstatSync(resolved).isSymbolicLink() || !fs.statSync(resolved).isDirectory())
      throw new Error(`probe 输出目录不能是符号链接或文件：${resolved}`);
  } else {
    fs.mkdirSync(resolved, { recursive: true });
  }
  return fs.realpathSync(resolved);
}

export function prepareProbeOutput(video: string, requested?: string): string {
  const outDir = realOutputDirectory(requested ?? `${video}.mimic`);
  assertInputOutside(outDir, video);
  const entries = fs.readdirSync(outDir);
  if (entries.length > 0 && !hasValidMarker(outDir)) {
    throw new Error(`拒绝使用非空且不是 onset mimic probe 拥有的输出目录：${outDir}`);
  }
  if (!hasValidMarker(outDir)) {
    atomicWrite(
      path.join(outDir, ProbeMarkerFile),
      marshalIndent({ schema_version: 1, kind: ProbeMarkerKind }) + '\n',
      0o644,
    );
  }
  return outDir;
}

export function assertOwnedProbeOutput(outDir: string, video: string): void {
  const real = fs.realpathSync(outDir);
  assertInputOutside(real, video);
  if (!hasValidMarker(real)) throw new Error(`probe 输出目录缺少有效的 ownership 标记：${real}`);
}
