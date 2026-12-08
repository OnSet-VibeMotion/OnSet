/**
 * 诊断信息采集器：系统环境摘要、项目目录清单、项目快照与项目诊断文件发现。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as config from '../config';
import * as envutil from '../envutil';
import * as prereqs from '../prereqs';
import { getHostVersion, getToolVersion } from '../version';
import { isBinaryOrMediaFile, isForbiddenSecretFile, SkippedDirNames } from './filters';
import { redactObject, redactText, summarizeGlobalConfig } from './redact';

const MaxDirectoryListingEntries = 2000;
const MaxRecentStudioSessionFiles = 10;
const DiagnosticFileExt = new Set(['.log', '.txt', '.json', '.jsonl', '.err', '.out']);

export interface SystemInfoOptions {
  exporter: 'desktop' | 'cli';
  exportedAt: string;
  env: Record<string, string>;
  appVersion?: string;
  cliVersion?: string;
  versions?: Record<string, string | undefined>;
  desktopLogsDir?: string;
  outputDir: string;
  projectRoot?: string;
}

function readDiskSpace(targetDir: string): { available_bytes: number; total_bytes: number } | null {
  try {
    let probe = targetDir;
    while (probe && !fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const st = fs.statfsSync(probe || os.tmpdir());
    return {
      available_bytes: Number(st.bavail) * Number(st.bsize),
      total_bytes: Number(st.blocks) * Number(st.bsize),
    };
  } catch {
    return null;
  }
}

/** 采集脱敏后的系统环境、版本、磁盘空间、核心依赖就绪状态与全局配置摘要。 */
export function collectSystemInfo(opts: SystemInfoOptions): Record<string, unknown> {
  const dataDir = envutil.dataDir(opts.env);
  const setupLog = dataDir ? prereqs.logPath(opts.env) : '';
  const settingsFile = config.settingsFile(opts.env);

  let prereqSummary: Array<Record<string, unknown>> = [];
  let prereqError = '';
  try {
    const selection = prereqs.selection(opts.env, opts.projectRoot || '');
    prereqSummary = prereqs.check(opts.env, selection).map((item) => ({
      id: item.id,
      group: item.group,
      name: item.name,
      version: item.version || undefined,
      required: item.required,
      ready: item.ready,
    }));
  } catch (err) {
    prereqError = redactText(err instanceof Error ? err.message : String(err));
  }

  const versions: Record<string, string> = {
    app: opts.appVersion || getHostVersion() || '',
    cli: opts.cliVersion || getToolVersion() || '',
    node: process.versions.node || '',
    ...(process.versions.electron ? { electron: process.versions.electron } : {}),
    ...(process.versions.chrome ? { chrome: process.versions.chrome } : {}),
    ...(process.versions.v8 ? { v8: process.versions.v8 } : {}),
  };
  if (opts.versions) {
    for (const [k, v] of Object.entries(opts.versions)) {
      if (typeof v === 'string' && v !== '') versions[k] = v;
    }
  }

  return redactObject({
    exported_at: opts.exportedAt,
    exporter: opts.exporter,
    versions,
    os: {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      cpus: os.cpus().length,
      total_mem_bytes: os.totalmem(),
      free_mem_bytes: os.freemem(),
    },
    disk: {
      output_dir: readDiskSpace(opts.outputDir),
      data_dir: dataDir ? readDiskSpace(dataDir) : null,
    },
    paths: {
      data_dir: dataDir,
      data_dir_exists: dataDir !== '' && fs.existsSync(dataDir),
      settings_file: settingsFile,
      settings_file_exists: settingsFile !== '' && fs.existsSync(settingsFile),
      setup_log: setupLog,
      setup_log_exists: setupLog !== '' && fs.existsSync(setupLog),
      desktop_logs_dir: opts.desktopLogsDir || '',
      desktop_logs_dir_exists: Boolean(opts.desktopLogsDir && fs.existsSync(opts.desktopLogsDir)),
    },
    prerequisites: prereqSummary,
    ...(prereqError ? { prerequisites_error: prereqError } : {}),
    config_summary: summarizeGlobalConfig(opts.env),
  }) as Record<string, unknown>;
}

