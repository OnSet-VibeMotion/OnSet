// scene_qa_probe 操作与 scene_preview_check 内嵌 QA 探针桥接（由 scene_preview.ts 顶部导入注册，不碰 cli.ts）。
import path from 'node:path';
import { goRound } from '@onset/engine/gofmt';
import * as scene from '@onset/engine/scene';
import {
  defaultSampleFrames,
  formatQAIssue,
  probeScene,
  QAProbeUnavailableError,
  writeQAProbeReportJSON,
} from '@onset/engine/sceneqa';
import { currentEnvironment } from './cli';
import { positiveDuration, str, timeout, withTimeoutSignal } from './ops/common';
import { defineOp, ParamError } from './ops/op';
import { cachedArtifact, type PreviewCache, rememberArtifact } from './preview_cache';

const maxProbeFrames = 12;

function parseProbeFrames(value: string, last: number): number[] {
  if (value.trim() === '') return defaultSampleFrames(last + 1);
  const parsed = value.split(',').map((item) => (/^[0-9]+$/.test(item.trim()) ? Number(item) : NaN));
  if (parsed.some((frame) => !Number.isSafeInteger(frame) || frame < 0 || frame > last)) {
    throw new ParamError(`frames 要用镜头内整数帧号，范围 0–${last}`);
  }
  const unique = [...new Set(parsed)].sort((a, b) => a - b);
  if (unique.length > maxProbeFrames) throw new ParamError(`frames 最多 ${maxProbeFrames} 个不同的采样点`);
  return unique;
}

defineOp({
  name: 'scene_qa_probe',
  cli: ['scene', 'qa-probe'],
  summary: '游戏引擎级几何、安全框、3D 视锥、黑帧与时序静止帧运行时探针',
  description:
    '经片场自带浏览器原生 CDP 管道快速加载镜头合成，在采样帧上检测：DOM 文字 AABB 重叠（正文 >12%、正文压字幕 >2%）、视口裁切与 window.ONSET_SCENE.safe_area 溢出（仅越过顶部广电安全边距且视口内无碰撞的页眉默认报 warn）、可选 window.__onsetQA 3D 主体视锥出画/严重裁切(>35% 或穿近面 error)/轻微擦碰(warn)/NaN 矩阵、黑帧（flatStdDev < 2.0）、多帧静止帧（最大相邻帧平均像素差 < 0.25）以及运行时未捕获异常/WebGL 上下文丢失。',
  examples: [
    'scene_qa_probe({"scene": "scenes/scene-001"})',
    'scene_qa_probe({"scene": "scenes/scene-001", "frames": "0,30,60", "report_json": "scenes/scene-001/.onset/qa-probe.json"})',
  ],
  params: {
    scene: { type: 'string', description: '镜头目录（缺省为当前目录）', default: '.', positional: 0 },
    frames: {
      type: 'string',
      description: `逗号分隔的本镜头整数帧号（最多 ${maxProbeFrames} 个；默认 0、25%、50%、75%、末帧）`,
    },
    entry: { type: 'string', description: '可选：指定合成入口 HTML 的相对路径（默认自动发现 index.html）' },
    report_json: { type: 'string', description: '把完整探针报告写成 JSON 到该路径' },
    contact_sheet: {
      type: 'string',
      description: '可选：将采样帧拼成单张带帧号与时间戳徽章的 2×3 / 2×2 联系表 PNG 写到此路径',
    },
    allow_static: {
      type: 'boolean',
      description: '显式声明静态/单帧镜头，跳过 qa.static_frame 静止帧判定',
      default: false,
    },
    strict_broadcast: {
      type: 'boolean',
      description: '开启严格广电安全区模式（顶部页眉越过顶部安全边距亦按 error 阻断）',
      default: false,
    },
    timeout: timeout('20s', '本次探针'),
  },
  run: async (p, { out, signal }) => {
    const dir = str(p.scene) || '.';
    const s = scene.load(dir);
    const { fps, widthPx, heightPx } = scene.sceneCanvas(s);
    const last = Math.max(0, goRound(s.duration_seconds * fps) - 1);
    const frames = parseProbeFrames(str(p.frames), last);
    const timeoutNs = positiveDuration(p.timeout, 'timeout');
    const effectiveSignal = withTimeoutSignal(signal, timeoutNs);
    const report = await probeScene({
      sceneDir: s.directory,
      entry: str(p.entry) || undefined,
      frames,
      fps,
      widthPx,
      heightPx,
      durationSeconds: s.duration_seconds,
      allowStatic: p.allow_static === true,
      strictBroadcast: p.strict_broadcast === true,
      contactSheetPath: str(p.contact_sheet) || undefined,
      env: currentEnvironment(),
      signal: effectiveSignal,
      timeoutMs: Math.max(1000, Math.ceil(timeoutNs / 1e6)),
    });
    const reportPath = str(p.report_json);
    if (reportPath !== '') {
      writeQAProbeReportJSON(report, reportPath);
    }
    for (const warn of report.warnings.slice(0, 5)) {
      out.write(`警告：${formatQAIssue(warn)}\n`);
    }
    if (report.warnings.length > 5) {
      out.write(`另有 ${report.warnings.length - 5} 条探针警告。\n`);
    }
    if (!report.ok) {
      const lines = report.errors.map(formatQAIssue);
      const tail = reportPath !== '' ? `\n完整探针报告：${reportPath}` : '';
      throw new Error(
        `几何/视锥 QA 探针未通过（${report.errors.length} 项阻断）：\n  - ${lines.join('\n  - ')}${tail}`,
      );
    }
    out.write(
      `几何/视锥 QA 探针通过：${report.frames_checked.length} 帧（${report.elapsed_ms}ms，${report.warnings.length} 条警告）。\n`,
    );
    if (reportPath !== '') out.write(`探针报告：${reportPath}\n`);
    if (report.contact_sheet) {
      out.write(
        `探针联系表：${report.contact_sheet.path}（${report.contact_sheet.columns}×${report.contact_sheet.rows}，${report.contact_sheet.tiles.length} 格）\n`,
      );
    }
    return { data: report };
  },
});

