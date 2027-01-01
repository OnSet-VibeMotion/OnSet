/**
 * 帧检的边缘裁切测量与音轨解析。公开导出仍从 `./frame_qc_types` 再导出，行为不变。
 */

import {
  clampFrame,
  type EdgeClipMetrics,
  type EdgeFrameResult,
  EdgeStripBytes,
  EdgeStripThickness,
  EdgeStripWidth,
  type FrameQCAudioSummary,
  type FrameQCIssue,
  type FrameQCScene,
  makeIssue,
  round3,
  type TimeInterval,
} from './frame_qc_types';
import { formatFixed, goRound } from './gofmt';
import { SilenceFloorDB } from './loudness';

function measureStrip(buf: Buffer, base: number, stdTh = 18, rangeTh = 50, gradTh = 25): EdgeClipMetrics {
  let min = 255;
  let max = 0;
  let sum = 0;
  let maxGrad = 0;
  let maxRowGrad = 0;
  const colSums = new Float64Array(EdgeStripWidth);
  for (let y = 0; y < EdgeStripThickness; y++) {
    const row = base + y * EdgeStripWidth;
    let rowGrad = 0;
    for (let x = 0; x < EdgeStripWidth; x++) {
      const v = buf[row + x];
      colSums[x] += v;
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      if (x > 0) {
        const g = Math.abs(v - buf[row + x - 1]);
        if (g > maxGrad) maxGrad = g;
        if (g > rowGrad) rowGrad = g;
      }
      if (y > 0) {
        const g = Math.abs(v - buf[row - EdgeStripWidth + x]);
        if (g > maxGrad) maxGrad = g;
      }
    }
    if (rowGrad > maxRowGrad) maxRowGrad = rowGrad;
  }
  const mean = sum / EdgeStripBytes;
  let variance = 0;
  for (let i = 0; i < EdgeStripBytes; i++) {
    const d = buf[base + i] - mean;
    variance += d * d;
  }
  const stddev = Math.sqrt(variance / EdgeStripBytes);
  const range = max - min;

  // 行间一致性与局部阶跃检测：过滤满幅暖纸渐变/纹理底噪，保留真实裁切文字与前景块。
  let colSumMean = 0;
  let maxColGrad = 0;
  let sharpColSteps = 0;
  for (let x = 0; x < EdgeStripWidth; x++) {
    const cm = colSums[x] / EdgeStripThickness;
    colSums[x] = cm;
    colSumMean += cm;
    if (x > 0) {
      const cg = Math.abs(cm - colSums[x - 1]);
      if (cg > maxColGrad) maxColGrad = cg;
      if (cg >= gradTh) sharpColSteps++;
    }
  }
  const colMeanAvg = colSumMean / EdgeStripWidth;
  let colVar = 0;
  for (let x = 0; x < EdgeStripWidth; x++) {
    const d = colSums[x] - colMeanAvg;
    colVar += d * d;
  }
  const colMeanStd = Math.sqrt(colVar / EdgeStripWidth);
  const coherent = colMeanStd >= stddev * 0.6;
  const strongStep = maxColGrad >= 40 || (maxColGrad >= 28 && sharpColSteps >= 2);
  const grazingStroke = maxColGrad >= 38 && maxRowGrad >= 95 && sharpColSteps >= 2;
  const clipped =
    stddev >= stdTh && range >= rangeTh && maxGrad >= gradTh && ((coherent && strongStep) || grazingStroke);
  return { stddev, range, maxGrad, clipped };
}

/** 分析单帧 120×16 灰度边缘拼接图（top / bottom / left / right 各 120×4）。 */
export function analyzeEdgeFrame(buf: Buffer, offset = 0): EdgeFrameResult {
  return {
    top: measureStrip(buf, offset),
    bottom: measureStrip(buf, offset + EdgeStripBytes),
    left: measureStrip(buf, offset + EdgeStripBytes * 2),
    right: measureStrip(buf, offset + EdgeStripBytes * 3),
  };
}

const reEbuIntegrated = /Integrated loudness:[\t\n\f\r ]+I:[\t ]+([+-]?\d+(?:\.\d+)?|-inf)[\t ]+LUFS/i;
const reEbuLra = /Loudness range:[\t\n\f\r ]+LRA:[\t ]+([+-]?\d+(?:\.\d+)?)[\t ]+LU/i;
const reEbuPeak = /True peak:[\t\n\f\r ]+Peak:[\t ]+([+-]?\d+(?:\.\d+)?|-inf)[\t ]+dBFS/i;
const reSilenceStart = /silence_start:[\t ]*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;
const reSilenceEnd =
  /silence_end:[\t ]*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)[\t ]*\|[\t ]*silence_duration:[\t ]*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;

