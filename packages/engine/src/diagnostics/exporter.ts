/**
 * 诊断日志 ZIP 打包与导出器（桌面端与 CLI 共用）。
 *
 * 打包结构：
 * - manifest.json：导出时间、版本、文件清单、截断/跳过统计与各来源状态
 * - system-info.json：系统/运行时版本、磁盘空间、核心前置依赖状态、脱敏配置摘要
 * - desktop-logs/：桌面端滚动主进程/渲染进程/子进程日志（全部脱敏）
 * - onset-logs/：用户级 ~/.local/share/onset/（或 %LOCALAPPDATA%\onset）日志（如 setup.log）
 * - project-diagnostics/：可选项目快照、脱敏 onset.conf、gates.json、目录清单与文本诊断日志
 */
import fs from 'node:fs';
import path from 'node:path';
import * as envutil from '../envutil';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { buildZip } from '../projectzip';
import { getHostVersion, getToolVersion } from '../version';
import {
  collectDirectoryListing,
  collectProjectSnapshot,
  collectSystemInfo,
  discoverProjectDiagnosticFiles,
} from './collect';
import {
  DefaultMaxFileBytes,
  DefaultMaxTotalBytes,
  listDirLogFiles,
  readSafeTextFile,
  resolveDesktopLogsDir,
} from './filters';
import { redactText } from './redact';

export const DiagnosticsFormat = 'onset-diagnostics';
export const DiagnosticsSchemaVersion = 1;

export interface ExportDiagnosticsOptions {
  /** 输出 ZIP 路径（必填）。 */
  outputPath: string;
  /** 调用来源：桌面客户端或命令行。 */
  exporter?: 'desktop' | 'cli';
  /** 可选项目根目录；提供且 includeProject 不为 false 时采集项目诊断日志。 */
  projectRoot?: string;
  /** 是否包含项目诊断日志（当 projectRoot 非空时默认 true）。 */
  includeProject?: boolean;
  /** 桌面端滚动日志目录；未传时尝试按平台默认路径探测。 */
  desktopLogsDir?: string;
  /** 覆盖环境变量（默认 process.env）。 */
  env?: Record<string, string>;
  /** 应用版本与运行时版本覆盖（桌面端传入 Electron/Chromium 版本）。 */
  appVersion?: string;
  cliVersion?: string;
  versions?: Record<string, string | undefined>;
  /** 未压缩总大小上限（字节，默认 20 MB）。 */
  maxTotalBytes?: number;
  /** 单文件尾部保留上限（字节，默认 2 MB）。 */
  maxFileBytes?: number;
  /** 可选时间戳覆盖（用于测试）。 */
  now?: Date;
}

export interface DiagnosticManifestFile {
  path: string;
  bytes: number;
  original_bytes: number;
  truncated: boolean;
}

export interface DiagnosticSourceStatus {
  name: 'system-info' | 'desktop-logs' | 'onset-logs' | 'project-diagnostics';
  status: 'ok' | 'missing' | 'partial' | 'skipped';
  file_count: number;
  note?: string;
}

export interface DiagnosticsManifest {
  format: typeof DiagnosticsFormat;
  schema_version: typeof DiagnosticsSchemaVersion;
  exported_at: string;
  exporter: 'desktop' | 'cli';
  app_version: string;
  tool_version: string;
  include_project: boolean;
  project_name?: string;
  redacted: true;
  limits: {
    max_total_bytes: number;
    max_file_bytes: number;
  };
  totals: {
    file_count: number;
    uncompressed_bytes: number;
    truncated_files: number;
    skipped_files: number;
  };
  sources: DiagnosticSourceStatus[];
  files: DiagnosticManifestFile[];
}