/** 生成项目目录结构清单（仅元数据：路径、类型、大小、修改时间，跳过 node_modules / .git / blobs）。 */
export function collectDirectoryListing(
  projectRoot: string,
  maxEntries = MaxDirectoryListingEntries,
): { entries: Array<{ path: string; type: 'file' | 'dir'; size?: number; mtime: string }>; truncated: boolean } {
  const entries: Array<{ path: string; type: 'file' | 'dir'; size?: number; mtime: string }> = [];
  let truncated = false;

  const walk = (dir: string, relBase: string): void => {
    if (truncated) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      if (truncated) return;
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory() && SkippedDirNames.has(item.name)) continue;
      const full = path.join(dir, item.name);
      const rel = relBase ? `${relBase}/${item.name}` : item.name;
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }
      if (item.isDirectory()) {
        entries.push({ path: rel, type: 'dir', mtime: stat.mtime.toISOString() });
        walk(full, rel);
      } else if (item.isFile()) {
        entries.push({ path: rel, type: 'file', size: stat.size, mtime: stat.mtime.toISOString() });
      }
    }
  };

  walk(projectRoot, '');
  return { entries, truncated };
}

/** 校验目标路径位于项目根目录内且所有祖先段与自身均不含符号链接。 */
export function isContainedWithoutSymlinks(projectRoot: string, targetPath: string): boolean {
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(projectRoot);
  } catch {
    return false;
  }
  const absRoot = path.resolve(projectRoot);
  const absTarget = path.resolve(targetPath);
  const rel = path.relative(absRoot, absTarget);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false;

  let cur = absRoot;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return false;
    } catch {
      return false;
    }
  }
  try {
    const targetReal = fs.realpathSync(absTarget);
    return targetReal === rootReal || targetReal.startsWith(rootReal + path.sep);
  } catch {
    return false;
  }
}

function readJsonIfExists(projectRoot: string, filePath: string): unknown {
  if (!isContainedWithoutSymlinks(projectRoot, filePath) || isForbiddenSecretFile(filePath)) return undefined;
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 1024 * 1024) return undefined;
    return redactObject(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch {
    return undefined;
  }
}

/** 采集项目状态快照（脱敏后的 flow/series/step/gates/review/scenes 摘要）。 */
export function collectProjectSnapshot(projectRoot: string): Record<string, unknown> {
  const scenesDir = path.join(projectRoot, 'scenes');
  let sceneIds: string[] = [];
  if (isContainedWithoutSymlinks(projectRoot, scenesDir)) {
    try {
      sceneIds = fs
        .readdirSync(scenesDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.isSymbolicLink())
        .map((d) => d.name)
        .sort();
    } catch {
      sceneIds = [];
    }
  }
  return redactObject({
    project_name: path.basename(projectRoot),
    has_onset_conf: isContainedWithoutSymlinks(projectRoot, path.join(projectRoot, 'onset.conf')),
    flow: readJsonIfExists(projectRoot, path.join(projectRoot, 'onset.flow.json')),
    series: readJsonIfExists(projectRoot, path.join(projectRoot, 'onset.series.json')),
    step: readJsonIfExists(projectRoot, path.join(projectRoot, 'production', 'studio', 'step.json')),
    gates: readJsonIfExists(projectRoot, path.join(projectRoot, 'production', 'studio', 'gates.json')),
    review:
      readJsonIfExists(projectRoot, path.join(projectRoot, 'review.json')) ??
      readJsonIfExists(projectRoot, path.join(projectRoot, 'production', 'review.json')),
    scene_count: sceneIds.length,
    scene_ids: sceneIds,
  }) as Record<string, unknown>;
}

export interface ProjectDiagnosticCandidate {
  zipPath: string;
  absPath: string;
  mode: 'text' | 'conf';
}

