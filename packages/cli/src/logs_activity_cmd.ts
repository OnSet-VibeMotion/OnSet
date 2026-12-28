/**
 * 项目活动账本命令行入口（`onset logs activity list|diff|rollback`）。
 *
 * - 挂在既有 `logs` 命令组下，由 `logs_cmd.ts` 侧效应导入，零触碰 `cli.ts` 与 `review_cmd.ts`；
 * - scopes 固定为 `['cli']`，不进入编排/渲染器 MCP 工具表（保持 compact MCP +0 B 零膨胀）；
 * - 复用全局 `--json` 包装机制，输出单条结构化 JSON。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as activity from '@onset/engine/activity';
import { defineGroup } from './ops/cli';
import { bool, num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

defineGroup({
  path: ['logs', 'activity'],
  summary: '查看项目活动账本、差异与单步原子撤回',
  description:
    '读取 <project>/.onset/activity/ 下的内容寻址活动快照，支持按时间倒序列出活动、生成纯 TS Unified Diff 以及带外部冲突检测的原子撤回。',
});

function resolveProjectDir(rawProject: string): string {
  const dir = rawProject.trim() !== '' ? path.resolve(rawProject.trim()) : process.cwd();
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new ParamError(`项目目录不存在或不是文件夹：${rawProject || dir}`);
  }
  return dir;
}

defineOp({
  name: 'logs_activity_list',
  cli: ['logs', 'activity', 'list'],
  scopes: ['cli'],
  summary: '按时间倒序列出项目 Agent 活动记录与可撤回状态',
  description:
    '列出项目 .onset/activity/manifest.json 中的全部或最近 N 条活动记录，显示改动文件数、增删行数与撤回状态。',
  examples: ['logs_activity_list({})', 'logs_activity_list({"project": ".", "limit": 20})'],
  params: {
    project: {
      type: 'string',
      positional: 0,
      description: '项目根目录（留空默认当前目录）',
    },
    limit: {
      type: 'integer',
      description: '最多返回的活动条数（正整数，默认全部）',
    },
  },
  run: (p, { out }) => {
    const projectRoot = resolveProjectDir(str(p.project));
    const limit = num(p.limit);
    if (limit < 0) throw new ParamError('--limit 不能为负数');
    const activities = activity.listActivities(projectRoot, limit > 0 ? { limit } : {});
    if (activities.length === 0) {
      out.write('暂无活动记录。\n');
    } else {
      for (const item of activities) {
        const added = item.files.reduce((sum, f) => sum + f.linesAdded, 0);
        const removed = item.files.reduce((sum, f) => sum + f.linesRemoved, 0);
        const tag = item.revertedBy ? ` [已撤回:${item.revertedBy}]` : item.canRollback ? ' [可撤回]' : '';
        out.write(
          `${item.id}  ${item.timestamp}  [${item.actor}] ${item.action}  ${item.summary} (${item.files.length} files, +${added}/-${removed})${tag}\n`,
        );
      }
    }
    return { data: { project: projectRoot, activities } };
  },
});

defineOp({
  name: 'logs_activity_diff',
  cli: ['logs', 'activity', 'diff'],
  scopes: ['cli'],
  summary: '查看指定活动记录的纯 TS 统一差异（Unified Diff）',
  description: '从内容寻址快照池读取改动前后的文本内容，生成不依赖 git 二进制文件的统一差异片段。',
  examples: [
    'logs_activity_diff({"id": "act-001"})',
    'logs_activity_diff({"project": ".", "id": "act-001", "max_lines": 200})',
  ],
  params: {
    project: {
      type: 'string',
      positional: 0,
      description: '项目根目录（留空默认当前目录）',
    },
    id: {
      type: 'string',
      required: true,
      description: '活动记录 ID',
    },
    max_lines: {
      type: 'integer',
      description: '单文件最大输出 diff 行数（默认 400）',
    },
  },
  run: (p, { out }) => {
    const projectRoot = resolveProjectDir(str(p.project));
    const entryId = str(p.id).trim();
    if (!entryId) throw new ParamError('缺少必需参数 --id');
    const maxLines = num(p.max_lines);
    if (maxLines < 0) throw new ParamError('--max-lines 不能为负数');
    const diff = activity.getActivityDiff(projectRoot, entryId, maxLines > 0 ? { maxLines } : {});
    for (const file of diff.files) {
      if (file.binary || file.oversized) {
        out.write(`# ${file.path} (${file.status}) — 已跳过（${file.skippedReason ?? 'binary/oversized'}）\n`);
        continue;
      }
      if (file.unified) {
        out.write(file.unified);
      } else {
        out.write(`# ${file.path} (${file.status}) — 无文本差异\n`);
      }
    }
    return { data: { project: projectRoot, ...diff } };
  },
});

defineOp({
  name: 'logs_activity_rollback',
  cli: ['logs', 'activity', 'rollback'],
  scopes: ['cli'],
  summary: '原子撤回指定活动记录（检测外部改动冲突，支持 --force 强制覆盖）',
  description:
    '校验目标文件当前磁盘 SHA-256 与记录时是否一致；存在外部改动且未传 --force 时拒绝部分撤回并列出冲突文件。撤回成功后追加一条可审计、可逆的 rollback 活动记录。',
  examples: [
    'logs_activity_rollback({"id": "act-001"})',
    'logs_activity_rollback({"project": ".", "id": "act-001", "force": true})',
  ],
  params: {
    project: {
      type: 'string',
      positional: 0,
      description: '项目根目录（留空默认当前目录）',
    },
    id: {
      type: 'string',
      required: true,
      description: '要撤回的活动记录 ID',
    },
    force: {
      type: 'boolean',
      description: '忽略外部改动冲突并强制撤回',
    },
  },
  run: (p, { out }) => {
    const projectRoot = resolveProjectDir(str(p.project));
    const entryId = str(p.id).trim();
    if (!entryId) throw new ParamError('缺少必需参数 --id');
    const force = bool(p.force);
    const result = activity.rollbackActivity(projectRoot, entryId, { force, actor: 'cli' });
    if (!result.ok && result.conflict) {
      throw new Error(`撤回冲突（以下文件已被外部修改）：${result.conflictedFiles.join(', ')}；如确认覆盖请加 --force`);
    }
    const restored = result.restoredFiles ?? [];
    out.write(
      `已撤回活动 ${result.entryId}（恢复 ${restored.length} 个文件，新记录 ${result.rollbackEntry?.id ?? ''}）。\n`,
    );
    return { data: { project: projectRoot, ...result } };
  },
});
