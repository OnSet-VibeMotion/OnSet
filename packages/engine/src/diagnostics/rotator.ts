/**
 * 轻量、并发安全的滚动日志文件记录器（Rotating File Logger）。
 *
 * 使用同步文件 IO 保证单线程事件循环下的写入与轮转原子性，不依赖任何第三方日志库：
 * - 单文件达到 maxFileBytes（默认 5 MB）即滚动为 `<name>.1` .. `<name>.<maxFiles-1>`；
 * - 严格保留最多 maxFiles（默认 5）份，自动清理超额旧文件，绝不撑爆磁盘；
 * - 所有内容在落盘前统一经过 redactText 脱敏；
 * - 磁盘满或权限异常时静默降级，绝不反向导致主进程崩溃。
 */
import fs from 'node:fs';
import path from 'node:path';
import { REDACTED, redactText } from './redact';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  timestamp?: string;
  level: LogLevel;
  source: string;
  message: string;
  detail?: string;
}

export interface RotatingLoggerOptions {
  dir: string;
  filename?: string;
  maxFileBytes?: number;
  maxFiles?: number;
  redact?: (text: string) => string;
}

export const DefaultLogFilename = 'desktop.log';
export const DefaultMaxLogFileBytes = 5 * 1024 * 1024;
export const DefaultMaxLogFiles = 5;

const MaxSingleEntryBytes = 32 * 1024;

function sanitizeSingleLine(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const suffix = ' ...[truncated]';
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  let end = Math.min(text.length, budget);
  let slice = text.slice(0, end);
  while (end > 0 && Buffer.byteLength(slice, 'utf8') > budget) {
    end = Math.floor(end * 0.9);
    slice = text.slice(0, end);
  }
  return slice + suffix;
}

export class RotatingLogger {
  readonly dir: string;
  readonly filename: string;
  readonly maxFileBytes: number;
  readonly maxFiles: number;
  private readonly redact: (text: string) => string;
  private dirReady = false;

  constructor(opts: RotatingLoggerOptions) {
    this.dir = opts.dir;
    this.filename = opts.filename || DefaultLogFilename;
    this.maxFileBytes = Math.max(1024, opts.maxFileBytes ?? DefaultMaxLogFileBytes);
    this.maxFiles = Math.max(1, Math.trunc(opts.maxFiles ?? DefaultMaxLogFiles));
    this.redact = opts.redact ?? redactText;
  }

  /** 当前活跃日志文件路径。 */
  activePath(): string {
    return path.join(this.dir, this.filename);
  }

  /** 按编号返回轮转文件路径（0 为活跃文件，1..maxFiles-1 为归档）。 */
  rotatedPath(index: number): string {
    return index <= 0 ? this.activePath() : path.join(this.dir, `${this.filename}.${index}`);
  }

  /** 格式化并写入一条脱敏日志。写入异常时安全吞掉，避免影响业务主流程。 */
  write(entry: LogEntry): void {
    try {
      const line = this.formatEntry(entry);
      const lineBytes = Buffer.byteLength(line, 'utf8');
      this.ensureDir();
      this.rotateIfNeeded(lineBytes);
      fs.appendFileSync(this.activePath(), line, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // 磁盘满或目录只读时静默跳过，绝不抛出未捕获异常。
    }
  }

  info(source: string, message: string, detail?: string): void {
    this.write({ level: 'info', source, message, detail });
  }

  warn(source: string, message: string, detail?: string): void {
    this.write({ level: 'warn', source, message, detail });
  }

  error(source: string, message: string, detail?: string): void {
    this.write({ level: 'error', source, message, detail });
  }

  /** 列出当前日志目录中已存在的活跃及轮转文件（按当前 → 最旧排序）。 */
  listFiles(): string[] {
    const files: string[] = [];
    for (let i = 0; i < this.maxFiles; i++) {
      const candidate = this.rotatedPath(i);
      if (fs.existsSync(candidate)) files.push(candidate);
    }
    return files;
  }

  private ensureDir(): void {
    if (this.dirReady && fs.existsSync(this.dir)) return;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.dirReady = true;
  }

  private formatEntry(entry: LogEntry): string {
    const ts = entry.timestamp || new Date().toISOString();
    const level = entry.level.toUpperCase();
    const rawSource = this.redact(sanitizeSingleLine(entry.source || 'app')).replaceAll(REDACTED, 'REDACTED');
    const source = rawSource.replace(/[\r\n[\]]+/g, '_').slice(0, 64) || 'app';
    const msg = this.redact(sanitizeSingleLine(entry.message || '')).replace(/\n/g, '\\n');
    let body = `${ts} [${level}] [${source}] ${msg}`;
    if (entry.detail) {
      const redactedDetail = this.redact(sanitizeSingleLine(entry.detail)).trim();
      if (redactedDetail !== '') {
        const indented = redactedDetail
          .split('\n')
          .map((l) => `  ${l}`)
          .join('\n');
        body += `\n${indented}`;
      }
    }
    return `${truncateUtf8(body, MaxSingleEntryBytes)}\n`;
  }

  private rotateIfNeeded(incomingBytes: number): void {
    const active = this.activePath();
    let currentSize = 0;
    try {
      currentSize = fs.statSync(active).size;
    } catch {
      return;
    }
    if (currentSize === 0 || currentSize + incomingBytes <= this.maxFileBytes) return;

    if (this.maxFiles === 1) {
      try {
        fs.truncateSync(active, 0);
      } catch {
        fs.rmSync(active, { force: true });
      }
      return;
    }

    const oldest = this.rotatedPath(this.maxFiles - 1);
    if (fs.existsSync(oldest)) fs.rmSync(oldest, { force: true });

    for (let i = this.maxFiles - 2; i >= 1; i--) {
      const src = this.rotatedPath(i);
      const dst = this.rotatedPath(i + 1);
      if (fs.existsSync(src)) fs.renameSync(src, dst);
    }
    fs.renameSync(active, this.rotatedPath(1));
    this.pruneExtras();
  }

  private pruneExtras(): void {
    try {
      const prefix = `${this.filename}.`;
      for (const name of fs.readdirSync(this.dir)) {
        if (!name.startsWith(prefix)) continue;
        const suffix = name.slice(prefix.length);
        if (!/^\d+$/.test(suffix)) continue;
        const idx = Number(suffix);
        if (idx >= this.maxFiles) fs.rmSync(path.join(this.dir, name), { force: true });
      }
    } catch {
      // 忽略清理异常。
    }
  }
}
