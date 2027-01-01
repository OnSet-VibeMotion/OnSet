/**
 * 跨 Agent 的 onset-cli Skill 自动同步工具。
 * 检测本机已存在的 Agent 目录（~/.codex、~/.claude、~/.gemini、~/.agents、~/.grok），
 * 将 <agent-dir>/skills/onset-cli 维护为指向当前 @onset-vibemotion/cli 内置 skills/onset-cli 的受管软链（Windows 或权限受限自动回退受管副本）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  copySkillDir,
  GrokAgentHome,
  inspectSkillTarget,
  isSkillSourceDir,
  SkillDirName,
  SkillFileName,
  type SkillLinkKind,
  type SkillSyncMarker,
  SkillSyncMarkerFile,
  type SkillSyncMode,
  type SkillSyncStatus,
  type SkillSyncTargetResult,
  sha256File,
} from './skill_sync_inspect';

export type { SkillLinkKind, SkillSyncMarker, SkillSyncMode, SkillSyncStatus, SkillSyncTargetResult };
export { SkillDirName, SkillFileName, SkillSyncMarkerFile };

export const DefaultAgentHomes = ['.codex', '.claude', '.gemini', '.agents', GrokAgentHome] as const;
export const SkillSyncHomeEnv = 'ONSET_SKILL_SYNC_HOME';
export const SkillSyncSourceEnv = 'ONSET_SKILL_SYNC_SOURCE';
export const SkillSyncAgentsEnv = 'ONSET_SKILL_SYNC_AGENTS';

export interface SkillSyncSummary {
  total: number;
  in_sync: number;
  updated: number;
  drifted: number;
  missing: number;
  unmanaged: number;
  skipped: number;
}

export interface SkillSyncReport {
  source_dir: string;
  source_skill_sha256: string;
  cli_version: string;
  home_dir: string;
  mode: SkillSyncMode;
  dry_run: boolean;
  check_only: boolean;
  targets: SkillSyncTargetResult[];
  summary: SkillSyncSummary;
}

export interface SkillSyncOptions {
  sourceDir?: string;
  targetBundle?: string;
  homeDir?: string;
  agents?: readonly string[];
  mode?: SkillSyncMode;
  dryRun?: boolean;
  checkOnly?: boolean;
  force?: boolean;
  cliVersion?: string;
  env?: Record<string, string>;
  platform?: NodeJS.Platform;
  /** 可选钩子：在测试中模拟 symlink 不可用并验证 copy 回退。 */
  allowSymlink?: boolean;
}

/** 解析当前 onset 附带的 skills/onset-cli 源目录；找不到时返回 null。 */
export function resolveSkillSourceDir(opts: {
  explicit?: string;
  targetBundle?: string;
  env?: Record<string, string>;
}): string | null {
  const env = opts.env ?? {};
  const explicit = (opts.explicit ?? '').trim() || (env[SkillSyncSourceEnv] ?? '').trim();
  if (explicit !== '') {
    const resolved = path.resolve(explicit);
    if (!isSkillSourceDir(resolved)) {
      throw new Error(`指定的 Skill 源目录缺少 ${SkillFileName}：${resolved}`);
    }
    return fs.realpathSync(resolved);
  }

  const candidates: string[] = [];
  if (opts.targetBundle && opts.targetBundle.trim() !== '') {
    const bundleDir = path.dirname(path.resolve(opts.targetBundle));
    candidates.push(path.join(bundleDir, '..', 'skills', SkillDirName));
    candidates.push(path.join(bundleDir, 'skills', SkillDirName));
    candidates.push(path.join(bundleDir, '..', '..', '..', 'skills', SkillDirName));
  }
  if (process.argv[1]) {
    const entryDir = path.dirname(path.resolve(process.argv[1]));
    candidates.push(path.join(entryDir, '..', 'skills', SkillDirName));
    candidates.push(path.join(entryDir, '..', '..', 'skills', SkillDirName));
  }
  if (typeof __dirname === 'string') {
    candidates.push(path.resolve(__dirname, '..', 'skills', SkillDirName));
    candidates.push(path.resolve(__dirname, '..', '..', '..', 'skills', SkillDirName));
  }

  for (const candidate of candidates) {
    if (isSkillSourceDir(candidate)) return fs.realpathSync(candidate);
  }
  return null;
}

function resolveHomeDir(explicit: string | undefined, env: Record<string, string>): string {
  const raw = (explicit ?? '').trim() || (env[SkillSyncHomeEnv] ?? '').trim() || env.HOME || env.USERPROFILE || '';
  return path.resolve(raw || os.homedir());
}

/** Grok 设置了 GROK_HOME 时技能根就是那个目录；没设置时仍是 ~/.grok。目录不存在则调用方跳过，不创建。 */
function resolveAgentDir(agent: string, homeDir: string, env: Record<string, string>): string {
  if (agent === GrokAgentHome) {
    const override = (env.GROK_HOME ?? '').trim();
    if (override !== '') return path.resolve(override);
  }
  return path.join(homeDir, agent);
}

