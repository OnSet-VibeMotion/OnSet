/**
 * onset skill sync：跨外部 AI Agent 目录自动同步或检查 onset-cli Skill（scopes: ['cli']，MCP +0 B）。
 */
import { currentEnvironment, Version } from './cli';
import { defineGroup } from './ops/cli';
import { bool, str } from './ops/common';
import { defineOp } from './ops/op';
import { type SkillSyncMode, syncOnsetSkill } from './skill_sync';

defineGroup({
  path: ['skill'],
  summary: '管理外部 AI Agent 的 onset-cli Skill 同步状态',
  description:
    '检测本机已存在的 ~/.codex、~/.claude、~/.gemini、~/.agents、~/.grok（或 GROK_HOME）目录，将 onset-cli Skill 同步为指向当前 @onset-vibemotion/cli 内置副本的受管软链或副本，防止外部 Agent 沿用过期指令。目录不存在则跳过，不创建。',
});

function parseMode(raw: string): SkillSyncMode {
  const val = raw.trim().toLowerCase() || 'auto';
  if (val === 'auto' || val === 'symlink' || val === 'copy') return val;
  throw new Error(`--mode 仅支持 auto / symlink / copy，收到：${raw}`);
}

defineOp({
  name: 'skill_sync',
  cli: ['skill', 'sync'],
  scopes: ['cli'],
  summary: '将内置 onset-cli Skill 同步到已存在的外部 Agent 目录（支持 --check 漂移检测）',
  description: `扫描已存在的外部 Agent 根目录（默认 ~/.codex、~/.claude、~/.gemini、~/.agents、~/.grok，可用 --home 或 ONSET_SKILL_SYNC_HOME 覆盖），
将 <agent-dir>/skills/onset-cli 维护为指向当前 @onset-vibemotion/cli 附带 skills/onset-cli 的软链（Windows 或权限受限时自动回退为受管副本）。

绝不会创建不存在的 Agent 目录，也绝不会改动其他无关技能；若目标路径已有非受管目录或文件，默认跳过并标记 unmanaged（显式传 --force 才覆盖）。
传 --check 仅检测并报告 in_sync / drifted / missing / unmanaged 状态，不写入磁盘。`,
  examples: ['skill_sync({})', 'skill_sync({"check": true})', 'skill_sync({"mode": "copy", "dry_run": true})'],
  params: {
    check: { type: 'boolean', description: '仅检查同步/漂移状态，不修改任何文件', default: false },
    dry_run: { type: 'boolean', description: '仅预览将要执行的同步操作，不写入磁盘', default: false },
    force: { type: 'boolean', description: '遇到非受管的同名 onset-cli 目录/文件时强制替换', default: false },
    mode: {
      type: 'string',
      description: '同步方式：auto（默认，优先软链失败回退副本）/ symlink / copy',
      default: 'auto',
    },
    source: { type: 'string', description: '显式指定 skills/onset-cli 源目录（默认自动探测当前 CLI 附带目录）' },
    home: { type: 'string', description: '覆盖检测用的用户主目录（默认 os.homedir() 或 ONSET_SKILL_SYNC_HOME）' },
    agents: { type: 'string', description: '逗号分隔的 Agent 目录名（默认 .codex,.claude,.gemini,.agents,.grok）' },
  },
  run: (p, { out }) => {
    const rawAgents = str(p.agents).trim();
    const agents = rawAgents
      ? rawAgents
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const report = syncOnsetSkill({
      sourceDir: str(p.source).trim() || undefined,
      homeDir: str(p.home).trim() || undefined,
      env: currentEnvironment(),
      agents,
      mode: parseMode(str(p.mode)),
      dryRun: bool(p.dry_run),
      checkOnly: bool(p.check),
      force: bool(p.force),
      cliVersion: Version,
    });
    if (report.targets.length === 0) {
      out.write(`未检测到已存在的外部 Agent 目录（已检查 ${report.home_dir}）；Skill 源：${report.source_dir}\n`);
    } else {
      const verb = report.check_only ? '检查' : report.dry_run ? '预览' : '同步';
      out.write(
        `onset-cli Skill ${verb}完成：共 ${report.summary.total} 个目录（in_sync ${report.summary.in_sync} / updated ${report.summary.updated} / drifted ${report.summary.drifted} / missing ${report.summary.missing} / unmanaged ${report.summary.unmanaged}）\n`,
      );
      for (const t of report.targets) {
        const extra = t.reason ? ` (${t.reason})` : '';
        out.write(`  - [${t.status}] ${t.agent}: ${t.target_path} [${t.kind}]${extra}\n`);
      }
    }
    return { data: report };
  },
});
