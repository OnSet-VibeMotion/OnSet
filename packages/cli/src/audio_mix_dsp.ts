/**
 * audio_mix 的共享空间混响与事件驱动 BGM 闪避选项解析：
 * - CLI 参数（--room / --duck-events / --duck-db，标记 cliOnly 以保持紧凑 MCP Schema +0 B）；
 * - 同步支持 cue-sheet.json 顶层可选字段 room / duck_events / duck_db，供 MCP 与自动化管线零成本配置；
 * - 支持 duck_events="auto" 自动从 foley-report.json 与非音床 SFX cue 提取精准闪避事件。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DefaultFoleyReportRelPath,
  type DuckEnvelopeOptions,
  type DuckEvent,
  extractDuckEventsFromFoleyTraces,
  extractDuckEventsFromMixCues,
  isRoomPreset,
  isSeamAudioBridgeMode,
  parseDuckEvents,
  type RoomPresetId,
  RoomPresetIds,
  readDuckEventsFile,
  type SeamAudioBridgeMode,
  SeamAudioBridgeModes,
} from '@onset/engine/foley';
import { marshal } from '@onset/engine/gojson';
import {
  type MasterPeakRepairResult,
  type MixCue,
  MixSampleRate,
  repairMasterTruePeak,
  type Toolchain,
} from '@onset/engine/mediaprobe';
import { rejectSymlinkPath } from '@onset/engine/project';
import { asObject, inputFile, readProjectJSON } from './audio_mix_cues';
import { bool, num, str } from './ops/common';
import { isParamProvided, ParamError, type ParamSpec, type ParamValues } from './ops/op';

/** 挂在 audio_mix 上的 CLI 专用混响/闪避/真峰修整参数（cliOnly: true，严格保证紧凑 MCP Schema +0 B）。 */
export const MixDspCliParams: Record<string, ParamSpec> = {
  room: {
    type: 'string',
    enum: RoomPresetIds,
    cliOnly: true,
    description: '共享空间混响预设（dry/intimate/studio/hall，仅作用于 SFX）',
  },
  duck_events: {
    type: 'string',
    cliOnly: true,
    description: '事件驱动 BGM 闪避 JSON 路径，或传 auto 从拟音/SFX cue 提取',
  },
  duck_db: {
    type: 'number',
    cliOnly: true,
    description: '覆盖事件驱动 BGM 闪避默认深度（dB，-36..0）',
  },
  seam_audio_bridge: {
    type: 'string',
    enum: SeamAudioBridgeModes,
    cliOnly: true,
    description: '电影级 J-Cut / L-Cut 氛围拟音音床音频桥接（auto/j-cut/l-cut/off，人声零重叠）',
  },
  fix_true_peak: {
    type: 'boolean',
    cliOnly: true,
    description: '编码后实测真峰超标时启用有界仅音轨衰减自动修整（-c:v copy，最多 2 次、累计 ≤ 3.0 dB）',
  },
  ceiling_dbtp: {
    type: 'number',
    cliOnly: true,
    description: '覆盖编码后真峰上限（dBTP，范围 -36..0，默认沿用 frame.md 或 -1.0）',
  },
};

export interface ResolvedMixDsp {
  room?: RoomPresetId;
  duckEvents: DuckEvent[];
  duckOptions?: DuckEnvelopeOptions;
  seamAudioBridge: SeamAudioBridgeMode;
  fixTruePeak: boolean;
  ceilingDbtp?: number;
  signaturePart: Record<string, unknown>;
}

function readAutoFoleyDuckEvents(root: string, overrides?: DuckEnvelopeOptions): DuckEvent[] {
  const reportPath = path.join(root, DefaultFoleyReportRelPath);
  if (!fs.existsSync(reportPath)) return [];
  rejectSymlinkPath(root, reportPath);
  if (!fs.statSync(reportPath).isFile()) return [];
  const raw = asObject(JSON.parse(fs.readFileSync(reportPath, 'utf8')), DefaultFoleyReportRelPath);
  if (!Array.isArray(raw.events)) return [];
  const sampleRate =
    typeof raw.sample_rate === 'number' && Number.isFinite(raw.sample_rate) && raw.sample_rate > 0
      ? raw.sample_rate
      : MixSampleRate;
  return extractDuckEventsFromFoleyTraces(
    raw.events as Array<{
      preset: string;
      start_sample: number;
      duration_samples: number;
      status: string;
      gain_db?: number;
    }>,
    sampleRate,
    overrides,
  );
}

