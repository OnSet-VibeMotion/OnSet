/**
 * 诊断采集的文件安全过滤、二进制嗅探、尾部安全读取与日志目录探测。
 *
 * 严格遵循安全边界：
 * - 绝不采集原始 .env、services.json、私钥或凭据文件；
 * - 绝不采集视频/音频/图片/字体/二进制/node_modules/.git；
 * - 绝不跟随符号链接；
 * - 超长日志文件按尾部读取，全部内容经过 redactText / redactConfText 脱敏。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as envutil from '../envutil';
import * as prereqs from '../prereqs';
import { redactConfText, redactText } from './redact';

export const DefaultMaxTotalBytes = 20 * 1024 * 1024;
export const DefaultMaxFileBytes = 2 * 1024 * 1024;

const ForbiddenExactNames = new Set([
  '.env',
  'services.json',
  'credentials.json',
  'auth.json',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  '.npmrc',
  '.netrc',
]);

const ForbiddenSecretExt = new Set(['.env', '.pem', '.key', '.p12', '.pfx', '.jks']);

const BinaryOrMediaExt = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.webm',
  '.avi',
  '.m4v',
  '.wav',
  '.mp3',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.flac',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.ico',
  '.tiff',
  '.tif',
  '.psd',
  '.pdf',
  '.wasm',
  '.node',
  '.dll',
  '.so',
  '.dylib',
  '.exe',
  '.dmg',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.7z',
  '.rar',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
  '.bin',
  '.dat',
  '.sqlite',
  '.db',
  '.asar',
]);

export const SkippedDirNames = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'out',
  'release',
  'blobs',
  'uploads',
  '.thumbs',
  'Cache',
  'GPUCache',
  'Code Cache',
  'Local Storage',
  'IndexedDB',
  'Session Storage',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
]);

/** 判断文件名是否属于严禁原样打包的敏感凭据文件。 */
export function isForbiddenSecretFile(filename: string): boolean {
  const base = path.basename(filename).toLowerCase();
  if (ForbiddenExactNames.has(base)) return true;
  if (base.startsWith('.env.') || base.endsWith('.env')) return true;
  return ForbiddenSecretExt.has(path.extname(base));
}

/** 判断文件名是否属于应跳过的二进制或大体积媒体文件。 */
export function isBinaryOrMediaFile(filename: string): boolean {
  return BinaryOrMediaExt.has(path.extname(filename).toLowerCase());
}

