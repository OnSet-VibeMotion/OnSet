/**
 * 程序化离线拟音与氛围音床合成操作（仅编排端可见，渲染器严禁暴露）：
 * - sfx_render_events：扫描 scenes/<id>/sfx-events.json + 可选氛围配方，按 scene.timing.start_frame
 *   合成单条 48kHz 16-bit 立体声 production/audio/foley-bed.wav 与确定性报告 foley-report.json，
 *   并可选自动写入/更新 production/audio/cue-sheet.json 中的单条 foley-bed cue。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  type AmbiencePresetId,
  AmbiencePresetIds,
  DefaultFoleyBedRelPath,
  DefaultFoleyLoudnessToleranceLU,
  DefaultFoleyReportRelPath,
  DefaultFoleyTargetLUFS,
  isAmbiencePreset,
  readSfxEventsFile,
  renderFoleyBed,
  type SceneFoleyInput,
  type SfxAmbienceConfig,
  SfxEventsFile,
} from '@onset/engine/foley';
import { atomicWrite } from '@onset/engine/fsutil';
import { formatFixed } from '@onset/engine/gofmt';
import { compareBytes, marshalIndent } from '@onset/engine/gojson';
import { type LaunchCuesSummary, readLaunchCues } from '@onset/engine/launch';
import { MixOutputs, newToolchain, type Toolchain } from '@onset/engine/mediaprobe';
import { rejectSymlinkPath } from '@onset/engine/project';
import { canvasOf, contained } from '@onset/engine/scene';
import { asObject, expectFrame } from './audio_mix_cues';
import { currentEnvironment } from './cli';
import { bool, num, projectRoot, str } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

interface SceneTimingInfo {
  id: string;
  startFrame: number;
  endFrameExclusive: number;
}

function projectRelPath(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join('/');
}

function resolveProjectFile(root: string, rel: string, label: string): { abs: string; rel: string } {
  const abs = contained(root, rel, label);
  const normalizedRel = projectRelPath(root, abs);
  if (normalizedRel.split('/').some((seg) => seg.startsWith('.'))) {
    throw new ParamError(`${label} 不能包含隐藏路径段：${rel}`);
  }
  rejectSymlinkPath(root, abs);
  return { abs, rel: normalizedRel };
}

const ReservedMixOutputs = new Set<string>(
  [...MixOutputs, 'machine-qc.json'].map((name) => `production/audio/${name}`),
);

function readSceneTimingInfo(
  root: string,
  sceneDir: string,
  fallbackId: string,
  projectFps: number,
  launchCues: LaunchCuesSummary | null,
): SceneTimingInfo {
  const sceneJsonPath = path.join(sceneDir, 'scene.json');
  if (!fs.existsSync(sceneJsonPath)) throw new Error(`镜头目录缺少 scene.json：${sceneDir}`);
  rejectSymlinkPath(root, sceneJsonPath);
  const raw = asObject(JSON.parse(fs.readFileSync(sceneJsonPath, 'utf8')), `${fallbackId}/scene.json`);
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId;
  if (!raw.timing || typeof raw.timing !== 'object' || Array.isArray(raw.timing)) {
    const launchHit = launchCues?.scenes.find((s) => s.id === id);
    if (launchCues && launchHit) {
      if (launchCues.fps !== projectFps) {
        throw new Error(`production/launch/cues.json 的 fps（${launchCues.fps}）与项目画幅（${projectFps}）不一致`);
      }
      return { id, startFrame: launchHit.start_frame, endFrameExclusive: launchHit.end_frame_exclusive };
    }
    throw new Error(`镜头 ${id} 的 scene.json 缺少 timing 块（请先运行 scene_cues 或 launch_cues）`);
  }
  const timing = raw.timing as Record<string, unknown>;
  if (typeof timing.fps !== 'number' || timing.fps !== projectFps) {
    throw new Error(`镜头 ${id} 的 timing.fps（${String(timing.fps)}）与项目画幅（${projectFps}）不一致`);
  }
  const startFrame = expectFrame(timing.start_frame, `${id}.timing.start_frame`);
  const endFrameExclusive = expectFrame(timing.end_frame_exclusive, `${id}.timing.end_frame_exclusive`, startFrame + 1);
  return { id, startFrame, endFrameExclusive };
}

function resolveTotalFrames(
  root: string,
  fps: number,
  explicitFrames: number | undefined,
  maxSceneEnd: number,
  launchCues: LaunchCuesSummary | null,
): number {
  if (explicitFrames !== undefined) return expectFrame(explicitFrames, 'total_frames', 1);
  const reportPath = path.join(root, 'production/timing-report.json');
  if (fs.existsSync(reportPath)) {
    rejectSymlinkPath(root, reportPath);
    const report = asObject(JSON.parse(fs.readFileSync(reportPath, 'utf8')), 'production/timing-report.json');
    if (report.fps !== fps) {
      throw new Error(`production/timing-report.json 的 fps（${String(report.fps)}）与项目画幅（${fps}）不一致`);
    }
    return expectFrame(report.total_frames, 'timing-report.total_frames', 1);
  }
  if (launchCues && launchCues.fps === fps) return expectFrame(launchCues.total_frames, 'launch-cues.total_frames', 1);
  if (maxSceneEnd > 0) return maxSceneEnd;
  throw new ParamError('无法确定节目总帧数：请先生成 production/timing-report.json 或显式传入 total_frames');
}

function upsertBedCue(
  sheetPath: string,
  entries: readonly { id: string; asset: string; durationFrames: number; gainDb: number }[],
  removeIds: readonly string[] = [],
): void {
  let sheet: Record<string, unknown> = { schema: 1, cues: [] };
  if (fs.existsSync(sheetPath)) {
    if (!fs.statSync(sheetPath).isFile()) throw new Error(`cue sheet 目标必须是普通文件：${sheetPath}`);
    const loaded = asObject(JSON.parse(fs.readFileSync(sheetPath, 'utf8')), 'cue-sheet.json');
    if (loaded.schema !== 1 || !Array.isArray(loaded.cues)) {
      throw new Error('现有 cue-sheet.json 需要 schema: 1 和 cues 数组');
    }
    sheet = { ...loaded, cues: [...loaded.cues] };
  }
  const removeSet = new Set(removeIds);
  const cues = (sheet.cues as Record<string, unknown>[]).filter(
    (item) => !(item && typeof item === 'object' && typeof item.id === 'string' && removeSet.has(item.id)),
  );
  for (const entry of entries) {
    const nextCue: Record<string, unknown> = {
      id: entry.id,
      kind: 'sfx',
      asset: entry.asset,
      bed: true,
      start_frame: 0,
      duration_frames: entry.durationFrames,
      gain_db: entry.gainDb,
    };
    const idx = cues.findIndex(
      (item) => item && typeof item === 'object' && (item.asset === entry.asset || item.id === entry.id),
    );
    if (idx >= 0) cues[idx] = nextCue;
    else cues.push(nextCue);
  }
  sheet.cues = cues;
  fs.mkdirSync(path.dirname(sheetPath), { recursive: true });
  atomicWrite(sheetPath, `${marshalIndent(sheet, '  ', false)}\n`, 0o644);
}

defineOp({
  name: 'sfx_render_events',
  cli: ['sfx', 'render-events'],
  summary: '扫描各镜 sfx-events.json 与氛围配方，离线预混为单条 48kHz 立体声 foley-bed.wav',
  description:
    '读取 scenes/*/sfx-events.json（schema: 1）与可选全片氛围预设（room-tone-warm / paper-breeze / soft-rain / studio-hum / night-crickets），按各镜 scene.timing.start_frame 换算全片精确采样点，用纯 TS 离线合成通用 MG/UI、papercraft 纸张拟音与 ZzFX 自定义音色，经软饱和、去直流与 4× Sinc 真峰值限幅（≤ -1.5 dBTP）输出单条 production/audio/foley-bed.wav 与 foley-report.json，并默认写入 cue-sheet.json 供 audio_mix 直接混音。单镜 MP4 保持绝对静音（AudioAbsent）。',
  examples: [
    'sfx_render_events({"project_root": "."})',
    'sfx_render_events({"project_root": ".", "ambience": "paper-breeze", "ambience_gain_db": -26})',
    'sfx_render_events({"project_root": ".", "ambience": "room-tone-warm", "ambience_output": "production/audio/ambience-bed.wav"})',
  ],
  params: {
    project_root: projectRoot,
    scenes_dir: { type: 'string', description: '分镜根目录（默认 scenes）', default: 'scenes' },
    output: { type: 'string', description: '拟音音床输出 WAV 路径', default: DefaultFoleyBedRelPath },
    report: { type: 'string', description: '确定性拟音报告输出路径', default: DefaultFoleyReportRelPath },
    ambience: {
      type: 'string',
      description: `可选：项目级全片氛围音床预设（${AmbiencePresetIds.join(' / ')}）`,
    },
    ambience_gain_db: {
      type: 'number',
      description: '项目级氛围音床增益（dB，范围 -60..0，默认 -28）',
      default: -28,
    },
    ambience_output: {
      type: 'string',
      description: '可选：单独输出氛围音床 WAV（如 production/audio/ambience-bed.wav）；留空时混入 foley-bed.wav',
    },
    seed: { type: 'integer', description: '可选：全局确定性随机种子' },
    total_frames: { type: 'integer', description: '可选：显式指定节目总帧数（默认读 timing-report.json）' },
    update_cue_sheet: {
      type: 'boolean',
      description: '是否自动写入或更新 cue-sheet.json 中的 foley-bed cue（默认 true）',
      default: true,
    },
    cue_sheet: { type: 'string', description: 'cue sheet 路径', default: 'production/audio/cue-sheet.json' },
    foley_gain_db: {
      type: 'number',
      description: '写入 cue-sheet.json 时 foley-bed cue 的增益（dB，默认 0）',
      default: 0,
    },
    normalize_loudness: {
      type: 'boolean',
      description: '是否按 EBU R128 自动增益归一化至 target_lufs（默认 false，保持 ≤ -1.5 dBTP 真峰值护栏）',
      default: false,
    },
    target_lufs: {
      type: 'number',
      description: 'EBU R128 目标积分响度（LUFS，默认 -14）',
      default: DefaultFoleyTargetLUFS,
    },
    loudness_tolerance_lu: {
      type: 'number',
      description: 'EBU R128 积分响度验收容差（LU，默认 1.5）',
      default: DefaultFoleyLoudnessToleranceLU,
    },
  },
  run: (p, { out }) => {
    const root = fs.realpathSync(str(p.project_root) || '.');
    const { fps } = canvasOf(root, 'frame.md');

    const scenesRef = resolveProjectFile(root, str(p.scenes_dir) || 'scenes', 'scenes_dir');
    const outputRef = resolveProjectFile(root, str(p.output) || DefaultFoleyBedRelPath, 'output');
    const reportRef = resolveProjectFile(root, str(p.report) || DefaultFoleyReportRelPath, 'report');
    const ambOutRaw = str(p.ambience_output).trim();
    const ambOutRef = ambOutRaw ? resolveProjectFile(root, ambOutRaw, 'ambience_output') : undefined;
    const cueSheetRef = resolveProjectFile(root, str(p.cue_sheet) || 'production/audio/cue-sheet.json', 'cue_sheet');
    const shouldUpdateCueSheet = isParamProvided(p, 'update_cue_sheet') ? bool(p.update_cue_sheet) : true;
    const writeTargets: Array<{ name: string; rel: string }> = [
      { name: 'output', rel: outputRef.rel },
      { name: 'report', rel: reportRef.rel },
      ...(ambOutRef ? [{ name: 'ambience_output', rel: ambOutRef.rel }] : []),
      ...(shouldUpdateCueSheet ? [{ name: 'cue_sheet', rel: cueSheetRef.rel }] : []),
    ];
    for (const target of writeTargets) {
      if (ReservedMixOutputs.has(target.rel))
        throw new ParamError(`${target.name} 不能覆盖 audio_mix 保留产物：${target.rel}`);
    }
    const seenPaths = new Map<string, string>();
    for (const target of writeTargets) {
      const prev = seenPaths.get(target.rel);
      if (prev) throw new ParamError(`${prev} 与 ${target.name} 不能指向同一路径：${target.rel}`);
      seenPaths.set(target.rel, target.name);
    }

    const foleyGainDb = isParamProvided(p, 'foley_gain_db') ? num(p.foley_gain_db) : 0;
    if (!Number.isFinite(foleyGainDb) || foleyGainDb < -90 || foleyGainDb > 12) {
      throw new ParamError('foley_gain_db 必须在 -90 到 12 之间');
    }
    let projectAmbience: SfxAmbienceConfig | undefined;
    const ambPresetRaw = str(p.ambience).trim();
    if (ambPresetRaw) {
      if (!isAmbiencePreset(ambPresetRaw)) {
        throw new ParamError(`不支持的氛围预设：${ambPresetRaw}（可选：${AmbiencePresetIds.join('、')}）`);
      }
      const ambGain = isParamProvided(p, 'ambience_gain_db') ? num(p.ambience_gain_db) : -28;
      if (!Number.isFinite(ambGain) || ambGain < -60 || ambGain > 0) {
        throw new ParamError('ambience_gain_db 必须在 -60 到 0 之间');
      }
      projectAmbience = { preset: ambPresetRaw as AmbiencePresetId, gain_db: ambGain };
    }

    const launchCues = readLaunchCues(root);
    const sceneInputs: SceneFoleyInput[] = [];
    let maxSceneEnd = 0;
    if (fs.existsSync(scenesRef.abs) && fs.statSync(scenesRef.abs).isDirectory()) {
      const entries = fs
        .readdirSync(scenesRef.abs, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .sort((a, b) => compareBytes(a.name, b.name));

      for (const entry of entries) {
        const sceneDir = path.join(scenesRef.abs, entry.name);
        rejectSymlinkPath(root, sceneDir);
        const eventsFile = path.join(sceneDir, SfxEventsFile);
        const hasEvents = fs.existsSync(eventsFile);
        const hasSceneJson = fs.existsSync(path.join(sceneDir, 'scene.json'));
        if (!hasEvents && !hasSceneJson) continue;

        if (hasSceneJson) {
          const info = readSceneTimingInfo(root, sceneDir, entry.name, fps, launchCues);
          if (info.endFrameExclusive > maxSceneEnd) maxSceneEnd = info.endFrameExclusive;
          if (!hasEvents) continue;
          rejectSymlinkPath(root, eventsFile);
          const doc = readSfxEventsFile(eventsFile);
          sceneInputs.push({
            scene_id: doc.scene_id ?? info.id,
            start_frame: info.startFrame,
            end_frame_exclusive: info.endFrameExclusive,
            events: doc.events,
            ...(doc.ambience ? { ambience: doc.ambience } : {}),
            ...(doc.telemetry ? { telemetry: doc.telemetry } : {}),
          });
        } else if (hasEvents) {
          throw new Error(`镜头目录 ${entry.name} 存在 ${SfxEventsFile}，但缺少 scene.json`);
        }
      }
    }

    const hasSceneAmbience = sceneInputs.some((s) => Boolean(s.ambience));
    const hasAnyEvent = sceneInputs.some((s) => s.events.length > 0);
    if (!hasAnyEvent && !projectAmbience && !hasSceneAmbience) {
      throw new ParamError(`在 ${scenesRef.rel} 中未找到任何 ${SfxEventsFile} 事件，且未指定 ambience 氛围预设`);
    }
    if (ambOutRef && !projectAmbience && !hasSceneAmbience) {
      throw new ParamError('指定了 ambience_output 但未配置项目级或镜头级氛围预设');
    }

    const totalFrames = resolveTotalFrames(
      root,
      fps,
      isParamProvided(p, 'total_frames') ? num(p.total_frames) : undefined,
      maxSceneEnd,
      launchCues,
    );
    const seed = isParamProvided(p, 'seed') ? num(p.seed) : undefined;
    if (seed !== undefined && !Number.isSafeInteger(seed)) throw new ParamError('seed 必须是安全整数');
    const normalizeLoudness = bool(p.normalize_loudness);
    const targetLufs = isParamProvided(p, 'target_lufs') ? num(p.target_lufs) : DefaultFoleyTargetLUFS;
    if (!Number.isFinite(targetLufs) || targetLufs < -36 || targetLufs > -6) {
      throw new ParamError('target_lufs 必须在 -36 到 -6 之间');
    }
    const loudnessTol = isParamProvided(p, 'loudness_tolerance_lu')
      ? num(p.loudness_tolerance_lu)
      : DefaultFoleyLoudnessToleranceLU;
    if (!Number.isFinite(loudnessTol) || loudnessTol <= 0 || loudnessTol > 12) {
      throw new ParamError('loudness_tolerance_lu 必须在 (0, 12] 之间');
    }
    let toolchain: Toolchain | undefined;
    try {
      const tc = newToolchain(currentEnvironment());
      tc.ffmpegPath();
      toolchain = tc;
    } catch (err) {
      if (normalizeLoudness) throw err;
    }
    const rendered = renderFoleyBed({
      fps,
      total_frames: totalFrames,
      scenes: sceneInputs,
      ambience: projectAmbience,
      separate_ambience: Boolean(ambOutRef),
      seed,
      toolchain,
      normalize_loudness: normalizeLoudness,
      target_lufs: targetLufs,
      loudness_tolerance_lu: loudnessTol,
    });

    fs.mkdirSync(path.dirname(outputRef.abs), { recursive: true });
    atomicWrite(outputRef.abs, rendered.foleyWav, 0o644);
    if (ambOutRef && rendered.ambienceWav) {
      fs.mkdirSync(path.dirname(ambOutRef.abs), { recursive: true });
      atomicWrite(ambOutRef.abs, rendered.ambienceWav, 0o644);
    }
    fs.mkdirSync(path.dirname(reportRef.abs), { recursive: true });
    atomicWrite(reportRef.abs, `${marshalIndent(rendered.report, '  ', false)}\n`, 0o644);

    let cueSheetUpdated = false;
    if (shouldUpdateCueSheet) {
      const hasSeparateAmbience = Boolean(ambOutRef && rendered.ambienceWav);
      const bedEntries = [
        { id: 'foley-bed', asset: outputRef.rel, durationFrames: totalFrames, gainDb: foleyGainDb },
        ...(hasSeparateAmbience
          ? [{ id: 'ambience-bed', asset: ambOutRef!.rel, durationFrames: totalFrames, gainDb: 0 }]
          : []),
      ];
      upsertBedCue(cueSheetRef.abs, bedEntries, hasSeparateAmbience ? [] : ['ambience-bed']);
      cueSheetUpdated = true;
    }

    const m = rendered.report.foley_metrics;
    const r = rendered.report;
    const lufsNote =
      r.integrated_lufs !== undefined
        ? `，响度 ${formatFixed(r.integrated_lufs, 1)} LUFS / LRA ${formatFixed(r.lra_lu ?? 0, 1)} LU（${r.loudness_passed ? '达标' : '未达标'}）`
        : '';
    out.write(
      `已合成程序化拟音音床：${outputRef.rel}（${r.rendered_event_count} 条事件，${r.total_frames} 帧 / ${formatFixed(m.duration_seconds, 2)}s，48kHz 立体声，真峰 ${formatFixed(m.true_peak_dbtp, 2)} dBTP，DC ${formatFixed(m.dc_offset, 4)}${lufsNote}）\n`,
    );
    if (ambOutRef && rendered.ambienceWav && r.ambience_metrics) {
      out.write(
        `已单独输出氛围音床：${ambOutRef.rel}（真峰 ${formatFixed(r.ambience_metrics.true_peak_dbtp, 2)} dBTP）\n`,
      );
    }
    out.write(`报告：${reportRef.rel}${cueSheetUpdated ? `；已更新 ${cueSheetRef.rel}` : ''}\n`);
    return {
      data: {
        foley_bed: outputRef.rel,
        ...(ambOutRef && rendered.ambienceWav ? { ambience_bed: ambOutRef.rel } : {}),
        report: reportRef.rel,
        ...(cueSheetUpdated ? { cue_sheet: cueSheetRef.rel } : {}),
        sha256: r.foley_sha256,
        total_frames: r.total_frames,
        total_samples: r.total_samples,
        rendered_event_count: r.rendered_event_count,
        skipped_event_count: r.skipped_event_count,
        ...(r.integrated_lufs !== undefined
          ? { integrated_lufs: r.integrated_lufs, lra_lu: r.lra_lu, loudness_passed: r.loudness_passed }
          : {}),
        metrics: m,
      },
    };
  },
});