function readAutoCueDuckEvents(
  sheet: Record<string, unknown>,
  cues: readonly MixCue[],
  overrides?: DuckEnvelopeOptions,
): DuckEvent[] {
  const rawCues = Array.isArray(sheet.cues) ? sheet.cues : [];
  const annotated = cues.map((cue, idx) => {
    const raw = rawCues[idx];
    const isBed = Boolean(
      raw && typeof raw === 'object' && !Array.isArray(raw) && (raw as { bed?: unknown }).bed === true,
    );
    return { ...cue, isBed };
  });
  return extractDuckEventsFromMixCues(annotated, MixSampleRate, overrides);
}

/** 解析 CLI 标志与 cue-sheet.json 中的空间混响和事件驱动闪避配置；均未启用时返回空 signaturePart 保持缓存零变动。 */
export function resolveMixDspOptions(
  root: string,
  sheetRel: string,
  cues: readonly MixCue[],
  params: ParamValues,
): ResolvedMixDsp {
  const sheet = asObject(readProjectJSON(root, sheetRel), 'cue sheet');

  // 1. 共享空间混响预设（CLI --room 优先于 cue-sheet.json 顶层 room）
  let roomRaw: string | undefined;
  if (isParamProvided(params, 'room')) {
    roomRaw = str(params.room).trim();
  } else if (sheet.room !== undefined) {
    if (typeof sheet.room !== 'string') throw new ParamError('cue-sheet.json 的 room 必须是字符串');
    roomRaw = sheet.room.trim();
  }
  let room: RoomPresetId | undefined;
  if (roomRaw) {
    if (!isRoomPreset(roomRaw)) {
      throw new ParamError(`不支持的空间混响预设：${roomRaw}（可选：${RoomPresetIds.join(' / ')}）`);
    }
    if (roomRaw !== 'dry') room = roomRaw;
  }

  // 2. 可选默认闪避深度（CLI --duck-db 优先于 cue-sheet.json 顶层 duck_db）
  let defaultDuckDb: number | undefined;
  if (isParamProvided(params, 'duck_db')) {
    defaultDuckDb = num(params.duck_db);
  } else if (sheet.duck_db !== undefined) {
    if (typeof sheet.duck_db !== 'number') throw new ParamError('cue-sheet.json 的 duck_db 必须是数字');
    defaultDuckDb = sheet.duck_db;
  }
  if (defaultDuckDb !== undefined && (!Number.isFinite(defaultDuckDb) || defaultDuckDb < -36 || defaultDuckDb > 0)) {
    throw new ParamError('duck_db 必须在 [-36, 0] 范围内');
  }
  const duckOptions: DuckEnvelopeOptions | undefined = defaultDuckDb !== undefined ? { defaultDuckDb } : undefined;

  // 3. 事件驱动 BGM 闪避来源（CLI --duck-events 优先于 cue-sheet.json 顶层 duck_events）
  let duckEvents: DuckEvent[] = [];
  let duckSource: string | undefined;
  if (isParamProvided(params, 'duck_events')) {
    const spec = str(params.duck_events).trim();
    if (spec.toLowerCase() === 'auto') {
      duckSource = 'auto';
      duckEvents = [...readAutoFoleyDuckEvents(root, duckOptions), ...readAutoCueDuckEvents(sheet, cues, duckOptions)];
    } else if (spec !== '') {
      const file = inputFile(root, spec);
      rejectSymlinkPath(root, file);
      duckSource = path.relative(root, file).split(path.sep).join('/');
      duckEvents = readDuckEventsFile(file);
    }
  } else if (sheet.duck_events !== undefined) {
    if (typeof sheet.duck_events === 'string') {
      const spec = sheet.duck_events.trim();
      if (spec.toLowerCase() === 'auto') {
        duckSource = 'auto';
        duckEvents = [
          ...readAutoFoleyDuckEvents(root, duckOptions),
          ...readAutoCueDuckEvents(sheet, cues, duckOptions),
        ];
      } else if (spec !== '') {
        const file = inputFile(root, spec);
        rejectSymlinkPath(root, file);
        duckSource = path.relative(root, file).split(path.sep).join('/');
        duckEvents = readDuckEventsFile(file);
      }
    } else {
      duckSource = 'inline';
      duckEvents = parseDuckEvents(sheet.duck_events, 'cue-sheet.duck_events');
    }
  }

  // 4. 电影级 J-Cut / L-Cut 氛围/拟音音床音频桥接（默认 auto；无多分镜音床时零变动旁通）
  let bridgeRaw: string | undefined;
  if (isParamProvided(params, 'seam_audio_bridge')) {
    bridgeRaw = str(params.seam_audio_bridge).trim().toLowerCase();
  } else if (sheet.seam_audio_bridge !== undefined) {
    if (typeof sheet.seam_audio_bridge !== 'string') {
      throw new ParamError('cue-sheet.json 的 seam_audio_bridge 必须是字符串');
    }
    bridgeRaw = sheet.seam_audio_bridge.trim().toLowerCase();
  }
  let seamAudioBridge: SeamAudioBridgeMode = 'auto';
  if (bridgeRaw) {
    if (!isSeamAudioBridgeMode(bridgeRaw)) {
      throw new ParamError(
        `不支持的 --seam-audio-bridge 取值：${bridgeRaw}（可选：${SeamAudioBridgeModes.join(' / ')}）`,
      );
    }
    seamAudioBridge = bridgeRaw;
  }
  const hasMultiBed = cues.filter((c) => c.kind === 'sfx' && c.isBed === true).length >= 2;
  const fixTruePeak = isParamProvided(params, 'fix_true_peak') ? bool(params.fix_true_peak) : false;
  let ceilingDbtp: number | undefined;
  if (isParamProvided(params, 'ceiling_dbtp')) {
    ceilingDbtp = num(params.ceiling_dbtp);
    if (!Number.isFinite(ceilingDbtp) || ceilingDbtp < -36 || ceilingDbtp > 0) {
      throw new ParamError('ceiling_dbtp 必须在 [-36, 0] 范围内');
    }
  }

  const signaturePart: Record<string, unknown> = {
    ...(room ? { room } : {}),
    ...(duckEvents.length > 0 ? { duckSource, duckEvents, ...(duckOptions ? { duckOptions } : {}) } : {}),
    ...(hasMultiBed ? { seamAudioBridge } : {}),
    ...(fixTruePeak ? { fixTruePeak: true } : {}),
    ...(ceilingDbtp !== undefined ? { ceilingDbtp } : {}),
  };

  return { room, duckEvents, duckOptions, seamAudioBridge, fixTruePeak, ceilingDbtp, signaturePart };
}

