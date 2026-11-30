import fs from 'node:fs';
import path from 'node:path';
import type { SplitReuseStrategy } from './types';

/**
 * 零符号链接的文件复用：
 * 1. 先解析源路径（如遇 symlink 自动穿透到真实普通文件，目标目录绝不产生任何 symlink）；
 * 2. clone_or_hardlink 模式下优先用 APFS Copy-on-Write（COPYFILE_FICLONE_FORCE，0 额外空间且写时自动隔离），
 *    不可用时对大只读产物允许同盘硬链（allowHardlink=true），最后回退普通拷贝。
 */
export function cloneOrLinkFile(
  src: string,
  dst: string,
  opts: { strategy?: SplitReuseStrategy; allowHardlink?: boolean } = {},
): void {
  const realSrc = fs.realpathSync(src);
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
}

/** 递归克隆目录树：展开所有 symlink 为真实文件副本，保证目标目录内 0 symlink。 */
export function cloneTreeNoSymlinks(srcDir: string, dstDir: string, opts: CloneTreeOptions = {}): void {
  if (!fs.existsSync(srcDir)) return;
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
      // 跳过悬空符号链接，避免拷贝崩溃。
      continue;
    }
    if (stat.isDirectory()) {
      cloneTreeNoSymlinks(src, dst, opts);
    } else if (stat.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      cloneOrLinkFile(src, dst, {
        strategy: opts.strategy,
        allowHardlink: opts.allowHardlinkExt?.has(ext) ?? false,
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