export interface ExportDiagnosticsResult {
  path: string;
  bytes: number;
  file_count: number;
  uncompressed_bytes: number;
  included_project: boolean;
  truncated_files: number;
  skipped_files: number;
  sources: DiagnosticSourceStatus[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 生成默认诊断包文件名：`onset-diagnostics-YYYYMMDD-HHmmss.zip`。 */
export function defaultDiagnosticsZipName(now = new Date()): string {
  const y = now.getFullYear();
  const m = pad2(now.getMonth() + 1);
  const d = pad2(now.getDate());
  const hh = pad2(now.getHours());
  const mm = pad2(now.getMinutes());
  const ss = pad2(now.getSeconds());
  return `onset-diagnostics-${y}${m}${d}-${hh}${mm}${ss}.zip`;
}

/** 生成默认诊断包输出路径。 */
export function defaultDiagnosticsZipPath(baseDir: string, now = new Date()): string {
  return path.join(baseDir, defaultDiagnosticsZipName(now));
}

/**
 * 采集、脱敏并打包诊断日志 ZIP 文件。
 * 落盘使用原子写入，防止半成品 ZIP。
 */
export function exportDiagnosticsZip(options: ExportDiagnosticsOptions): ExportDiagnosticsResult {
  const outputPath = path.resolve(options.outputPath);
  const exporter = options.exporter ?? 'cli';
  const now = options.now ?? new Date();
  const exportedAt = now.toISOString();
  const env = options.env ?? envutil.envMap();
  const maxTotalBytes = Math.max(64 * 1024, options.maxTotalBytes ?? DefaultMaxTotalBytes);
  const maxFileBytes = Math.max(4 * 1024, Math.min(maxTotalBytes, options.maxFileBytes ?? DefaultMaxFileBytes));

  const projectRoot =
    options.projectRoot && options.projectRoot.trim() !== '' ? path.resolve(options.projectRoot.trim()) : '';
  const includeProject = options.includeProject ?? projectRoot !== '';
  const desktopLogsDir = resolveDesktopLogsDir(options.desktopLogsDir, env);

  const zipFiles = new Map<string, Buffer>();
  const manifestFiles: DiagnosticManifestFile[] = [];
  let usedBytes = 0;
  let truncatedFiles = 0;
  let skippedFiles = 0;
  let budgetExhausted = false;

  const addBuffer = (zipPath: string, content: string, originalBytes: number, alreadyTruncated: boolean): boolean => {
    const buf = Buffer.from(content, 'utf8');
    if (usedBytes + buf.length > maxTotalBytes) {
      const remaining = maxTotalBytes - usedBytes;
      if (remaining < 1024) {
        budgetExhausted = true;
        skippedFiles++;
        return false;
      }
      const header = `[TRUNCATED_BY_TOTAL_BUDGET: kept last ${remaining} bytes of ${originalBytes} bytes]\n`;
      const keepLen = Math.max(256, remaining - Buffer.byteLength(header, 'utf8'));
      let tail = buf.subarray(Math.max(0, buf.length - keepLen)).toString('utf8');
      const nl = tail.indexOf('\n');
      if (nl >= 0 && nl < 256) tail = tail.slice(nl + 1);
      const clipped = Buffer.from(header + tail, 'utf8');
      zipFiles.set(zipPath, clipped);
      usedBytes += clipped.length;
      truncatedFiles++;
      budgetExhausted = true;
      manifestFiles.push({ path: zipPath, bytes: clipped.length, original_bytes: originalBytes, truncated: true });
      return true;
    }
    zipFiles.set(zipPath, buf);
    usedBytes += buf.length;
    if (alreadyTruncated) truncatedFiles++;
    manifestFiles.push({
      path: zipPath,
      bytes: buf.length,
      original_bytes: originalBytes,
      truncated: alreadyTruncated,
    });
    return true;
  };

  const sources: DiagnosticSourceStatus[] = [];

  // 1. system-info.json
  const sysInfo = collectSystemInfo({
    exporter,
    exportedAt,
    env,
    appVersion: options.appVersion,
    cliVersion: options.cliVersion,
    versions: options.versions,
    desktopLogsDir,
    outputDir: path.dirname(outputPath),
    projectRoot: includeProject ? projectRoot : '',
  });
  const sysText = `${marshalIndent(sysInfo, '  ', false)}\n`;
  addBuffer('system-info.json', sysText, Buffer.byteLength(sysText, 'utf8'), false);
  sources.push({ name: 'system-info', status: 'ok', file_count: 1 });

  // 2. desktop-logs/
  if (!desktopLogsDir || !fs.existsSync(desktopLogsDir)) {
    sources.push({ name: 'desktop-logs', status: 'missing', file_count: 0, note: '未找到桌面端日志目录' });
  } else {
    const listed = listDirLogFiles(desktopLogsDir);
    skippedFiles += listed.skipped;
    let added = 0;
    let partial = false;
    for (const file of listed.files) {
      const read = readSafeTextFile(file, maxFileBytes);
      if (read.skippedReason) {
        skippedFiles++;
        continue;
      }
      const ok = addBuffer(`desktop-logs/${path.basename(file)}`, read.text, read.originalBytes, read.truncated);
      if (ok) added++;
      if (!ok || read.truncated) partial = true;
    }
    sources.push({
      name: 'desktop-logs',
      status: added === 0 ? 'missing' : partial ? 'partial' : 'ok',
      file_count: added,
      ...(added === 0 ? { note: '日志目录为空' } : partial ? { note: '部分日志文件已按尾部截断' } : {}),
    });
  }

  // 3. onset-logs/
  const dataDir = envutil.dataDir(env);
  if (!dataDir || !fs.existsSync(dataDir)) {
    sources.push({ name: 'onset-logs', status: 'missing', file_count: 0, note: '未找到 onset 用户级数据目录' });
  } else {
    const rootLogs = listDirLogFiles(dataDir);
    const subLogs = listDirLogFiles(path.join(dataDir, 'logs'));
    skippedFiles += rootLogs.skipped + subLogs.skipped;
    const allOnsetLogs: Array<{ zipName: string; abs: string }> = [
      ...rootLogs.files.map((f) => ({ zipName: path.basename(f), abs: f })),
      ...subLogs.files.map((f) => ({ zipName: `logs/${path.basename(f)}`, abs: f })),
    ];
    let added = 0;
    let partial = false;
    for (const item of allOnsetLogs) {
      const read = readSafeTextFile(item.abs, maxFileBytes);
      if (read.skippedReason) {
        skippedFiles++;
        continue;
      }
      const ok = addBuffer(`onset-logs/${item.zipName}`, read.text, read.originalBytes, read.truncated);
      if (ok) added++;
      if (!ok || read.truncated) partial = true;
    }
    sources.push({
      name: 'onset-logs',
      status: added === 0 ? 'missing' : partial ? 'partial' : 'ok',
      file_count: added,
      ...(added === 0 ? { note: '未发现用户级日志文件' } : partial ? { note: '部分日志文件已截断' } : {}),
    });
  }

  // 4. project-diagnostics/
  let includedProject = false;
  let projectName: string | undefined;
  if (!includeProject || projectRoot === '') {
    sources.push({
      name: 'project-diagnostics',
      status: 'skipped',
      file_count: 0,
      note: includeProject ? '未指定项目目录' : '已跳过项目日志',
    });
  } else if (!fs.existsSync(projectRoot)) {
    sources.push({
      name: 'project-diagnostics',
      status: 'missing',
      file_count: 0,
      note: `项目目录不存在：${redactText(projectRoot)}`,
    });
  } else {
    includedProject = true;
    projectName = path.basename(projectRoot);
    let added = 0;
    let partial = false;

    const snapshot = collectProjectSnapshot(projectRoot);
    const snapText = `${marshalIndent(snapshot, '  ', false)}\n`;
    if (addBuffer('project-diagnostics/project-snapshot.json', snapText, Buffer.byteLength(snapText, 'utf8'), false)) {
      added++;
    }

    const listing = collectDirectoryListing(projectRoot);
    const listText = `${marshalIndent(listing, '  ', false)}\n`;
    if (
      addBuffer(
        'project-diagnostics/directory-listing.json',
        listText,
        Buffer.byteLength(listText, 'utf8'),
        listing.truncated,
      )
    ) {
      added++;
    }
    if (listing.truncated) partial = true;

    const discovered = discoverProjectDiagnosticFiles(projectRoot);
    skippedFiles += discovered.skippedCount;
    for (const candidate of discovered.candidates) {
      if (budgetExhausted) {
        skippedFiles++;
        partial = true;
        continue;
      }
      const read = readSafeTextFile(candidate.absPath, maxFileBytes, candidate.mode);
      if (read.skippedReason) {
        skippedFiles++;
        continue;
      }
      const ok = addBuffer(candidate.zipPath, read.text, read.originalBytes, read.truncated);
      if (ok) added++;
      if (!ok || read.truncated) partial = true;
    }

    sources.push({
      name: 'project-diagnostics',
      status: partial ? 'partial' : 'ok',
      file_count: added,
      ...(partial ? { note: '部分项目日志已截断或因体积预算跳过' } : {}),
    });
  }

  // 5. manifest.json（总在 ZIP 中保留，不受日志正文预算挤压）
  const manifest: DiagnosticsManifest = {
    format: DiagnosticsFormat,
    schema_version: DiagnosticsSchemaVersion,
    exported_at: exportedAt,
    exporter,
    app_version: options.appVersion || getHostVersion() || '',
    tool_version: options.cliVersion || getToolVersion() || '',
    include_project: includedProject,
    ...(projectName ? { project_name: projectName } : {}),
    redacted: true,
    limits: {
      max_total_bytes: maxTotalBytes,
      max_file_bytes: maxFileBytes,
    },
    totals: {
      file_count: manifestFiles.length + 1,
      uncompressed_bytes: usedBytes,
      truncated_files: truncatedFiles,
      skipped_files: skippedFiles,
    },
    sources,
    files: manifestFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
  const manifestText = `${marshalIndent(manifest, '  ', false)}\n`;
  const manifestBuf = Buffer.from(manifestText, 'utf8');
  zipFiles.set('manifest.json', manifestBuf);

  const zipBuffer = buildZip(zipFiles, {
    maxBytes: maxTotalBytes + manifestBuf.length + 1024 * 1024,
    maxFiles: Math.max(2000, zipFiles.size + 10),
  });
  atomicWrite(outputPath, zipBuffer, 0o644);

  return {
    path: outputPath,
    bytes: zipBuffer.length,
    file_count: zipFiles.size,
    uncompressed_bytes: usedBytes + manifestBuf.length,
    included_project: includedProject,
    truncated_files: truncatedFiles,
    skipped_files: skippedFiles,
    sources,
  };
}