export function buildAudioMixSignature(payload: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(marshal(payload)).digest('hex');
}

export function buildMixSignature(args: {
  primaryMusic: boolean;
  fps: number;
  frames: number;
  integratedLUFS: number;
  loudnessTolerance: number;
  truePeakMax: number;
  allowCueClip: boolean;
  cues: readonly MixCue[];
  signaturePart: Record<string, unknown>;
  sourceHashes: readonly string[];
  brandIntro: boolean;
  brandOutro: boolean;
  customBrand?: {
    logoKind: string;
    logoSha256: string;
    title: string;
    tagline: string;
    accentExplicit: boolean;
    accentColor: string;
  };
}): string {
  return buildAudioMixSignature({
    recipe: 2,
    primaryMusic: args.primaryMusic,
    fps: args.fps,
    frames: args.frames,
    integratedLUFS: args.integratedLUFS,
    loudnessTolerance: args.loudnessTolerance,
    truePeakMax: args.truePeakMax,
    allowCueClip: args.allowCueClip,
    cues: args.cues,
    ...args.signaturePart,
    sourceHashes: args.sourceHashes,
    ...(args.brandIntro ? { brandIntro: true } : {}),
    ...(args.brandOutro ? { brandOutro: true } : {}),
    ...(args.customBrand
      ? {
          customBrand: {
            logoKind: args.customBrand.logoKind,
            logoSha256: args.customBrand.logoSha256,
            title: args.customBrand.title,
            tagline: args.customBrand.tagline,
            accent: args.customBrand.accentExplicit ? args.customBrand.accentColor : '',
          },
        }
      : {}),
  });
}

/** 若启用 --fix-true-peak，对编码后候选成片执行有界仅音轨真峰自动修整并回写 QC 记录。 */
export async function maybeRepairCandidatePeak(
  toolchain: Toolchain,
  candidatePath: string,
  ceilingDbtp: number,
  qcRecord: { ok: boolean; problems: string[]; true_peak_dbtp: number; peak_repair?: MasterPeakRepairResult },
  signal?: AbortSignal,
): Promise<MasterPeakRepairResult> {
  const repair = await repairMasterTruePeak(toolchain, candidatePath, { ceilingDbtp, signal });
  qcRecord.peak_repair = repair;
  if (repair.repaired) qcRecord.true_peak_dbtp = repair.final_true_peak_dbtp;
  if (repair.ok) {
    qcRecord.problems = qcRecord.problems.filter((msg) => !msg.includes('真峰超标'));
  } else if (!qcRecord.problems.some((msg) => msg.includes('真峰超标'))) {
    qcRecord.problems.push(`编码后真峰超标：${repair.final_true_peak_dbtp} dBTP（${repair.status}）`);
  }
  qcRecord.ok = qcRecord.problems.length === 0;
  return repair;
}