function resolveAgentNames(explicit: readonly string[] | undefined, env: Record<string, string>): string[] {
  if (explicit && explicit.length > 0) {
    return explicit.map((s) => s.trim()).filter(Boolean);
  }
  const fromEnv = (env[SkillSyncAgentsEnv] ?? '').trim();
  if (fromEnv !== '') {
    return fromEnv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [...DefaultAgentHomes];
}

function summarizeTargets(targets: readonly SkillSyncTargetResult[]): SkillSyncSummary {
  const summary: SkillSyncSummary = {
    total: targets.length,
    in_sync: 0,
    updated: 0,
    drifted: 0,
    missing: 0,
    unmanaged: 0,
    skipped: 0,
  };
  for (const t of targets) summary[t.status] += 1;
  return summary;
}

function installTarget(
  targetPath: string,
  sourceDir: string,
  marker: SkillSyncMarker,
  mode: SkillSyncMode,
  platform: NodeJS.Platform,
  allowSymlink: boolean,
): SkillLinkKind {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const trySymlink = mode === 'symlink' || (mode === 'auto' && allowSymlink && platform !== 'win32');
  if (trySymlink) {
    try {
      const parent = path.dirname(targetPath);
      const tmpLink = path.join(parent, `.${SkillDirName}.${process.pid}.${Date.now()}.link`);
      fs.rmSync(tmpLink, { force: true });
      fs.symlinkSync(sourceDir, tmpLink, platform === 'win32' ? 'junction' : 'dir');
      try {
        fs.rmSync(targetPath, { recursive: true, force: true });
        fs.renameSync(tmpLink, targetPath);
      } catch (err) {
        fs.rmSync(tmpLink, { force: true });
        throw err;
      }
      return 'symlink';
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (mode === 'symlink' || (code !== 'EPERM' && code !== 'ENOSYS' && code !== 'EXDEV' && code !== 'EACCES')) {
        throw err;
      }
    }
  }
  copySkillDir(sourceDir, targetPath, marker);
  return 'copy';
}

/** 检测并同步（或仅检查）各外部 Agent 目录中的 onset-cli Skill。 */
export function syncOnsetSkill(opts: SkillSyncOptions = {}): SkillSyncReport {
  const env = opts.env ?? {};
  const platform = opts.platform ?? process.platform;
  const mode: SkillSyncMode = opts.mode ?? 'auto';
  const dryRun = Boolean(opts.dryRun);
  const checkOnly = Boolean(opts.checkOnly);
  const force = Boolean(opts.force);
  const cliVersion = opts.cliVersion ?? 'dev';
  const homeDir = resolveHomeDir(opts.homeDir, env);
  const sourceDir = resolveSkillSourceDir({ explicit: opts.sourceDir, targetBundle: opts.targetBundle, env });
  if (!sourceDir) {
    throw new Error(
      `找不到可同步的 ${SkillDirName}/${SkillFileName} 源目录，请通过 --source 或 ${SkillSyncSourceEnv} 显式指定`,
    );
  }
  const sourceSha = sha256File(path.join(sourceDir, SkillFileName));
  const agentNames = resolveAgentNames(opts.agents, env);
  const marker: SkillSyncMarker = {
    managed: true,
    source_dir: sourceDir,
    skill_sha256: sourceSha,
    cli_version: cliVersion,
    synced_at: new Date().toISOString(),
  };

  const targets: SkillSyncTargetResult[] = [];
  for (const agent of agentNames) {
    const agentDir = resolveAgentDir(agent, homeDir, env);
    const stat = fs.lstatSync(agentDir, { throwIfNoEntry: false });
    if (!stat || !stat.isDirectory()) continue;

    const { result, canReplace } = inspectSkillTarget(agent, agentDir, sourceDir, sourceSha);
    if (checkOnly || dryRun || result.status === 'in_sync') {
      targets.push(result);
      continue;
    }
    if (!canReplace && !force) {
      targets.push({ ...result, status: 'unmanaged', reason: 'existing_unmanaged_entry_use_force' });
      continue;
    }
    const kind = installTarget(result.target_path, sourceDir, marker, mode, platform, opts.allowSymlink !== false);
    targets.push({
      ...result,
      status: 'updated',
      kind,
      installed_sha256: sourceSha,
      reason: result.status === 'missing' ? 'installed' : (result.reason ?? 'synced'),
    });
  }

  return {
    source_dir: sourceDir,
    source_skill_sha256: sourceSha,
    cli_version: cliVersion,
    home_dir: homeDir,
    mode,
    dry_run: dryRun,
    check_only: checkOnly,
    targets,
    summary: summarizeTargets(targets),
  };
}