export interface PreviewQASummary {
  available: boolean;
  reused: boolean;
  warnings: string[];
  reportPath: string;
}

/**
 * 供 scene_preview_check 在 hyperframes check 之后自动调用：复用缓存或运行一次快速几何/视锥探针。
 * 发现阻断级问题（errors）立即抛错打回渲染器，省去无效截屏与 VLM 审片；若处于无 CDP 的测试桩环境则安全降级。
 */
export async function runPreviewQA(opts: {
  s: scene.Scene;
  frames: number[];
  fps: number;
  widthPx: number;
  heightPx: number;
  env: Record<string, string>;
  artifacts: string;
  key: string;
  cache: PreviewCache;
  outputDir: () => string;
  signal: AbortSignal;
}): Promise<PreviewQASummary> {
  const { s, frames, fps, widthPx, heightPx, env, artifacts, key, cache, outputDir, signal } = opts;
  const cachedFile = cachedArtifact(artifacts, cache.qa);
  const cachedFrames = Array.isArray(cache.qa?.frames)
    ? cache.qa.frames.filter((item): item is number => Number.isInteger(item))
    : [];
  const cachedFrameSet = new Set(cachedFrames);
  const coversRequested = cachedFrames.length > 0 && frames.every((frame) => cachedFrameSet.has(frame));
  if (
    cachedFile !== '' &&
    coversRequested &&
    Array.isArray(cache.qa?.errors) &&
    Array.isArray(cache.qa?.warnings) &&
    cache.qa.errors.every((item) => typeof item === 'string') &&
    cache.qa.warnings.every((item) => typeof item === 'string')
  ) {
    if (cache.qa.errors.length > 0) {
      throw new Error(`几何/视锥 QA 探针未通过：\n  - ${cache.qa.errors.join('\n  - ')}\n完整探针报告：${cachedFile}`);
    }
    return { available: true, reused: true, warnings: cache.qa.warnings, reportPath: cachedFile };
  }
  const mergedFrames = [...new Set([...cachedFrames, ...frames])].sort((a, b) => a - b);
  try {
    const report = await probeScene({
      sceneDir: s.directory,
      frames: mergedFrames,
      fps,
      widthPx,
      heightPx,
      durationSeconds: s.duration_seconds,
      env,
      signal,
    });
    const reportPath = path.join(outputDir(), 'qa-probe.json');
    writeQAProbeReportJSON(report, reportPath);
    const errors = report.errors.map(formatQAIssue);
    const warnings = report.warnings.map(formatQAIssue);
    if (errors.length > 0) {
      throw new Error(`几何/视锥 QA 探针未通过：\n  - ${errors.join('\n  - ')}\n完整探针报告：${reportPath}`);
    }
    if (key) {
      cache.qa = { ...rememberArtifact(artifacts, reportPath), errors, warnings, frames: report.frames_checked };
    }
    return { available: true, reused: false, warnings, reportPath };
  } catch (err) {
    if (err instanceof QAProbeUnavailableError) {
      return { available: false, reused: false, warnings: [], reportPath: '' };
    }
    throw err;
  }
}