function parseSignedOrInf(raw: string): number {
  return /^-inf$/i.test(raw.trim()) ? SilenceFloorDB : Math.max(SilenceFloorDB, Number(raw));
}

/** 解析 ebur128=peak=true 与 silencedetect 输出，生成音轨摘要与告警。 */
export function parseAudioQC(
  stderr: string,
  durationSeconds: number,
  fps: number,
  totalFrames: number,
  scenes: readonly FrameQCScene[],
  opts: { clipPeakDB: number; silenceMinSeconds: number },
): { summary: FrameQCAudioSummary; issues: FrameQCIssue[] } {
  const idx = stderr.lastIndexOf('Summary:');
  const tail = idx >= 0 ? stderr.slice(idx) : stderr;
  const iMatch = reEbuIntegrated.exec(tail);
  const peakMatch = reEbuPeak.exec(tail);
  const integrated = iMatch ? parseSignedOrInf(iMatch[1]) : SilenceFloorDB;
  const lra = Number(reEbuLra.exec(tail)?.[1] ?? 0);
  const truePeak = peakMatch ? parseSignedOrInf(peakMatch[1]) : SilenceFloorDB;

  const silences: TimeInterval[] = [];
  let openStart: number | null = null;
  for (const line of stderr.split(/\r?\n/)) {
    const sm = reSilenceStart.exec(line);
    if (sm) {
      openStart = Number(sm[1]);
      continue;
    }
    const em = reSilenceEnd.exec(line);
    if (em) {
      const endSec = Number(em[1]);
      const durSec = Number(em[2]);
      silences.push({
        startSeconds: openStart ?? Math.max(0, endSec - durSec),
        endSeconds: endSec,
        durationSeconds: durSec,
      });
      openStart = null;
    }
  }
  if (openStart !== null) {
    silences.push({
      startSeconds: openStart,
      endSeconds: durationSeconds,
      durationSeconds: Math.max(0, durationSeconds - openStart),
    });
  }
  const totalSilence = silences.reduce((acc, s) => acc + s.durationSeconds, 0);
  const issues: FrameQCIssue[] = [];
  const lastFrame = Math.max(0, totalFrames - 1);
  const ctx = { fps, totalFrames, scenes };

  if (truePeak > opts.clipPeakDB) {
    issues.push(
      makeIssue(ctx, {
        kind: 'audio_clip',
        severity: truePeak >= 0 ? 'fail' : 'warn',
        startFrame: 0,
        endFrame: lastFrame,
        durationSeconds,
        message: `音轨真峰值 ${formatFixed(truePeak, 2)} dBFS 超过削波告警阈值 ${formatFixed(opts.clipPeakDB, 2)} dBFS`,
        metrics: { true_peak_dbtp: round3(truePeak), threshold_db: opts.clipPeakDB },
      }),
    );
  }
  if ((durationSeconds > 0 && totalSilence >= durationSeconds * 0.98) || integrated <= -69.5) {
    issues.push(
      makeIssue(ctx, {
        kind: 'audio_silence',
        severity: 'fail',
        startFrame: 0,
        endFrame: lastFrame,
        durationSeconds,
        message: `音轨整段静音（积分响度 ${formatFixed(integrated, 1)} LUFS，静音累计 ${formatFixed(totalSilence, 2)}s）`,
        metrics: { silence_seconds: round3(totalSilence), integrated_lufs: round3(integrated) },
      }),
    );
  } else {
    for (const s of silences) {
      if (s.durationSeconds < opts.silenceMinSeconds) continue;
      const startFrame = clampFrame(goRound(s.startSeconds * fps), totalFrames);
      const endFrame = clampFrame(Math.max(startFrame, goRound(s.endSeconds * fps) - 1), totalFrames);
      issues.push(
        makeIssue(ctx, {
          kind: 'audio_silence',
          severity: 'warn',
          startFrame,
          endFrame,
          durationSeconds: s.durationSeconds,
          message: `检测到音轨长静音段（第 ${startFrame}–${endFrame} 帧，时长 ${formatFixed(s.durationSeconds, 2)}s）`,
          metrics: { silence_seconds: round3(s.durationSeconds) },
        }),
      );
    }
  }
  return {
    summary: {
      integrated_lufs: round3(integrated),
      true_peak_dbtp: round3(truePeak),
      range_lu: round3(lra),
      silence_seconds: round3(totalSilence),
    },
    issues,
  };
}
