/**
 * 离线多轨代码编曲操作（beat_score -> `onset beat score`）。
 *
 * 不加入 CompactCoreOps（经 tool_search + tool_call 按需调用，严格保持紧凑 MCP 核心 Schema 增量 +0 B）；
 * 支持预设与自定义 JSON 乐谱、小节门控、情绪强度分层、--compile-only 导出 CompiledScore JSON，
 * 以及无缝对接 PR #63 共享空间混响总线（--room）与事件驱动侧链闪避（--duck-events / --export-duck-events）。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as beat from '../../beat';
import { envMap } from '../../envutil';
import { isRoomPreset, type RoomPresetId, RoomPresetIds, readDuckEventsFile } from '../../foley';
import { atomicWrite } from '../../fsutil';
import { formatFixed, goPathError } from '../../gofmt';
import { marshalIndent } from '../../gojson';
import { newToolchain } from '../../mediaprobe';
import {
  buildPresetScore,
  compileScore,
  DefaultBgmTargetLufs,
  isScorePreset,
  renderScore,
  type ScorePresetId,
  ScorePresetIds,
  type ScoreSpec,
} from '../../musicscore';
import { bool, isParamProvided, num, ParamError, projectRoot, str } from '../../opkit';
import type { PluginContext } from '../../plugin/types';

function readScoreInput(
  presetRaw: string,
  scorePathRaw: string,
  scoreJsonRaw: string,
  overrides: { bars?: number; bpm?: number; seed?: number; room?: RoomPresetId },
): ScoreSpec | Record<string, unknown> {
  const chosenCount = Number(presetRaw !== '') + Number(scorePathRaw !== '') + Number(scoreJsonRaw !== '');
  if (chosenCount === 0) {
    throw new ParamError(
      `请指定 preset（${ScorePresetIds.join(' / ')}）、score（JSON 文件路径）或 score_json（内联 JSON）之一`,
    );
  }
  if (chosenCount > 1) {
    throw new ParamError('preset、score 与 score_json 互斥，请仅指定其中一项');
  }

  if (presetRaw !== '') {
    if (!isScorePreset(presetRaw)) {
      throw new ParamError(`不支持的配乐预设：${presetRaw}（可选：${ScorePresetIds.join(' / ')}）`);
    }
    return buildPresetScore(presetRaw as ScorePresetId, overrides);
  }

  let text = scoreJsonRaw;
  if (scorePathRaw !== '') {
    try {
      text = fs.readFileSync(scorePathRaw, 'utf8');
    } catch (err) {
      throw new Error(`读取乐谱文件失败：${goPathError('open', scorePathRaw, err)}`, { cause: err });
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 交给 compileScore 抛出带精确行列号的 MusicScoreError
    return compileScore(text) as unknown as ScoreSpec;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ParamError('乐谱顶层必须是 JSON 对象');
  }
  const merged: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
  if (overrides.bars !== undefined) merged.bars = overrides.bars;
  if (overrides.bpm !== undefined) merged.bpm = overrides.bpm;
  if (overrides.seed !== undefined) merged.seed = overrides.seed;
  if (overrides.room !== undefined) merged.room = overrides.room;
  return merged;
}

/** 登记离线多轨编曲操作 beat_score（不进 CompactCoreOps，+0 B 紧凑 MCP Schema）。 */
export function registerBeatScoreOp(ctx: PluginContext): void {
  ctx.op({
    name: 'beat_score',
    cli: ['beat', 'score'],
    summary: '离线多轨代码编曲与 48kHz 立体声 WAV 合成（零版权、确定性）',
    description:
      '按声明式多轨乐谱（预设或 JSON）离线编译并合成 48kHz 16-bit 立体声 WAV：支持小节区间门控（during）、情绪强度分层曲线（intensity_curve + min_intensity）、欧几里得节奏（x(3,8)）与和弦序列（Cm7 Abmaj7 Fm7 G7），内置 12 种物理/减法/FM 合成音色、共享空间混响总线（room）与事件驱动侧链闪避（duck_events / export_duck_events），自动响度归一化至目标 LUFS（默认 -16 LUFS BGM 底轨，可设 -14 LUFS 独立成轨）并严格防削波。',
    examples: [
      'beat_score({"preset": "tech-launch", "bars": 8, "out": "production/audio/bgm.wav"})',
      'beat_score({"preset": "kinetic-beat", "bars": 8, "compile_only": true, "out": "production/audio/score.compiled.json"})',
      'beat_score({"score": "production/audio/score.json", "target_lufs": -14, "out": "production/audio/bgm.wav"})',
    ],
    params: {
      preset: {
        type: 'string',
        enum: ScorePresetIds,
        description: `内置分镜配乐预设（${ScorePresetIds.join(' / ')}）`,
      },
      score: { type: 'string', description: '自定义乐谱 JSON 文件路径' },
      score_json: { type: 'string', description: '内联乐谱 JSON 字符串（与 preset / score 互斥）' },
      bars: { type: 'integer', description: '可选：覆盖总小节数（1–256）' },
      bpm: { type: 'number', description: '可选：覆盖速度 BPM（30–300）' },
      seed: { type: 'integer', description: '可选：覆盖确定性随机种子' },
      room: {
        type: 'string',
        enum: RoomPresetIds,
        description: '可选：覆盖共享空间混响预设（dry / intimate / studio / hall）',
      },
      target_lufs: {
        type: 'number',
        description: '自动响度归一化目标（LUFS，默认 -16 适配 BGM 底轨；独立成轨可设 -14）',
        default: DefaultBgmTargetLufs,
      },
      no_normalize: { type: 'boolean', description: '关闭自动响度归一化（仍保持真峰值零削波保护）', default: false },
      duck_events: { type: 'string', description: '可选：外部事件驱动闪避 JSON 文件路径（对接 audio_mix 闪避规范）' },
      export_duck_events: {
        type: 'string',
        description: '可选：导出自动提取的底鼓闪避事件 JSON 路径，供 audio_mix 的 duck_events 复用',
      },
      compile_only: {
        type: 'boolean',
        description: '仅校验并编译乐谱为确定性 CompiledScore JSON，不渲染 WAV',
        default: false,
      },
      out: { type: 'string', description: '输出 WAV 路径（或 compile_only=true 时的 CompiledScore JSON 路径）' },
      import_track: { type: 'boolean', description: '渲染后自动导入为当前卡点项目配乐', default: false },
      replace: { type: 'boolean', description: '配合 import_track 替换已导入配乐', default: false },
      project_root: projectRoot,
    },
    run: (p, { out }) => {
      const root = str(p.project_root);
      const presetRaw = str(p.preset).trim();
      const scorePathRaw = str(p.score).trim();
      const scoreJsonRaw = str(p.score_json).trim();
      const roomRaw = str(p.room).trim();
      if (roomRaw !== '' && !isRoomPreset(roomRaw)) {
        throw new ParamError(`不支持的空间混响预设：${roomRaw}（可选：${RoomPresetIds.join(' / ')}）`);
      }

      const overrides: { bars?: number; bpm?: number; seed?: number; room?: RoomPresetId } = {
        ...(isParamProvided(p, 'bars') ? { bars: num(p.bars) } : {}),
        ...(isParamProvided(p, 'bpm') ? { bpm: num(p.bpm) } : {}),
        ...(isParamProvided(p, 'seed') ? { seed: num(p.seed) } : {}),
        ...(roomRaw !== '' ? { room: roomRaw as RoomPresetId } : {}),
      };

      const spec = readScoreInput(presetRaw, scorePathRaw, scoreJsonRaw, overrides);
      const compiled = compileScore(spec);
      const exportDuckPath = str(p.export_duck_events).trim();
      if (exportDuckPath !== '') {
        fs.mkdirSync(path.dirname(path.resolve(exportDuckPath)), { recursive: true });
        atomicWrite(
          exportDuckPath,
          `${marshalIndent({ schema: 1, events: compiled.duck_events }, '  ', false)}\n`,
          0o644,
        );
      }

      if (bool(p.compile_only)) {
        const explicitOut = str(p.out).trim();
        if (explicitOut !== '') {
          fs.mkdirSync(path.dirname(path.resolve(explicitOut)), { recursive: true });
          atomicWrite(explicitOut, `${marshalIndent(compiled, '  ', false)}\n`, 0o644);
          out.write(
            `已编译乐谱 ${compiled.name}：${compiled.bars} 小节 @ ${compiled.bpm} BPM（${compiled.tracks.length} 轨，${compiled.events.length} 条事件，时长 ${formatFixed(compiled.duration_sec, 2)}s）→ ${explicitOut}\n`,
          );
        } else {
          out.write(`${marshalIndent(compiled, '  ', false)}\n`);
        }
        return {
          data: {
            compile_only: true,
            ...(explicitOut !== '' ? { out: explicitOut } : {}),
            ...(exportDuckPath !== '' ? { duck_events_out: exportDuckPath } : {}),
            compiled,
          },
        };
      }

      const targetLufs = isParamProvided(p, 'target_lufs') ? num(p.target_lufs) : DefaultBgmTargetLufs;
      if (!Number.isFinite(targetLufs) || targetLufs < -36 || targetLufs > -6) {
        throw new ParamError(`target_lufs 必须在 -36 到 -6 之间，收到 ${String(targetLufs)}`);
      }
      const duckEventsPath = str(p.duck_events).trim();
      const externalDuckEvents = duckEventsPath !== '' ? readDuckEventsFile(duckEventsPath) : undefined;

      const rendered = renderScore(compiled, {
        normalize: !bool(p.no_normalize),
        target_lufs: targetLufs,
        room: overrides.room,
        duck_events: externalDuckEvents,
      });

      const explicitOut = str(p.out).trim();
      const target = explicitOut !== '' ? explicitOut : beat.localPath(root, `${beat.Store}/music-score.wav`);
      fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
      atomicWrite(target, rendered.wav, 0o644);

      let imported = false;
      if (bool(p.import_track)) {
        beat.importTrack(root, target, newToolchain(envMap()), bool(p.replace));
        imported = true;
      }

      out.write(
        `已离线编曲并导出 ${compiled.name}：${target}（${compiled.bars} 小节 / ${formatFixed(rendered.duration_sec, 2)}s @ ${compiled.bpm} BPM，${compiled.tracks.length} 轨 ${compiled.events.length} 事件，48kHz 立体声，响度 ${formatFixed(rendered.integrated_lufs, 1)} LUFS，真峰 ${formatFixed(rendered.metrics.true_peak_dbtp, 2)} dBTP，混响 ${rendered.room_preset}，耗时 ${rendered.render_ms}ms）${imported ? '，并已导入项目' : ''}\n`,
      );

      return {
        data: {
          path: target,
          name: compiled.name,
          bpm: compiled.bpm,
          bars: compiled.bars,
          seed: compiled.seed,
          duration_sec: rendered.duration_sec,
          sample_rate: rendered.sample_rate,
          channels: rendered.channels,
          frames: rendered.frames,
          track_count: compiled.tracks.length,
          event_count: compiled.events.length,
          duck_event_count: compiled.duck_events.length,
          external_duck_count: rendered.external_duck_count,
          room_preset: rendered.room_preset,
          integrated_lufs: rendered.integrated_lufs,
          target_lufs: rendered.target_lufs,
          normalized: rendered.normalized,
          loudness_gain_db: rendered.loudness_gain_db,
          render_ms: rendered.render_ms,
          sha256: rendered.sha256,
          metrics: rendered.metrics,
          ...(exportDuckPath !== '' ? { duck_events_out: exportDuckPath } : {}),
          ...(imported ? { imported: true } : {}),
        },
      };
    },
  });
}
