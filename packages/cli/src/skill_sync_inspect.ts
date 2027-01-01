/**
 * 跨 Agent Skill 同步的文件系统探测、标记读取、原子复制与状态比对辅助函数。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** xAI Grok CLI 的默认用户目录名。未设置 GROK_HOME 时同步到 ~/.grok/skills/onset-cli；设置了则写入 $GROK_HOME/skills/onset-cli。目录不存在就跳过，不创建。 */
export const GrokAgentHome = '.grok';

export const SkillDirName = 'onset-cli';
export const SkillFileName = 'SKILL.md';
export const SkillSyncMarkerFile = '.onset-skill-sync.json';

export type SkillSyncMode = 'auto' | 'symlink' | 'copy';
export type SkillSyncStatus = 'in_sync' | 'updated' | 'drifted' | 'missing' | 'unmanaged' | 'skipped';
export type SkillLinkKind = 'symlink' | 'copy' | 'none';

export interface SkillSyncMarker {
  managed: true;
  source_dir: string;
  skill_sha256: string;
  cli_version: string;
  synced_at: string;
}

export interface SkillSyncTargetResult {
  agent: string;
  agent_dir: string;
  target_path: string;
  status: SkillSyncStatus;
  kind: SkillLinkKind;
  previous_target?: string;
  installed_sha256?: string;
  reason?: string;
}

export function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function isSkillSourceDir(dir: string): boolean {
  const skillFile = path.join(dir, SkillFileName);
  try {
    return fs.statSync(skillFile).isFile();
  } catch {
    return false;
  }
}

export function readSyncMarker(dir: string): SkillSyncMarker | null {
  const markerPath = path.join(dir, SkillSyncMarkerFile);
  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as Partial<SkillSyncMarker>;
    if (parsed.managed === true && typeof parsed.skill_sha256 === 'string') {
      return {
        managed: true,
        source_dir: typeof parsed.source_dir === 'string' ? parsed.source_dir : '',
        skill_sha256: parsed.skill_sha256,
        cli_version: typeof parsed.cli_version === 'string' ? parsed.cli_version : 'dev',
        synced_at: typeof parsed.synced_at === 'string' ? parsed.synced_at : '',
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function copySkillDir(srcDir: string, dstDir: string, marker: SkillSyncMarker): void {
  const parent = path.dirname(dstDir);
  fs.mkdirSync(parent, { recursive: true });
  const stage = path.join(parent, `.${SkillDirName}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.mkdirSync(stage, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.name === SkillSyncMarkerFile || entry.name === '.DS_Store') continue;
      const src = path.join(srcDir, entry.name);
      const dst = path.join(stage, entry.name);
      if (entry.isDirectory()) {
        fs.cpSync(src, dst, { recursive: true });
      } else if (entry.isFile()) {
        fs.copyFileSync(src, dst);
      }
    }
    fs.writeFileSync(path.join(stage, SkillSyncMarkerFile), JSON.stringify(marker, null, 2) + '\n', 'utf8');
    fs.rmSync(dstDir, { recursive: true, force: true });
    fs.renameSync(stage, dstDir);
  } catch (err) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw err;
  }
}

export function inspectSkillTarget(
  agent: string,
  agentDir: string,
  sourceDir: string,
  sourceSha: string,
): { result: SkillSyncTargetResult; canReplace: boolean } {
  const targetPath = path.join(agentDir, 'skills', SkillDirName);
  const stat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!stat) {
    return {
      result: { agent, agent_dir: agentDir, target_path: targetPath, status: 'missing', kind: 'none' },
      canReplace: true,
    };
  }
  if (stat.isSymbolicLink()) {
    const linkTarget = fs.readlinkSync(targetPath);
    let resolvedTarget = '';
    try {
      resolvedTarget = fs.realpathSync(targetPath);
    } catch {
      return {
        result: {
          agent,
          agent_dir: agentDir,
          target_path: targetPath,
          status: 'drifted',
          kind: 'symlink',
          previous_target: linkTarget,
          reason: 'broken_symlink',
        },
        canReplace: true,
      };
    }
    const skillPath = path.join(resolvedTarget, SkillFileName);
    const installedSha = fs.existsSync(skillPath) ? sha256File(skillPath) : undefined;
    if (resolvedTarget === sourceDir && installedSha === sourceSha) {
      return {
        result: {
          agent,
          agent_dir: agentDir,
          target_path: targetPath,
          status: 'in_sync',
          kind: 'symlink',
          previous_target: linkTarget,
          installed_sha256: installedSha,
        },
        canReplace: true,
      };
    }
    return {
      result: {
        agent,
        agent_dir: agentDir,
        target_path: targetPath,
        status: 'drifted',
        kind: 'symlink',
        previous_target: linkTarget,
        ...(installedSha ? { installed_sha256: installedSha } : {}),
        reason: resolvedTarget !== sourceDir ? 'symlink_target_changed' : 'content_changed',
      },
      canReplace: true,
    };
  }

  if (stat.isDirectory()) {
    const marker = readSyncMarker(targetPath);
    if (marker) {
      const skillPath = path.join(targetPath, SkillFileName);
      const installedSha = fs.existsSync(skillPath) ? sha256File(skillPath) : undefined;
      if (installedSha === sourceSha) {
        return {
          result: {
            agent,
            agent_dir: agentDir,
            target_path: targetPath,
            status: 'in_sync',
            kind: 'copy',
            previous_target: marker.source_dir || undefined,
            installed_sha256: installedSha,
          },
          canReplace: true,
        };
      }
      return {
        result: {
          agent,
          agent_dir: agentDir,
          target_path: targetPath,
          status: 'drifted',
          kind: 'copy',
          previous_target: marker.source_dir || undefined,
          ...(installedSha ? { installed_sha256: installedSha } : {}),
          reason: 'content_changed',
        },
        canReplace: true,
      };
    }
  }

  return {
    result: {
      agent,
      agent_dir: agentDir,
      target_path: targetPath,
      status: 'unmanaged',
      kind: 'none',
      reason: 'existing_unmanaged_entry',
    },
    canReplace: false,
  };
}
