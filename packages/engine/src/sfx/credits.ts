/**
 * 目标目录归属账本（<targetDir>/sfx-credits.json）管理与路径安全工具：
 * 每次 `onset sfx get` 写入音效时，记录许可证、来源 URL、作者与完整归属声明，
 * 严格防御目录与文件符号链接及文件名路径穿越。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import { type SfxCreditEntry, SfxCreditsFile, type SfxCreditsLedger } from './types';

function lstatIfPresent(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** 校验并确保目标输出目录不是符号链接。 */
export function assertSafeOutDir(outDir: string): string {
  const trimmed = outDir.trim();
  if (!trimmed || trimmed.includes('\0')) throw new Error('输出目录 out 不能为空或包含非法空字节');
  const resolved = path.resolve(trimmed);
  const st = lstatIfPresent(resolved);
  if (st) {
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`音效输出目录不允许是符号链接或非目录：${resolved}`);
    }
  } else {
    fs.mkdirSync(resolved, { recursive: true });
  }
  const creditsFile = path.join(resolved, SfxCreditsFile);
  const cst = lstatIfPresent(creditsFile);
  if (cst && (cst.isSymbolicLink() || !cst.isFile())) {
    throw new Error(`归属账本路径不允许是符号链接或非普通文件：${creditsFile}`);
  }
  return resolved;
}

/** 校验目标文件名安全落在 outDir 内且不越界、非符号链接。 */
export function resolveSafeOutFile(outDir: string, fileName: string): string {
  if (
    !fileName ||
    fileName.includes('\0') ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('..')
  ) {
    throw new Error(`非法目标文件名（禁止路径分隔符或 ..）：${fileName}`);
  }
  const abs = path.resolve(outDir, fileName);
  const rel = path.relative(outDir, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`目标文件路径越出输出目录：${fileName}`);
  }
  const st = lstatIfPresent(abs);
  if (st && (st.isSymbolicLink() || !st.isFile())) {
    throw new Error(`目标音频路径不允许是符号链接或目录：${abs}`);
  }
  return abs;
}

/** 清洗音效文件名前缀并拒绝任何路径穿越字符。 */
export function safeSfxSlug(raw: string): string {
  if (raw.includes('\0') || raw.includes('..') || raw.includes('/') || raw.includes('\\')) {
    throw new Error(`非法音效文件名前缀（禁止路径穿越字符）：${raw}`);
  }
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'sfx';
}

export function sfxCreditsPath(outDir: string): string {
  return path.join(path.resolve(outDir), SfxCreditsFile);
}

/** 读取 <outDir>/sfx-credits.json；尚不存在时返回空账本。 */
export function readSfxCredits(outDir: string): SfxCreditsLedger {
  const dir = assertSafeOutDir(outDir);
  const file = path.join(dir, SfxCreditsFile);
  if (!fs.existsSync(file)) return { version: 1, entries: [] };
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SfxCreditsLedger>;
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return { version: 1, entries: [...entries].sort((a, b) => compareBytes(a.id, b.id)) };
}

/** 合并并原子写出 <outDir>/sfx-credits.json。 */
export function upsertSfxCredits(outDir: string, incoming: readonly SfxCreditEntry[]): string {
  const dir = assertSafeOutDir(outDir);
  const current = readSfxCredits(dir);
  const byId = new Map<string, SfxCreditEntry>();
  for (const entry of current.entries) byId.set(entry.id, entry);
  for (const entry of incoming) byId.set(entry.id, entry);
  const ledger: SfxCreditsLedger = {
    version: 1,
    entries: [...byId.values()].sort((a, b) => compareBytes(a.id, b.id)),
  };
  const file = path.join(dir, SfxCreditsFile);
  atomicWrite(file, `${marshalIndent(ledger, '  ', false)}\n`, 0o644);
  return file;
}
