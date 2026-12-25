import fs from 'node:fs';
import path from 'node:path';

/** Reject ambiguous paths before they reach Blender, Python, FFmpeg, or the filesystem. */
export function safePath(value: string, label: string): string {
  if (value.trim() === '') throw new Error(`${label} 不能为空`);
  if (value.includes('\0')) throw new Error(`${label} 不能包含 NUL 字节`);
  if (value.split(/[\\/]+/).includes('..')) throw new Error(`${label} 不能包含目录遍历（..）：${value}`);
  return value;
}

export function absolutePath(value: string, label: string, cwd = process.cwd()): string {
  return path.resolve(cwd, safePath(value, label));
}

export function existingFile(value: string, label: string, extension?: string): string {
  const resolved = absolutePath(value, label);
  if (extension && path.extname(resolved).toLowerCase() !== extension) {
    throw new Error(`${label} 必须是 ${extension} 文件：${value}`);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    throw new Error(`${label} 不存在或不可读：${resolved}`, { cause: err });
  }
  if (!stat.isFile()) throw new Error(`${label} 必须是文件：${resolved}`);
  return resolved;
}

export function outputPath(value: string, label: string, extension?: string): string {
  const resolved = absolutePath(value, label);
  if (extension && path.extname(resolved).toLowerCase() !== extension) {
    throw new Error(`${label} 必须是 ${extension} 文件：${value}`);
  }
  return resolved;
}

export function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** Containment is checked again after mkdir so an existing symlink cannot redirect writes. */
export function containedOutputDirectory(value: string, projectDir: string): string {
  const projectAbsolute = absolutePath(projectDir, '项目目录');
  const root = fs.realpathSync(projectAbsolute);
  const requested = absolutePath(value, '--to-scene');
  if (!inside(projectAbsolute, requested)) throw new Error(`--to-scene 必须位于项目目录内：${root}`);
  if (fs.existsSync(requested) && fs.lstatSync(requested).isSymbolicLink()) {
    throw new Error(`--to-scene 不能是符号链接：${requested}`);
  }
  fs.mkdirSync(requested, { recursive: true });
  const real = fs.realpathSync(requested);
  if (!inside(root, real)) throw new Error(`--to-scene 解析后越出项目目录：${requested}`);
  return real;
}

export interface SafeArea {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function parseSafeArea(value?: string | readonly number[]): SafeArea | undefined {
  if (value === undefined || value === '') return undefined;
  const parts = typeof value === 'string' ? value.split(',').map((part) => Number(part.trim())) : [...value];
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n >= 0.5)) {
    throw new Error('--safe-area 必须是 left,right,top,bottom 四个 0..0.499 的画幅比例');
  }
  const [left, right, top, bottom] = parts as [number, number, number, number];
  if (left + right >= 0.9 || top + bottom >= 0.9) throw new Error('--safe-area 保留区不能占满画幅');
  return { left, right, top, bottom };
}

export function safeAreaArgument(area: SafeArea): string {
  return [area.left, area.right, area.top, area.bottom].join(',');
}

export function parseResolution(value: string): { width: number; height: number } {
  const match = /^(\d+)[xX](\d+)$/.exec(value.trim());
  if (!match) throw new Error('--res 必须是 WxH，例如 1920x1080');
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 2 || height < 2 || width > 16384 || height > 16384) throw new Error('--res 尺寸必须在 2..16384 之间');
  return { width, height };
}

/** Frame specifications are deliberately explicit so FFmpeg never guesses missing frames. */
export function parseFrames(spec: string): number[] {
  if (spec.trim() === '') throw new Error('--frames 不能为空');
  const frames = new Set<number>();
  for (const item of spec.split(',')) {
    const match = /^(\d+)(?:-(\d+)(?::(\d+))?)?$/.exec(item.trim());
    if (!match) throw new Error(`--frames 片段无效：${item}（支持 12、1-30、1-30:2）`);
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    const step = Number(match[3] ?? 1);
    if (start < 1 || end < start || step < 1 || end - start > 1_000_000) {
      throw new Error(`--frames 片段超出范围：${item}`);
    }
    for (let frame = start; frame <= end; frame += step) frames.add(frame);
    if (frames.size > 100_000) throw new Error('--frames 最多展开 100000 帧');
  }
  return [...frames].sort((a, b) => a - b);
}
