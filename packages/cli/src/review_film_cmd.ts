/**
 * 全片级视觉连贯度、节奏呼吸与 3D 透视文字可读性质检操作（review_film / onset review film）。
 *
 * 不加入 CompactCoreOps（经 tool_search + tool_call 按需调用，+0 B 顶层紧凑 MCP Schema 增量）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '@onset/engine/fsutil';
import { marshalIndent } from '@onset/engine/gojson';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as review from '@onset/engine/review';
import * as scene from '@onset/engine/scene';
import * as sceneqa from '@onset/engine/sceneqa';
import * as schedule from '@onset/engine/schedule';
import { currentEnvironment } from './cli';
import { inProject } from './deliverables';
import { bool, num, positiveDuration, str, timeout, withTimeoutSignal } from './ops/common';
import { defineOp, ParamError } from './ops/op';

function parseShotDurations(raw: string): number[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new ParamError(`shot_durations 不是合法 JSON 数组：${err instanceof Error ? err.message : String(err)}`);
    }
    if (!Array.isArray(parsed)) throw new ParamError('shot_durations 必须是数字数组');
    return parsed.map((v, idx) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) throw new ParamError(`shot_durations[${idx}] 必须是正数`);
      return n;
    });
  }
  return trimmed.split(',').map((part) => {
    const n = Number(part.trim());
    if (!Number.isFinite(n) || n <= 0) throw new ParamError(`shot_durations 包含无效时长：${part}`);
    return n;
  });
}

function finiteThreshold(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = num(value);
  return Number.isFinite(n) ? n : fallback;
}

function durationsFromScenesDir(scenesDir: string, rootDir: string, fps: number): number[] {
  const planned = schedule.plan(scenesDir, inProject(rootDir) ? rootDir : undefined);
  const segments = review.reviewSegments(planned, fps);
  return segments.filter((s) => s.frames > 0).map((s) => s.frames / fps);
}

function resolveSceneGeometry(
  sceneDir: string,
  rootDir: string,
  explicit: { fps: number; duration: number; width: number; height: number },
): { fps: number; durationSeconds: number; widthPx: number; heightPx: number } {
  let fps = explicit.fps;
  let durationSeconds = explicit.duration;
  let widthPx = explicit.width;
  let heightPx = explicit.height;

  if (fs.existsSync(path.join(sceneDir, 'scene.json'))) {
    try {
      const loaded = scene.load(sceneDir);
      const canvas = scene.sceneCanvas(loaded);
      if (!(fps > 0)) fps = canvas.fps;
      if (!(widthPx > 0)) widthPx = canvas.widthPx;
      if (!(heightPx > 0)) heightPx = canvas.heightPx;
      if (!(durationSeconds > 0)) durationSeconds = loaded.duration_seconds;
    } catch {
      // 非标准 scene.json 时回退到 frame.md 或显式参数
    }
  }
  if ((!(fps > 0) || !(widthPx > 0) || !(heightPx > 0)) && fs.existsSync(path.join(rootDir, 'frame.md'))) {
    try {
      const canvas = scene.canvasOf(rootDir, 'frame.md');
      if (!(fps > 0)) fps = canvas.fps;
      if (!(widthPx > 0)) widthPx = canvas.widthPx;
      if (!(heightPx > 0)) heightPx = canvas.heightPx;
    } catch {
      // 忽略
    }
  }
  return {
    fps: fps > 0 ? fps : 30,
    durationSeconds: durationSeconds > 0 ? durationSeconds : 3,
    widthPx: widthPx > 0 ? widthPx : 1920,
    heightPx: heightPx > 0 ? heightPx : 1080,
  };
}

defineOp({
  name: 'review_film',
  cli: ['review', 'film'],
  summary: '全片视觉连贯度（continuity）、节奏呼吸与动效曲线（rhythm）、3D 透视文字可读性（legibility）质量门禁',
  description: `对 HTML 镜头/单舞台合成与渲染成片 MP4 执行三项量化质量门禁，输出结构化 JSON 与人类可读摘要：

  continuity   跨节拍视觉连贯度探针：无头 Chromium 沿时间轴采集可见 DOM 元素与可选 window.__onsetTrack(t)，
               自动识别视觉节拍切换边界并分类 carried / anchored / bare，豁免片尾落版与快切脉冲后计算 carryScore
  rhythm       节奏与呼吸分析：镜头时长变异系数 CV（<0.25 标红均匀幻灯片节奏）、降采样灰度静止占比与最长安静段（MAD<0.5）、
               元素轨迹动效爆发度 t80（区分干脆 expo/spring 与拖沓 linear/symmetric）
  legibility   3D/透视文字可读性与叠加安全区契约：按阅读窗评估 1080p 等效字高（默认 >=24px）、透视压扁比（默认 >=0.6）、
               视口包容与可配置安全区（字幕带/PiP 等）碰撞；支持 DOM CSS-3D 与可选 window.__onsetLegible(t)

未显式指定 continuity/rhythm/legibility 时，按输入类型自动启用全部适用项。`,
  examples: [
    'review_film({"target": "scenes/scene-001", "continuity": true, "legibility": true})',
    'review_film({"video": "production/audio/candidate.mp4", "scenes": "scenes/", "rhythm": true})',
    'review_film({"scene": "scenes/scene-001", "legibility": true, "safe_zones": "[[0,0.82,1,1]]"})',
  ],
  params: {
    target: { type: 'string', description: '可选位置参数：HTML 镜头目录或 MP4 视频文件（自动识别）', positional: 0 },
    scene: { type: 'string', description: 'HTML 镜头或单舞台目录（用于 continuity / legibility 与轨迹 t80）' },
    video: { type: 'string', description: '渲染后的 MP4 成片路径（用于 FFmpeg 降采样灰度呼吸/静止指标）' },
    scenes: { type: 'string', description: '多镜头目录（如 scenes/），自动推导各镜头时长以计算节奏 CV' },
    shot_durations: {
      type: 'string',
      description: '手动指定镜头/节拍时长秒数（逗号分隔或 JSON 数组，如 "0.9,2.4,1.2,3.1"）',
    },
    continuity: { type: 'boolean', description: '启用跨节拍视觉连贯度探针（需要 scene 目录）', default: false },
    rhythm: { type: 'boolean', description: '启用节奏变异系数 CV、呼吸静止段与动效曲线 t80 分析', default: false },
    legibility: {
      type: 'boolean',
      description: '启用 3D/透视文字可读性与安全区碰撞探针（需要 scene 目录）',
      default: false,
    },
    safe_zones: {
      type: 'string',
      description:
        '叠加安全区 JSON 数组，如 [{"name":"subtitle","rect":[0,0.82,1,1],"exempt_roles":["subtitle"]}] 或 [[0,0.82,1,1]]',
    },
    entry: { type: 'string', description: '可选：指定 scene 目录内的相对 HTML 入口文件' },
    fps: { type: 'number', description: '可选帧率覆盖值（默认自动从 scene.json / frame.md / 视频流读取）', default: 0 },
    duration: { type: 'number', description: '可选 HTML 合成时长秒数覆盖值（无 scene.json 时缺省 3s）', default: 0 },
    width: { type: 'integer', description: '可选视口宽度像素覆盖值（缺省 1920）', default: 0 },
    height: { type: 'integer', description: '可选视口高度像素覆盖值（缺省 1080）', default: 0 },
    sample_hz: { type: 'number', description: '无头浏览器采样频率 Hz（默认 6，建议 5–10）', default: 6 },
    min_carry_score: { type: 'number', description: '连贯度 carryScore 通过下限（默认 0.5）', default: 0.5 },
    min_cadence_cv: { type: 'number', description: '多镜头时长变异系数 CV 下限（默认 0.25）', default: 0.25 },
    min_em_px: { type: 'number', description: '1080p 等效字高像素下限（默认 24）', default: 24 },
    min_aspect_squash: { type: 'number', description: '3D 透视压扁比下限（默认 0.6）', default: 0.6 },
    report_json: { type: 'string', description: '可选：把完整结构化报告原子写出到该 JSON 路径' },
    strict: { type: 'boolean', description: '任一门禁未通过时以非零状态失败', default: false },
    project_root: { type: 'string', description: '项目根目录，缺省为当前目录', default: '.' },
    timeout: timeout('60s', '成片连贯度与节奏质检'),
  },
  run: async (p, { out, signal }) => {
    const rootDir = str(p.project_root) || '.';
    let sceneDir = str(p.scene).trim();
    let videoPath = str(p.video).trim();
    const target = str(p.target).trim();
    if (target) {
      if (!fs.existsSync(target)) throw new ParamError(`找不到目标路径：${target}`);
      const st = fs.statSync(target);
      if (st.isDirectory()) {
        if (!sceneDir) sceneDir = target;
      } else if (!videoPath) {
        videoPath = target;
      }
    }

    const explicitFlags = bool(p.continuity) || bool(p.rhythm) || bool(p.legibility);
    let shotDurations = parseShotDurations(str(p.shot_durations));
    const scenesDir = str(p.scenes).trim();

    const hasAnyInput = Boolean(sceneDir || videoPath || scenesDir || shotDurations.length > 0);
    const runContinuity = explicitFlags ? bool(p.continuity) : Boolean(sceneDir);
    const runLegibility = explicitFlags ? bool(p.legibility) : Boolean(sceneDir);
    const runRhythm = explicitFlags ? bool(p.rhythm) : hasAnyInput;

    if ((runContinuity || runLegibility) && !sceneDir) {
      throw new ParamError('启用 continuity 或 legibility 探针必须提供 HTML 镜头目录（target 或 scene）');
    }
    if (!hasAnyInput || (!runContinuity && !runRhythm && !runLegibility)) {
      throw new ParamError('请至少提供 target / scene / video / scenes / shot_durations 中的一项输入');
    }

    const timeoutNs = positiveDuration(p.timeout, 'timeout');
    const effectiveSignal = withTimeoutSignal(signal, timeoutNs);
    const timeoutMs = Math.max(2000, Math.ceil(timeoutNs / 1e6));
    const env = currentEnvironment();
    const sampleHz = num(p.sample_hz) > 0 ? num(p.sample_hz) : 6;

    const safeZones = str(p.safe_zones).trim() ? sceneqa.parseOverlaySafeZones(str(p.safe_zones)) : undefined;

    const geom = sceneDir
      ? resolveSceneGeometry(sceneDir, rootDir, {
          fps: num(p.fps),
          duration: num(p.duration),
          width: num(p.width),
          height: num(p.height),
        })
      : {
          fps: num(p.fps),
          durationSeconds: num(p.duration),
          widthPx: num(p.width) || 1920,
          heightPx: num(p.height) || 1080,
        };

    let continuityReport: sceneqa.ContinuityReport | undefined;
    let sampledBeatDurations: number[] = [];
    let extractedTracks: sceneqa.ElementMotionTrack[] = [];
    if (sceneDir && (runContinuity || runRhythm)) {
      const res = await sceneqa.probeContinuity({
        sceneDir,
        entry: str(p.entry) || undefined,
        fps: geom.fps,
        durationSeconds: geom.durationSeconds,
        widthPx: geom.widthPx,
        heightPx: geom.heightPx,
        sampleHz,
        minCarryScore: finiteThreshold(p.min_carry_score, 0.5),
        env,
        signal: effectiveSignal,
        timeoutMs,
      });
      extractedTracks = res.tracks;
      sampledBeatDurations = res.report.beat_durations_seconds;
      if (runContinuity) continuityReport = res.report;
    }

    let legibilityReport: sceneqa.LegibilityReport | undefined;
    if (runLegibility && sceneDir) {
      const res = await sceneqa.probeLegibility({
        sceneDir,
        entry: str(p.entry) || undefined,
        fps: geom.fps,
        durationSeconds: geom.durationSeconds,
        widthPx: geom.widthPx,
        heightPx: geom.heightPx,
        sampleHz,
        minEmHeightPx: finiteThreshold(p.min_em_px, sceneqa.DefaultMinEmHeightPx),
        minAspectSquash: finiteThreshold(p.min_aspect_squash, sceneqa.DefaultMinAspectSquash),
        safeZones,
        env,
        signal: effectiveSignal,
        timeoutMs,
      });
      legibilityReport = res.report;
    }

    let rhythmReport: sceneqa.RhythmReport | undefined;
    if (runRhythm) {
      if (shotDurations.length === 0 && scenesDir) {
        let rate = geom.fps > 0 ? geom.fps : 0;
        if (!(rate > 0) && videoPath) {
          const media = mediaprobe.newToolchain(env).probe(videoPath);
          if (media.video) rate = mediaprobe.videoFPS(media.video);
        }
        if (!(rate > 0)) rate = 30;
        shotDurations = durationsFromScenesDir(scenesDir, rootDir, rate);
      }
      if (shotDurations.length === 0 && sampledBeatDurations.length > 0) {
        shotDurations = sampledBeatDurations;
      }
      const minCadenceCv = finiteThreshold(p.min_cadence_cv, sceneqa.DefaultMinCadenceCv);
      if (videoPath) {
        const toolchain = mediaprobe.newToolchain(env);
        rhythmReport = await sceneqa.probeVideoRhythm(toolchain, videoPath, {
          fps: geom.fps > 0 ? geom.fps : undefined,
          shotDurationsSeconds: shotDurations,
          elementTracks: extractedTracks,
          minCadenceCv,
          signal: effectiveSignal,
        });
      } else {
        rhythmReport = sceneqa.analyzeRhythm(
          { shotDurationsSeconds: shotDurations, elementTracks: extractedTracks },
          { minCadenceCv },
        );
      }
    }

    const checksOk = [continuityReport?.ok, rhythmReport?.ok, legibilityReport?.ok].filter((v) => v !== undefined);
    const ok = checksOk.every(Boolean);
    const summaryParts = [continuityReport?.summary, rhythmReport?.summary, legibilityReport?.summary].filter(
      (s): s is string => Boolean(s),
    );
    const reportPath = str(p.report_json).trim();
    const payload = {
      schema_version: 1,
      ok,
      passed: ok,
      ...(sceneDir ? { scene: sceneDir } : {}),
      ...(videoPath ? { video: videoPath } : {}),
      ...(continuityReport ? { continuity: continuityReport } : {}),
      ...(rhythmReport ? { rhythm: rhythmReport } : {}),
      ...(legibilityReport ? { legibility: legibilityReport } : {}),
      summary: summaryParts.join(' '),
      ...(reportPath ? { report_path: reportPath } : {}),
    };

    if (reportPath) {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      atomicWrite(reportPath, marshalIndent(payload) + '\n', 0o644);
    }
    for (const line of summaryParts) out.write(`${line}\n`);
    if (reportPath) out.write(`报告：${reportPath}\n`);

    if (bool(p.strict) && !ok) {
      throw new Error(`全片质量门禁未通过：\n  - ${summaryParts.join('\n  - ')}`);
    }
    return { data: payload };
  },
});