/** 嗅探前 4 KB 是否包含 NUL 字节，拦截无扩展名或伪装成文本的二进制文件。 */
export function isLikelyBinary(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export interface TailReadResult {
  text: string;
  originalBytes: number;
  truncated: boolean;
  skippedReason?: 'missing' | 'symlink' | 'binary' | 'forbidden' | 'error';
}

/** 安全读取文件文本（超限时仅读尾部 maxBytes 字节并加截断头），默认执行敏感信息脱敏。 */
export function readSafeTextFile(filePath: string, maxBytes: number, mode: 'text' | 'conf' = 'text'): TailReadResult {
  if (isForbiddenSecretFile(filePath)) {
    return { text: '', originalBytes: 0, truncated: false, skippedReason: 'forbidden' };
  }
  if (isBinaryOrMediaFile(filePath)) {
    return { text: '', originalBytes: 0, truncated: false, skippedReason: 'binary' };
  }
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return { text: '', originalBytes: 0, truncated: false, skippedReason: 'missing' };
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { text: '', originalBytes: 0, truncated: false, skippedReason: 'symlink' };
  }

  const originalBytes = stat.size;
  const truncated = originalBytes > maxBytes;
  let raw: Buffer;
  try {
    if (!truncated) {
      raw = fs.readFileSync(filePath);
    } else {
      const fd = fs.openSync(filePath, 'r');
      try {
        const readLen = Math.max(0, maxBytes);
        raw = Buffer.alloc(readLen);
        const bytesRead = fs.readSync(fd, raw, 0, readLen, Math.max(0, originalBytes - readLen));
        raw = raw.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return { text: '', originalBytes, truncated: false, skippedReason: 'error' };
  }

  if (isLikelyBinary(raw)) {
    return { text: '', originalBytes, truncated: false, skippedReason: 'binary' };
  }

  let body = raw.toString('utf8');
  if (truncated) {
    // 若尾读窗口起点落在 PEM 私钥块内部（BEGIN 位于窗口之前、END 落在窗口之内），
    // 直接丢弃窗口开头至 END 行的全部残片，避免密钥正文残留。
    const endMatch = /-----END [A-Z0-9 ]*PRIVATE KEY-----[^\r\n]*/.exec(body);
    const beginIdx = body.search(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/);
    if (endMatch && (beginIdx < 0 || beginIdx > endMatch.index)) {
      body = `[REDACTED]${body.slice(endMatch.index + endMatch[0].length)}`;
    } else {
      const firstNewline = body.indexOf('\n');
      if (firstNewline >= 0 && firstNewline < 512) body = body.slice(firstNewline + 1);
    }
    const header = `[TRUNCATED: kept last ${Buffer.byteLength(body, 'utf8')} bytes of ${originalBytes} bytes]\n`;
    body = header + body;
  }

  const redacted = mode === 'conf' ? redactConfText(body) : redactText(body);
  return { text: redacted, originalBytes, truncated };
}

/** 推算桌面端默认日志目录候选列表（供 CLI 在未显式传参时自动探测）。 */
export function defaultDesktopLogDirs(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const dirs: string[] = [];
  if (env.ONSET_DESKTOP_USER_DATA) {
    dirs.push(path.join(env.ONSET_DESKTOP_USER_DATA, 'logs'));
    return dirs;
  }
  const home = env.HOME || os.homedir();
  if (platform === 'darwin') {
    if (home) {
      dirs.push(path.join(home, 'Library', 'Application Support', '片场', 'logs'));
      dirs.push(path.join(home, 'Library', 'Logs', '片场'));
    }
  } else if (platform === 'win32') {
    const appData = env.APPDATA;
    if (appData) dirs.push(path.win32.join(appData, '片场', 'logs'));
  } else {
    const cfgHome = env.XDG_CONFIG_HOME || (home ? path.join(home, '.config') : '');
    if (cfgHome) dirs.push(path.join(cfgHome, '片场', 'logs'));
  }
  return dirs;
}

/** 判断文件名是否为文本日志或滚动日志文件（如 desktop.log / desktop.log.1）。 */
export function isLogLikeFilename(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.log') || lower.endsWith('.txt')) return true;
  return /\.log\.\d+$/.test(lower);
}

/** 查找桌面端日志目录（显式参数优先，否则按平台默认路径探测第一个存在的目录）。 */
export function resolveDesktopLogsDir(explicit: string | undefined, env: Record<string, string>): string {
  if (explicit && explicit.trim() !== '') return explicit.trim();
  for (const dir of defaultDesktopLogDirs(env)) {
    if (fs.existsSync(dir)) return dir;
  }
  return '';
}

/** 扫描单个日志目录中的文本/轮转日志文件（跳过符号链接、二进制与禁止的敏感文件）。 */
export function listDirLogFiles(dir: string): { files: string[]; skipped: number } {
  const files: string[] = [];
  let skipped = 0;
  if (!dir || !fs.existsSync(dir)) return { files, skipped };
  let items: fs.Dirent[];
  try {
    items = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { files, skipped };
  }
  items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const item of items) {
    if (!item.isFile() || item.isSymbolicLink()) continue;
    const abs = path.join(dir, item.name);
    if (isForbiddenSecretFile(abs) || isBinaryOrMediaFile(abs)) {
      skipped++;
      continue;
    }
    if (!isLogLikeFilename(item.name)) continue;
    files.push(abs);
  }
  return { files, skipped };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 生成默认诊断包文件名：`onset-diagnostics-YYYYMMDD-HHmmss.zip`。 */
export function defaultDiagnosticsZipName(now = new Date()): string {
  return `onset-diagnostics-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}.zip`;
}

/** 生成默认诊断包输出路径。 */
export function defaultDiagnosticsZipPath(baseDir: string, now = new Date()): string {
  return path.join(baseDir, defaultDiagnosticsZipName(now));
}

/** 扫描用户级 onset 日志目录（兼容 macOS/Linux/Windows 与显式 prereqs.logPath）。 */
export function discoverOnsetLogFiles(env: Record<string, string>): {
  foundDir: boolean;
  entries: Array<{ zipName: string; abs: string }>;
  skipped: number;
} {
  const dataDir =
    envutil.dataDir(env) ||
    (process.platform === 'win32' ? '' : os.homedir() ? path.join(os.homedir(), '.local', 'share', 'onset') : '');
  const setupLog = prereqs.logPath(env);
  const hasSetupLog = Boolean(setupLog && fs.existsSync(setupLog));
  const hasDir = Boolean(dataDir && fs.existsSync(dataDir));
  if (!hasDir && !hasSetupLog) return { foundDir: false, entries: [], skipped: 0 };

  const rootLogs = listDirLogFiles(dataDir);
  const subLogs = listDirLogFiles(dataDir ? path.join(dataDir, 'logs') : '');
  const seen = new Set<string>();
  const entries: Array<{ zipName: string; abs: string }> = [];
  for (const f of rootLogs.files) {
    seen.add(path.resolve(f));
    entries.push({ zipName: path.basename(f), abs: f });
  }
  for (const f of subLogs.files) {
    seen.add(path.resolve(f));
    entries.push({ zipName: `logs/${path.basename(f)}`, abs: f });
  }
  if (hasSetupLog && !seen.has(path.resolve(setupLog))) {
    entries.push({ zipName: path.basename(setupLog), abs: setupLog });
  }
  return { foundDir: true, entries, skipped: rootLogs.skipped + subLogs.skipped };
}
