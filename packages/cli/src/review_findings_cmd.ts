/**
 * CLI findings closure ledger commands (`onset review findings list|add|settle`).
 * Scopes: ['cli'] only (+0 B compact MCP core delta).
 * Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).
 */
import * as sceneqa from '@onset/engine/sceneqa';
import { defineGroup } from './ops/cli';
import { bool, str } from './ops/common';
import { defineOp } from './ops/op';

defineGroup({
  path: ['review', 'findings'],
  summary: '审片问题闭环账本（findings.json）',
  description:
    '管理规范 ID（source:shot:key[@place]）的审片问题状态机（open -> note | repair | dismissed | explained | left），保留只追加 history 并显式追踪 unverified 检查缺口。',
});

function parseFramesFlag(raw: string): [number, number] | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const match = /^(\d+):(\d+)$/.exec(trimmed);
  if (!match) throw new Error(`frames 格式无效：${trimmed}（期望 start:end，例如 12:24）`);
  const a = Number(match[1]);
  const b = Number(match[2]);
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b < a) {
    throw new Error(`frames 区间无效：${trimmed}（需要 0 <= start <= end）`);
  }
  return [a, b];
}

/** Called once from review_lookdev_cmd.ts so review_cmd.ts and cli.ts stay untouched. */
export function registerReviewFindingsCommands(): void {
  defineOp({
    name: 'review_findings_list',
    cli: ['review', 'findings', 'list'],
    scopes: ['cli'],
    summary: '列出 findings.json 闭环账本条目与未验证缺口统计',
    description:
      '读取指定 findings.json（或目录）中的规范问题账本，支持按 --shot（整片问题传 -）、--state（open/note/repair/dismissed/explained/left）与 --source（如 qc、tile、cont、unverified）过滤。\n输出匹配条数、open 与 unverified 缺口计数及 all_verified_and_closed 汇总，并在结构化结果中返回完整条目与 tally 供脚本或 Agent 门禁判定。',
    examples: ['review_findings_list({"ledger": "findings.json", "state": "open"})'],
    params: {
      ledger: { type: 'string', description: 'findings.json 文件路径或所在目录', default: '.', positional: 0 },
      shot: { type: 'string', description: '按镜头 ID 过滤（整片问题用 -）' },
      state: {
        type: 'string',
        description: '按状态过滤',
        enum: ['open', 'note', 'repair', 'dismissed', 'explained', 'left'],
      },
      source: { type: 'string', description: '按来源过滤（如 qc、tile、cont、unverified）' },
    },
    run: (p, { out }) => {
      const target = str(p.ledger) || '.';
      const stateRaw = str(p.state);
      const ledger = sceneqa.loadFindingsLedger(target);
      const items = sceneqa.listFindings(target, {
        ...(str(p.shot) ? { shot: str(p.shot) } : {}),
        ...(stateRaw ? { state: stateRaw as sceneqa.FindingState } : {}),
        ...(str(p.source) ? { source: str(p.source) } : {}),
      });
      const tally = sceneqa.tallyFindings(ledger);
      out.write(
        `问题账本：匹配 ${items.length}/${tally.total} 条（open=${tally.open_count}, unverified=${tally.unverified_count}, closed=${tally.all_verified_and_closed}）\n`,
      );
      for (const item of items) {
        out.write(`  - [${item.state}] ${item.id} (${item.level}) ${item.text}\n`);
      }
      return { data: { path: sceneqa.resolveFindingsLedgerPath(target), items, tally } };
    },
  });

  defineOp({
    name: 'review_findings_add',
    cli: ['review', 'findings', 'add'],
    scopes: ['cli'],
    summary: '向 findings.json 新增或更新一条问题（或显式记录 unverified 缺口）',
    description:
      '按规范 ID（source:shot:key[@place]）写入 findings.json：同 ID 已存在时会保留只追加 history，新 --version 重复命中会重新打开为 open。\n传入 --unverified 时显式记录未验证检查缺口（配合 --why 说明跳过/失败原因），避免「未测/跳过」被误判为通过；可选 --frames（start:end）与 --continuity-json 附着帧区间和 4 维连贯度判断。',
    examples: [
      'review_findings_add({"ledger": "findings.json", "source": "qc", "shot": "S1", "key": "flicker", "text": "Lamp flickers"})',
      'review_findings_add({"ledger": "findings.json", "source": "tile", "shot": "S2", "key": "r0_c1", "text": "Tile skipped", "unverified": true, "why": "crop timeout"})',
    ],
    params: {
      ledger: { type: 'string', description: 'findings.json 文件路径或所在目录', default: '.' },
      source: { type: 'string', description: '问题来源（不含冒号，如 qc、tile、cont）', required: true },
      shot: { type: 'string', description: '镜头 ID（整片问题传 -）', default: '-' },
      key: { type: 'string', description: '问题键名', required: true },
      text: { type: 'string', description: '问题描述', required: true },
      place: { type: 'string', description: '可选：画面位置标识（拼入 @place）' },
      level: { type: 'string', description: '严重级别', default: 'report', enum: ['report', 'address'] },
      version: { type: 'string', description: '发现问题的版本标识；新版本重复命中会保留 history 并重开' },
      frames: { type: 'string', description: '可选帧区间 start:end' },
      unverified: { type: 'boolean', description: '显式记为 unverified 缺口（跳过/未测 != 通过）', default: false },
      why: { type: 'string', description: 'unverified 缺口原因' },
      continuity_json: { type: 'string', description: '可选：CONT 4 维连贯度 JSON', fileRef: true },
    },
    run: (p, { out }) => {
      const target = str(p.ledger) || '.';
      const frames = parseFramesFlag(str(p.frames));
      const shot = str(p.shot) === '-' ? null : str(p.shot);
      const continuityRaw = str(p.continuity_json).trim();
      const continuity = continuityRaw
        ? sceneqa.validateContinuityJudgement(JSON.parse(continuityRaw) as unknown)
        : undefined;
      const item = bool(p.unverified)
        ? sceneqa.recordUnverifiedGap(target, {
            check: str(p.source),
            shot,
            key: str(p.key),
            text: str(p.text),
            why: str(p.why).trim() || str(p.text),
            frames,
            version: str(p.version) || undefined,
          })
        : sceneqa.addFinding(target, {
            source: str(p.source),
            shot,
            key: str(p.key),
            text: str(p.text),
            place: str(p.place) || undefined,
            level: (str(p.level) || 'report') as sceneqa.FindingLevel,
            frames,
            version: str(p.version) || undefined,
            continuity,
          });
      out.write(`已记录：${item.id} [${item.state}]\n`);
      return { data: { path: sceneqa.resolveFindingsLedgerPath(target), item } };
    },
  });

  defineOp({
    name: 'review_findings_settle',
    cli: ['review', 'findings', 'settle'],
    scopes: ['cli'],
    summary: '流转 findings.json 条目状态并向 history 追加审计记录',
    description:
      '按规范 ID 将 findings.json 中的条目从当前状态流转为 note、repair、dismissed、explained 或 left，并强制记录裁决来源（--by）与理由（--why）到只追加 history 中。\n返修场景可附带 --note（给制作者的说明）、--after（复验结论：cured/still/unverified）与 --after-version，保证每一条关闭或遗留问题都可审计、可追溯。',
    examples: [
      'review_findings_settle({"id": "qc:S1:flicker", "state": "explained", "by": "rule", "why": "planned strobe"})',
    ],
    params: {
      id: { type: 'string', description: '规范问题 ID（source:shot:key[@place]）', required: true, positional: 0 },
      state: {
        type: 'string',
        description: '目标终态/处理态',
        required: true,
        enum: ['note', 'repair', 'dismissed', 'explained', 'left'],
      },
      by: { type: 'string', description: '裁决来源（如 rule、judge-name、operator）', required: true },
      why: { type: 'string', description: '裁决理由', required: true },
      ledger: { type: 'string', description: 'findings.json 文件路径或所在目录', default: '.' },
      note: { type: 'string', description: '可选：给制作者的返修说明' },
      after: { type: 'string', description: '可选：返修后复验结论', enum: ['cured', 'still', 'unverified'] },
      after_version: { type: 'string', description: '可选：复验版本' },
    },
    run: (p, { out }) => {
      const target = str(p.ledger) || '.';
      const afterRaw = str(p.after);
      const item = sceneqa.settleFinding(target, {
        id: str(p.id),
        state: str(p.state) as sceneqa.FindingSettlementState,
        by: str(p.by),
        why: str(p.why),
        ...(str(p.note) ? { note: str(p.note) } : {}),
        ...(afterRaw ? { after: afterRaw as sceneqa.FindingAfterStatus } : {}),
        ...(str(p.after_version) ? { after_version: str(p.after_version) } : {}),
      });
      out.write(`已流转：${item.id} -> ${item.state}（history=${item.history.length}）\n`);
      return { data: { path: sceneqa.resolveFindingsLedgerPath(target), item } };
    },
  });
}
