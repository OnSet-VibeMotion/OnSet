import fs from 'node:fs';
import path from 'node:path';
import type { SplitReuseStrategy } from './types';

function isWithinAnyRoot(targetReal: string, allowedRoots: readonly string[]): boolean {
  for (const root of allowedRoots) {
    const rootReal = fs.realpathSync(root);
    const rel = path.relative(rootReal, targetReal);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
  }
  return false;
}

/**
 * 解析并验证目标路径不与给定参考目录重叠（相同、位于其内、或包含参考目录）。
 * 先沿已有祖先解析 realpath，再拼回尚未创建的尾部路径段，彻底防范符号链接与目录联接绕过。
 */
export function resolvePathWithExistingAncestors(candidate: string): string {
  const abs = path.resolve(candidate);
  const tail: string[] = [];
  let cur = abs;
  while (true) {
    try {
      const real = fs.realpathSync(cur);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function pathsOverlap(pathA: string, pathB: string): boolean {
  const a = resolvePathWithExistingAncestors(pathA);
  const b = resolvePathWithExistingAncestors(pathB);
  const relAB = path.relative(a, b);
  const relBA = path.relative(b, a);
  const aContainsB = relAB === '' || (!relAB.startsWith('..') && !path.isAbsolute(relAB));
  const bContainsA = relBA === '' || (!relBA.startsWith('..') && !path.isAbsolute(relBA));
  return aContainsB || bContainsA;
}

/**
 * 零符号链接的文件复用：
 * 1. 解析源路径并校验允许根目录（防止越界 symlink 把外部文件实体化）；
 * 2. clone_or_hardlink 模式下优先用 APFS Copy-on-Write（COPYFILE_FICLONE_FORCE，0 额外空间且写时自动隔离），
 *    仅在 allowHardlink=true（明确只读且不改 mtime 的场景）回退硬链，最后回退普通拷贝。
 */
export function cloneOrLinkFile(
  src: string,
  dst: string,
  opts: { strategy?: SplitReuseStrategy; allowHardlink?: boolean; allowedRoots?: readonly string[] } = {},
): void {
  const realSrc = fs.realpathSync(src);
  if (opts.allowedRoots && opts.allowedRoots.length > 0 && !isWithinAnyRoot(realSrc, opts.allowedRoots)) {
    throw new Error(`拒绝复制越界符号链接指向的外部文件：${src}`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const strategy = opts.strategy ?? 'clone_or_hardlink';
  if (strategy === 'clone_or_hardlink') {
    try {
      fs.copyFileSync(realSrc, dst, fs.constants.COPYFILE_FICLONE_FORCE);
      return;
    } catch {
      /* non-APFS or cross-device */
    }
    if (opts.allowHardlink) {
      try {
        if (fs.existsSync(dst)) fs.rmSync(dst, { force: true });
        fs.linkSync(realSrc, dst);
        return;
      } catch {
        /* cross-device or unsupported */
      }
    }
  }
  fs.copyFileSync(realSrc, dst);
}

export interface CloneTreeOptions {
  strategy?: SplitReuseStrategy;
  allowHardlinkExt?: ReadonlySet<string>;
  skipNames?: ReadonlySet<string>;
  skipSuffixes?: readonly string[];
  allowedRoots?: readonly string[];
}

/** 递归克隆目录树：展开所有允许范围内的 symlink 为真实文件副本，防目录循环与越界，保证目标目录 0 symlink。 */
export function cloneTreeNoSymlinks(
  srcDir: string,
  dstDir: string,
  opts: CloneTreeOptions = {},
  ancestors: ReadonlySet<string> = new Set(),
): void {
  if (!fs.existsSync(srcDir)) return;
  const realDir = fs.realpathSync(srcDir);
  if (opts.allowedRoots && opts.allowedRoots.length > 0 && !isWithinAnyRoot(realDir, opts.allowedRoots)) {
    throw new Error(`拒绝展开越界符号链接目录：${srcDir}`);
  }
  if (ancestors.has(realDir)) {
    throw new Error(`检测到目录符号链接循环，已中止展开：${srcDir}`);
  }
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(realDir);

  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (opts.skipNames?.has(entry.name)) continue;
    if (opts.skipSuffixes?.some((suf) => entry.name.endsWith(suf))) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(src);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      cloneTreeNoSymlinks(src, dst, opts, nextAncestors);
    } else if (stat.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      cloneOrLinkFile(src, dst, {
        strategy: opts.strategy,
        allowHardlink: opts.allowHardlinkExt?.has(ext) ?? false,
        allowedRoots: opts.allowedRoots,
      });
    }
  }
}

/** 校验目录下是否存在任何符号链接（供单测与形态 B 自检使用）。 */
export function findSymlinks(rootDir: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) {
        found.push(path.relative(rootDir, full));
      } else if (lst.isDirectory()) {
        walk(full);
      }
    }
  };
  if (fs.existsSync(rootDir)) walk(rootDir);
  return found;
}
