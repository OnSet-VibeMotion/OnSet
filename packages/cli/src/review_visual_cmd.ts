/**
 * CLI-only Wave 19A review & media extensions (`scopes: ['cli']`, +0 B compact MCP core delta):
 * - `onset review visual-diff <ref> <cand>` (16-bit RGB 5-metric visual regression)
 * - `onset review keep-or-revert <dir> --before <path> --after <path>` (Argus + fingerprint + visual diff + rollback)
 * - Optional `--xt <xt.jpg>` flag on `onset media film-scan` without modifying `blender_cmd.ts`.
 */
import { evaluateKeepOrRevert, type KeepOrRevertReport } from '@onset/engine/argus';
import * as mediaprobe from '@onset/engine/mediaprobe';
import { currentEnvironment } from './cli';
import { bool, num, str } from './ops/common';
import { defineOp, findOp, type OpContext, ParamError } from './ops/op';
import { parseWindowFlag } from './review_argus_cmd';

const xtWrappedFlag = Symbol('onset.mediaFilmScan.xtWrapped');

function formatVisualDiffSummary(out: OpContext['out'], report: mediaprobe.VisualDiffReport): void {
  const s = report.summary;
  out.write(
    `16-bit RGB 视觉差异：${report.passed ? '通过' : '超限'} | 同图=${report.same_image} | ` +
      `${report.width}x${report.height} (${report.frame_count} 帧)\n` +
      `  largest_block=${s.largest_block} (<= ${report.bounds.largest_block}) | ` +
      `mean_block=${s.mean_block} (<= ${report.bounds.mean_block}) | ` +
      `mean_pixel=${s.mean_pixel} (<= ${report.bounds.mean_pixel}) | ` +
      `far_pixels=${s.far_pixels}% (<= ${report.bounds.far_pixels}%) | ` +
      `flicker=${s.flicker} (<= ${report.bounds.flicker})\n`,
  );
}

function formatKeepOrRevertSummary(out: OpContext['out'], report: KeepOrRevertReport): void {
  out.write(
    `Keep-or-Revert 判定：${report.verdict.toUpperCase()} | Argus=${report.argus.pass ? 'PASS' : 'FAIL'} | ` +
      `同图=${report.visualDiff.same_image} | 帧数=${report.visualDiff.frame_count}\n`,
  );
  for (const r of report.reasons) out.write(`  • [${r.code}] ${r.message}\n`);
  for (const rb of report.rollbacks) {
    if (rb.kind === 'activity') {
      out.write(
        `  ↩ Activity 回滚 (${rb.entryId})：${rb.dryRun ? 'dry-run 未执行' : rb.result?.ok ? '已恢复' : '冲突未执行'}\n`,
      );
    } else {
      out.write(
        `  ↩ Blender 检查点恢复 (${rb.checkpointId})：${rb.dryRun ? 'dry-run 未执行' : '已恢复'} -> ${rb.target}\n`,
      );
    }
  }
}

/** Idempotently attaches `--xt <xt.jpg|png>` support to `media_film_scan` without editing `blender_cmd.ts`. */
export function enhanceMediaFilmScanWithXt(): void {
  const op = findOp('media_film_scan');
  if (!op || (op as unknown as Record<symbol, unknown>)[xtWrappedFlag]) return;
  (op as unknown as Record<symbol, unknown>)[xtWrappedFlag] = true;
  op.params.xt = {
    type: 'string',
    description: '可选 X-T 三行水平缝隙扫描图输出路径（.jpg/.png）与 monotonic-safe 跳变检测',
    default: '',
  };
  const origRun = op.run;
  op.run = async (p, ctx) => {
    const baseResult = await origRun(p, ctx);
    const xtPath = str(p.xt).trim();
    if (!xtPath) return baseResult;
    const toolchain = mediaprobe.newToolchain(currentEnvironment());
    const xtReport = await mediaprobe.runXtSlitScan(toolchain, str(p.input), {
      scanWidth: num(p.width) || mediaprobe.DefaultXtScanWidth,
      xtPath,
      signal: ctx.signal,
    });
    ctx.out.write(
      `X-T 缝隙扫描图：${xtReport.xt_path ?? xtPath}（异常帧：${xtReport.flagged_frames.join(', ') || '无'}）\n`,
    );
    const baseData = (
      baseResult && typeof baseResult.data === 'object' && baseResult.data !== null ? baseResult.data : {}
    ) as Record<string, unknown>;
    return { data: { ...baseData, xt: xtReport.xt_path ?? xtPath, xt_slitscan: xtReport } };
  };
}