/** 收集项目内可打包的诊断日志文件列表（严格排除媒体/二进制/密钥/blobs/uploads）。 */
export function discoverProjectDiagnosticFiles(projectRoot: string): {
  candidates: ProjectDiagnosticCandidate[];
  skippedCount: number;
} {
  const candidates: ProjectDiagnosticCandidate[] = [];
  const seen = new Set<string>();
  let skippedCount = 0;

  const pushFile = (zipRel: string, absPath: string, mode: 'text' | 'conf' = 'text') => {
    const key = zipRel.toLowerCase();
    if (seen.has(key)) return;
    if (!isContainedWithoutSymlinks(projectRoot, absPath)) return;
    if (isForbiddenSecretFile(absPath) || isBinaryOrMediaFile(absPath)) {
      skippedCount++;
      return;
    }
    try {
      const st = fs.lstatSync(absPath);
      if (st.isSymbolicLink() || !st.isFile()) return;
    } catch {
      return;
    }
    seen.add(key);
    candidates.push({ zipPath: `project-diagnostics/${zipRel}`, absPath, mode });
  };

  pushFile('onset.conf', path.join(projectRoot, 'onset.conf'), 'conf');
  pushFile('gates.json', path.join(projectRoot, 'production', 'studio', 'gates.json'));
  pushFile('studio/tasks.json', path.join(projectRoot, 'production', 'studio', 'tasks.json'));
  pushFile('studio/step.json', path.join(projectRoot, 'production', 'studio', 'step.json'));
  pushFile('review.json', path.join(projectRoot, 'review.json'));

  const studioDir = path.join(projectRoot, 'production', 'studio');
  if (isContainedWithoutSymlinks(projectRoot, studioDir)) {
    try {
      const studioFiles = fs
        .readdirSync(studioDir, { withFileTypes: true })
        .filter((d) => d.isFile() && !d.isSymbolicLink() && (d.name.endsWith('.json') || d.name.endsWith('.jsonl')))
        .map((d) => {
          const abs = path.join(studioDir, d.name);
          return { name: d.name, abs, mtimeMs: fs.lstatSync(abs).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : 1));
      for (const f of studioFiles.slice(0, MaxRecentStudioSessionFiles)) {
        if (f.name === 'gates.json' || f.name === 'tasks.json' || f.name === 'step.json') continue;
        pushFile(`studio/${f.name}`, f.abs);
      }
    } catch {
      // 忽略异常。
    }
  }

  const productionDir = path.join(projectRoot, 'production');
  const walkProduction = (dir: string, rel: string, depth: number) => {
    if (depth > 2) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        if (SkippedDirNames.has(item.name) || (depth === 0 && item.name === 'studio')) continue;
        walkProduction(path.join(dir, item.name), rel ? `${rel}/${item.name}` : item.name, depth + 1);
        continue;
      }
      if (!item.isFile()) continue;
      const abs = path.join(dir, item.name);
      if (isForbiddenSecretFile(abs) || isBinaryOrMediaFile(abs)) {
        skippedCount++;
        continue;
      }
      if (!DiagnosticFileExt.has(path.extname(item.name).toLowerCase())) continue;
      pushFile(`production/${rel ? `${rel}/` : ''}${item.name}`, abs);
    }
  };
  if (isContainedWithoutSymlinks(projectRoot, productionDir)) walkProduction(productionDir, '', 0);

  const scenesDir = path.join(projectRoot, 'scenes');
  if (isContainedWithoutSymlinks(projectRoot, scenesDir)) {
    try {
      const scenes = fs
        .readdirSync(scenesDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.isSymbolicLink() && !SkippedDirNames.has(d.name))
        .sort((a, b) => (a.name < b.name ? -1 : 1));
      for (const sc of scenes) {
        const scDir = path.join(scenesDir, sc.name);
        let items: fs.Dirent[];
        try {
          items = fs.readdirSync(scDir, { withFileTypes: true });
        } catch {
          continue;
        }
        items.sort((a, b) => (a.name < b.name ? -1 : 1));
        for (const item of items) {
          if (!item.isFile() || item.isSymbolicLink()) continue;
          const abs = path.join(scDir, item.name);
          if (isForbiddenSecretFile(abs) || isBinaryOrMediaFile(abs)) {
            skippedCount++;
            continue;
          }
          const lower = item.name.toLowerCase();
          const isSceneDiag =
            lower.endsWith('.log') ||
            lower.endsWith('.stream.jsonl') ||
            lower.endsWith('.live.json') ||
            lower === '.onset-render.json' ||
            lower === 'scene.json' ||
            (lower.startsWith('qa') && lower.endsWith('.json'));
          if (isSceneDiag) pushFile(`scenes/${sc.name}/${item.name}`, abs);
        }
      }
    } catch {
      // 忽略异常。
    }
  }

  return { candidates, skippedCount };
}
