/**
 * CLI review extensions for the unified Argus white-box critic suite and shot state fingerprinting.
 * Registered by review_cmd.ts with `scopes: ['cli']` to preserve +0 B compact MCP core delta.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  type ArgusIssue,
  type ArgusMode,
  type ArgusSuiteReport,
  compareShotFingerprints,
  computeShotFingerprint,
  type FingerprintComparison,
  type FrameWindow,
  loadBaselineFingerprint,
  loadShotFingerprint,
  runArgusSuite,
  saveShotFingerprint,
} from '@onset/engine/argus';
import { routeCutaway, validateMechanismSpec } from '@onset/engine/cutaway';
import { currentEnvironment } from './cli';
import { bool, str } from './ops/common';
import { defineOp, type OpContext } from './ops/op';
import { detectBlenderForReview } from './review_pose_cmd';
import { registerReviewVisualCommands } from './review_visual_cmd';

const MechanismCandidates = ['mechanism-spec.json', 'mechanism_spec.json'] as const;

function needsBlenderProbe(targetDir: string): boolean {
  const root = path.resolve(targetDir);
  for (const name of MechanismCandidates) {
    const filePath = path.join(root, name);
    try {
      if (!fs.statSync(filePath).isFile()) continue;
      const spec = validateMechanismSpec(JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown);
      return routeCutaway(spec, { blenderAvailable: false }).fallbackReason !== null;
    } catch {
      return false;
    }
  }
  return false;
}

export function parseWindowFlag(raw: string): FrameWindow | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const match = /^(\d+):(\d+)$/.exec(trimmed);
  if (!match) throw new Error(`window 格式无效：${trimmed}（期望 start:end，例如 10:24）`);
  const startFrame = Number(match[1]);
  const endFrame = Number(match[2]);
  if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || endFrame < startFrame) {
    throw new Error(`window 帧区间无效：${trimmed}（需要 0 <= start <= end）`);
  }
  return { startFrame, endFrame };
}

function formatIssue(issue: ArgusIssue): string {
  const loc = [
    issue.file,
    issue.line !== undefined ? `L${issue.line}` : '',
    issue.frame !== undefined ? `F${issue.frame}` : '',
  ]
    .filter(Boolean)
    .join(':');
  return `[${issue.check}/${issue.code}]${loc ? ` ${loc}` : ''} ${issue.message}`;
}

function printArgusSummary(out: OpContext['out'], report: ArgusSuiteReport): void {
  const status = report.pass ? '通过' : '未通过';
  out.write(
    `Argus [${report.mode}]：${status} | 评分 ${report.score}/100 | ` +
      `执行 ${report.checksRun.length} 项 | 跳过 ${report.skippedChecks.length} 项 | ` +
      `阻塞 ${report.blockingIssues.length} | 警告 ${report.warnings.length} | ${report.elapsedMs}ms\n`,
  );
  for (const check of report.checksRun) {
    out.write(
      `  • ${check.check}: ${check.pass ? 'PASS' : 'FAIL'} (${check.source}, ` +
        `blocking=${check.blockingCount}, warnings=${check.warningCount}, ${check.elapsedMs}ms)\n`,
    );
  }
  for (const issue of report.blockingIssues.slice(0, 30)) {
    out.write(`  ✗ ${formatIssue(issue)}\n`);
  }
  if (report.blockingIssues.length > 30) {
    out.write(`  …另有 ${report.blockingIssues.length - 30} 条阻塞项\n`);
  }
  for (const warning of report.warnings.slice(0, 15)) {
    out.write(`  ! ${formatIssue(warning)}\n`);
  }
  if (report.warnings.length > 15) {
    out.write(`  …另有 ${report.warnings.length - 15} 条警告\n`);
  }
}

function printComparison(out: OpContext['out'], comparison: FingerprintComparison): void {
  const windowLabel = comparison.allowedWindow
    ? `${comparison.allowedWindow.startFrame}:${comparison.allowedWindow.endFrame}`
    : '无';
  out.write(
    `基线对比：${comparison.pass ? '通过' : '发现越界漂移'} | 允许窗口=${windowLabel} | ` +
      `窗口内变更=${comparison.inWindowChangedFrames.length} 帧 | ` +
      `窗口外漂移=${comparison.outOfWindowDrifts.length} 帧 | 文件差异=${comparison.fileDiffs.length}\n`,
  );
  for (const drift of comparison.outOfWindowDrifts.slice(0, 20)) {
    out.write(`  ✗ 窗口外漂移 F${drift.frame}: ${drift.beforeHash ?? 'null'} -> ${drift.afterHash ?? 'null'}\n`);
  }
  if (comparison.outOfWindowDrifts.length > 20) {
    out.write(`  …另有 ${comparison.outOfWindowDrifts.length - 20} 个漂移帧\n`);
  }
  for (const diff of comparison.unattributedFileDiffs.slice(0, 20)) {
    out.write(`  ✗ 无法归属到帧窗口的文件变化：${diff.path} (${diff.status})\n`);
  }
  if (comparison.unattributedFileDiffs.length > 20) {
    out.write(`  …另有 ${comparison.unattributedFileDiffs.length - 20} 个未归属文件变化\n`);
  }
}

/** Called once by review_cmd.ts; keeps compact MCP core untouched (+0 B). */
export function registerReviewArgusCommands(): void {
  defineOp({
    name: 'review_argus',
    cli: ['review', 'argus'],
    summary: '统一 Argus 白盒质检套件（默认毫秒级零渲染 preflight，可选 full 模式）',
    description:
      '自动发现目标目录中的合成源码、plan/storyboard、safe-zone、camera/trajectory、feet、pose-contact、mechanism-spec 与渲染成片/帧序列，复用既有白盒检查器输出统一报告。preflight 模式只跑纯 CPU 检查；full 模式追加渲染后 film-scan。',
    examples: [
      'review_argus({"dir": ".", "mode": "preflight"})',
      'review_argus({"dir": "scenes/scene-001", "mode": "full", "strict": true})',
    ],
    scopes: ['cli'],
    params: {
      dir: { type: 'string', description: '要检查的镜头或项目目录，缺省为当前目录', default: '.', positional: 0 },
      mode: {
        type: 'string',
        description: '检查模式：preflight（零渲染纯 CPU）或 full（含渲染后 film-scan）',
        default: 'preflight',
        enum: ['preflight', 'full'],
      },
      strict: { type: 'boolean', description: '严格模式：存在警告时也判未通过', default: false },
    },
    run: async (p, { out, signal }) => {
      const targetDir = str(p.dir) || '.';
      const mode = (str(p.mode) || 'preflight') as ArgusMode;
      const strict = bool(p.strict);
      const env = currentEnvironment();
      let blenderAvailable: boolean | undefined;
      if (needsBlenderProbe(targetDir)) {
        const detection = await detectBlenderForReview({ env, signal });
        blenderAvailable = detection.installed && detection.supported;
      }
      const report = await runArgusSuite(targetDir, {
        mode,
        strict,
        ...(blenderAvailable !== undefined ? { blenderAvailable } : {}),
        filmScan: { env },
        signal,
      });
      printArgusSummary(out, report);
      if (strict && !report.pass) {
        throw new Error(
          `Argus 严格质检未通过（score=${report.score}，blocking=${report.blockingIssues.length}，warnings=${report.warnings.length}）`,
        );
      }
      return { data: report };
    },
  });

  defineOp({
    name: 'review_fingerprint',
    cli: ['review', 'fingerprint'],
    summary: '计算跨平台确定性镜头状态指纹并验证窗口外零回归漂移',
    description:
      '按规范化文本（CRLF->LF、POSIX 排序路径）与 1e-5 浮点量化帧采样计算 SHA-256 指纹。支持 --save 原子写入 <dir>/.onset/argus-fingerprints.json，--compare <baseline.json> 与基线逐帧比对，--window <start:end> 证明窗口外帧 100% 哈希一致。',
    examples: [
      'review_fingerprint({"dir": "scenes/scene-001", "save": true})',
      'review_fingerprint({"dir": "scenes/scene-001", "compare": "scenes/scene-001/.onset/argus-fingerprints.json", "window": "10:24"})',
    ],
    scopes: ['cli'],
    params: {
      dir: { type: 'string', description: '目标镜头目录，缺省为当前目录', default: '.', positional: 0 },
      save: {
        type: 'boolean',
        description: '将当前指纹原子保存到 <dir>/.onset/argus-fingerprints.json',
        default: false,
      },
      compare: { type: 'string', description: '与指定基线指纹 JSON 对比（传 auto 时读取默认基线）', default: '' },
      window: { type: 'string', description: '允许变化的帧窗口，格式 start:end（闭区间）', default: '' },
    },
    run: (p, { out }) => {
      const targetDir = str(p.dir) || '.';
      const save = bool(p.save);
      const comparePath = str(p.compare).trim();
      const allowedWindow = parseWindowFlag(str(p.window));
      const fingerprint = computeShotFingerprint(targetDir);

      let comparison: FingerprintComparison | undefined;
      if (comparePath) {
        const baseline = comparePath === 'auto' ? loadBaselineFingerprint(targetDir) : loadShotFingerprint(comparePath);
        comparison = compareShotFingerprints(baseline, fingerprint, {
          ...(allowedWindow ? { allowedWindow } : {}),
        });
      }

      let savedPath: string | undefined;
      if (save) {
        savedPath = saveShotFingerprint(targetDir, fingerprint);
      }

      out.write(
        `镜头指纹：overall=${fingerprint.overallHash.slice(0, 16)} | ` +
          `source=${fingerprint.sourceHash.slice(0, 16)} | ` +
          `files=${fingerprint.files.length} | frames=${fingerprint.frameCount}\n`,
      );
      if (savedPath) out.write(`已保存基线：${savedPath}\n`);
      if (comparison) printComparison(out, comparison);

      return {
        data: {
          ok: true,
          fingerprint,
          ...(savedPath ? { savedPath } : {}),
          ...(comparison ? { comparison } : {}),
        },
      };
    },
  });

  registerReviewVisualCommands();
}