/** Called once by `registerReviewArgusCommands()`; keeps compact MCP core untouched (+0 B). */
export function registerReviewVisualCommands(): void {
  enhanceMediaFilmScanWithXt();

  defineOp({
    name: 'review_visual_diff',
    cli: ['review', 'visual-diff'],
    summary: '单遍 16-bit RGB（rgb48le）5 指标视觉回归对比与同图短路',
    description:
      '不经 YUV 混色，在 16-bit RGB 域计算 largest_block / mean_block / mean_pixel / far_pixels / flicker 五项回归指标与同图短路（mean < 0.10 且 peak <= 2）。',
    examples: [
      'review_visual_diff({"ref": "before.png", "cand": "after.png"})',
      'review_visual_diff({"ref": "before.mp4", "cand": "after.mp4", "strict": true})',
    ],
    scopes: ['cli'],
    params: {
      ref: { type: 'string', description: '参考图片或视频路径', required: true, positional: 0 },
      cand: { type: 'string', description: '候选图片或视频路径', required: true, positional: 1 },
      largest_block: {
        type: 'number',
        description: 'largest_block 阈值（默认 2.0）',
        default: mediaprobe.DefaultVisualDiffBounds.largest_block,
      },
      mean_block: {
        type: 'number',
        description: 'mean_block 阈值（默认 0.5）',
        default: mediaprobe.DefaultVisualDiffBounds.mean_block,
      },
      mean_pixel: {
        type: 'number',
        description: 'mean_pixel 阈值（默认 1.0）',
        default: mediaprobe.DefaultVisualDiffBounds.mean_pixel,
      },
      far_pixels: {
        type: 'number',
        description: 'far_pixels 百分比阈值（默认 0.5）',
        default: mediaprobe.DefaultVisualDiffBounds.far_pixels,
      },
      flicker: {
        type: 'number',
        description: 'flicker 阈值（默认 2.0）',
        default: mediaprobe.DefaultVisualDiffBounds.flicker,
      },
      strict: { type: 'boolean', description: '任一指标超出阈值时以非零退出码失败', default: false },
    },
    run: async (p, { out, signal }) => {
      const toolchain = mediaprobe.newToolchain(currentEnvironment());
      const report = await mediaprobe.compareVisualDiff(toolchain, str(p.ref), str(p.cand), {
        bounds: {
          largest_block: num(p.largest_block),
          mean_block: num(p.mean_block),
          mean_pixel: num(p.mean_pixel),
          far_pixels: num(p.far_pixels),
          flicker: num(p.flicker),
        },
        signal,
      });
      formatVisualDiffSummary(out, report);
      if (bool(p.strict) && !report.passed) {
        throw new Error(
          `视觉回归对比未通过（largest_block=${report.summary.largest_block}, flicker=${report.summary.flicker}）`,
        );
      }
      return { data: report };
    },
  });

  defineOp({
    name: 'review_keep_or_revert',
    cli: ['review', 'keep-or-revert'],
    summary: 'Keep-or-Revert 原子返修把关门（串联 Argus + 指纹窗口 + 5 指标视觉 diff + 自动回滚）',
    description:
      '对返修前后产物执行 Argus 零渲染预检、可选帧窗口外指纹回归校验与 16-bit RGB 5 指标视觉 diff；判定为 revert 时可自动调用 Wave 18B Activity 回滚或 Blender 检查点恢复。',
    examples: [
      'review_keep_or_revert({"dir": "scenes/scene-001", "before": "before.png", "after": "after.png"})',
      'review_keep_or_revert({"dir": "scenes/scene-001", "before": "before.mp4", "after": "after.mp4", "window": "10:24", "dry_run": true})',
    ],
    scopes: ['cli'],
    params: {
      dir: { type: 'string', description: '镜头或项目目录', default: '.', positional: 0 },
      before: { type: 'string', description: '返修前参考图片或视频路径', required: true },
      after: { type: 'string', description: '返修后候选图片或视频路径', required: true },
      window: { type: 'string', description: '允许变化的帧窗口（格式 start:end）', default: '' },
      baseline: { type: 'string', description: '基线指纹 JSON 路径（auto 读取默认基线）', default: '' },
      revert_entry: { type: 'string', description: 'verdict=revert 时自动回滚的 Activity 记录 ID', default: '' },
      project_root: { type: 'string', description: 'Activity 回滚对应的项目根目录（默认同 dir）', default: '' },
      checkpoint: { type: 'string', description: 'verdict=revert 时自动恢复的 Blender 检查点 ID', default: '' },
      checkpoint_target: { type: 'string', description: 'Blender 检查点恢复目标 .blend 文件', default: '' },
      strict_bounds: { type: 'boolean', description: '任一 5 指标越界即判定 revert', default: false },
      dry_run: { type: 'boolean', description: '仅评估判定，不执行实际回滚', default: false },
    },
    run: async (p, { out, signal }) => {
      let window;
      try {
        window = parseWindowFlag(str(p.window));
      } catch (err) {
        throw new ParamError((err as Error).message);
      }
      const report = await evaluateKeepOrRevert(str(p.dir) || '.', {
        before: str(p.before),
        after: str(p.after),
        ...(window ? { window } : {}),
        ...(str(p.baseline).trim() ? { baselineFingerprint: str(p.baseline).trim() } : {}),
        ...(str(p.revert_entry).trim() ? { revertEntry: str(p.revert_entry).trim() } : {}),
        ...(str(p.project_root).trim() ? { projectRoot: str(p.project_root).trim() } : {}),
        ...(str(p.checkpoint).trim() ? { checkpoint: str(p.checkpoint).trim() } : {}),
        ...(str(p.checkpoint_target).trim() ? { checkpointTarget: str(p.checkpoint_target).trim() } : {}),
        strictVisualBounds: bool(p.strict_bounds),
        dryRun: bool(p.dry_run),
        env: currentEnvironment(),
        signal,
      });
      formatKeepOrRevertSummary(out, report);
      return { data: report };
    },
  });
}
