/**
 * 纯 Node 跨平台二进制归档解压与原子落盘（.gz 与 .zip），不依赖外部 tar/PowerShell 差异。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DefaultZipLimits, readZip, type ZipLimits } from '../projectzip';

export interface ZipBinaryTarget {
  /** 目标文件名（不含目录，如 ffmpeg.exe / uv.exe）。 */
  name: string;
  /** 缺省 true；设为 false 时归档中不存在该文件则跳过。 */
  required?: boolean;
}

/** Windows 二进制补全 .exe 扩展名；其他平台保持原名。 */
export function binaryFileName(name: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32' && !name.toLowerCase().endsWith('.exe')) return `${name}.exe`;
  return name;
}

/** 原子写出可执行二进制：先写同目录临时文件、Unix 赋可执行权限、再 rename 到位，异常时清掉临时文件。 */
export function writeBinaryAtomic(target: string, content: Buffer, platform: NodeJS.Platform = process.platform): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode: 0o755 });
    if (platform !== 'win32') fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, target);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** 解压单个 .gz 压缩二进制并原子写入目标路径，返回解压后字节数。 */
export function extractGzipBinary(
  archivePath: string,
  targetPath: string,
  platform: NodeJS.Platform = process.platform,
): { bytes: number; phase: 'done' } {
  let phase = 'read_archive';
  try {
    const compressed = fs.readFileSync(archivePath);
    phase = 'gunzip';
    const uncompressed = zlib.gunzipSync(compressed);
    phase = 'write_atomic';
    writeBinaryAtomic(targetPath, uncompressed, platform);
    return { bytes: uncompressed.length, phase: 'done' };
  } catch (err) {
    const wrapped = new Error(
      `解压或安装 ${path.basename(targetPath)} 失败（阶段 ${phase}）：${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    ) as Error & { phase?: string };
    wrapped.phase = phase;
    throw wrapped;
  }
}

/**
 * 纯 Node 解析 ZIP（复用 projectzip 的严格校验：CRC32、拒绝目录穿越与符号链接）并按文件名提取目标二进制。
 * 同时兼容根目录平铺（如 uv.exe）与嵌套目录（如 ffmpeg-7.1.1-essentials_build/bin/ffmpeg.exe）。
 * 所有必需文件均命中后才开始原子落盘，避免留下半成品。
 */
export function extractBinariesFromZip(
  archivePath: string,
  targets: readonly ZipBinaryTarget[],
  destDir: string,
  options: { platform?: NodeJS.Platform; limits?: ZipLimits } = {},
): Record<string, string> {
  const platform = options.platform ?? process.platform;
  const raw = fs.readFileSync(archivePath);
  const entries = readZip(raw, options.limits ?? DefaultZipLimits);

  // 按 POSIX basename（小写）建立索引；若同名文件同时在 bin/ 和别处出现，优先 bin/ 下且路径更短的条目。
  const byBase = new Map<string, { entryPath: string; data: Buffer }>();
  for (const [entryPath, data] of entries) {
    const base = path.posix.basename(entryPath).toLowerCase();
    const prev = byBase.get(base);
    if (!prev || preferZipEntry(entryPath, prev.entryPath)) {
      byBase.set(base, { entryPath, data });
    }
  }

  const matched: Array<{ name: string; data: Buffer }> = [];
  for (const target of targets) {
    const hit = byBase.get(target.name.toLowerCase());
    if (!hit) {
      if (target.required !== false) {
        throw new Error(`ZIP 归档里缺少必需文件 ${target.name}：包结构可能已变`);
      }
      continue;
    }
    matched.push({ name: target.name, data: hit.data });
  }

  fs.mkdirSync(destDir, { recursive: true });
  const written: Record<string, string> = {};
  for (const item of matched) {
    const targetPath = path.join(destDir, item.name);
    writeBinaryAtomic(targetPath, item.data, platform);
    written[item.name] = targetPath;
  }
  return written;
}

function preferZipEntry(candidate: string, current: string): boolean {
  const candInBin = /(?:^|\/)bin\/[^/]+$/i.test(candidate);
  const currInBin = /(?:^|\/)bin\/[^/]+$/i.test(current);
  if (candInBin !== currInBin) return candInBin;
  return candidate.length < current.length;
}
