/** CLI-only automatic motion foley and objective audio/visual sync verification. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AutoFoleyPaletteIds,
  analyzeAndDraftAutoFoley,
  isAutoFoleyPalette,
  renderAutoFoley,
  verifyMotionAudioSync,
  writeSoundSheetPng,
} from '@onset/engine/foley';
import { formatFixed } from '@onset/engine/gofmt';
import { marshalIndent } from '@onset/engine/gojson';
import { decodeStereoFloat32PCM, newToolchain } from '@onset/engine/mediaprobe';
import { currentEnvironment } from './cli';
import { num, str } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

function requiredFile(raw: unknown, label: string): string {
  const file = str(raw).trim();
  if (!file) throw new ParamError(`${label} 不能为空`);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new ParamError(`${label} 不存在或不是文件：${file}`);
  return file;
}

function outputFile(raw: unknown, fallback: string): string {
  const file = str(raw).trim() || fallback;
  if (!path.isAbsolute(file) && file.includes('..')) throw new ParamError(`输出路径不允许包含 ..：${file}`);
  return path.resolve(file);
}

function canonicalPath(file: string): string {
  const resolved = path.resolve(file);
  try {
    return fs.realpathSync(resolved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = path.dirname(resolved);
    return parent === resolved ? resolved : path.join(canonicalPath(parent), path.basename(resolved));
  }
}

export function rejectInputOutputConflicts(
  inputs: readonly (readonly [string, string])[],
  outputs: readonly (readonly [string, string])[],
): void {
  const key = (file: string) => {
    const canonical = canonicalPath(file);
    if (process.platform === 'darwin') return canonical.normalize('NFC').toLowerCase();
    return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  };
  const claimed = new Map<string, string>();
  for (const [label, file] of inputs) {
    claimed.set(key(file), label);
  }
  for (const [label, file] of outputs) {
    const canonical = key(file);
    const previous = claimed.get(canonical);
    if (previous) throw new ParamError(`${label}与${previous}不能指向同一路径：${file}`);
    claimed.set(canonical, label);
  }
}

function rejectPathConflicts(video: string, outputs: readonly (readonly [string, string])[]): void {
  rejectInputOutputConflicts([['输入视频', video]], outputs);
}

interface ArtifactWrite {
  target: string;
  data: string | Uint8Array;
}
interface PendingArtifact extends ArtifactWrite {
  staged: string;
  backup: string;
  originalMoved: boolean;
  published: boolean;
}

function removeQuietly(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Cleanup failure must not hide a publication or rollback error.
  }
}

/** Stage every artifact, then restore the whole previous set if any rename fails. */
export function writeArtifactSet(artifacts: readonly ArtifactWrite[]): void {
  const token = crypto.randomBytes(8).toString('hex');
  const pending: PendingArtifact[] = artifacts.map((artifact, index) => {
    const dir = path.dirname(artifact.target);
    return {
      ...artifact,
      staged: path.join(dir, `.onset-auto-${token}-${index}.new`),
      backup: path.join(dir, `.onset-auto-${token}-${index}.old`),
      originalMoved: false,
      published: false,
    };
  });
  try {
    for (const artifact of pending) {
      fs.mkdirSync(path.dirname(artifact.target), { recursive: true });
      fs.writeFileSync(artifact.staged, artifact.data, { mode: 0o644, flag: 'wx' });
      fs.chmodSync(artifact.staged, 0o644);
    }
    for (const artifact of pending) {
      const previous = fs.lstatSync(artifact.target, { throwIfNoEntry: false });
      if (previous?.isDirectory()) throw new Error(`输出目标不能是目录：${artifact.target}`);
      if (previous) {
        fs.renameSync(artifact.target, artifact.backup);
        artifact.originalMoved = true;
      }
      fs.renameSync(artifact.staged, artifact.target);
      artifact.published = true;
    }
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const artifact of pending.toReversed()) {
      if (artifact.published) {
        try {
          fs.rmSync(artifact.target, { force: true });
        } catch (rollbackError) {
          rollbackErrors.push(String(rollbackError));
        }
      }
      if (artifact.originalMoved) {
        try {
          fs.renameSync(artifact.backup, artifact.target);
          artifact.originalMoved = false;
        } catch (rollbackError) {
          rollbackErrors.push(String(rollbackError));
        }
      }
    }
    for (const artifact of pending) removeQuietly(artifact.staged);
    const detail = error instanceof Error ? error.message : String(error);
    const rollback = rollbackErrors.length ? `；回滚错误：${rollbackErrors.join('；')}` : '';
    throw new Error(`发布拟音产物失败：${detail}${rollback}`, { cause: error });
  }
  for (const artifact of pending) {
    removeQuietly(artifact.staged);
    removeQuietly(artifact.backup);
  }
}

function autoPalette(raw: unknown) {
  const palette = str(raw).trim() || 'clean-ui';
  if (!isAutoFoleyPalette(palette))
    throw new ParamError(`不支持的自动拟音音色：${palette}（可选：${AutoFoleyPaletteIds.join(' / ')}）`);
  return palette;
}

defineOp({
  name: 'sfx_auto',
  cli: ['sfx', 'auto'],
  scopes: ['cli'],
  summary: '从静音视频提取确定性运动峰，按五声音阶合成 48kHz 立体声程序化拟音与事件 JSON',
  description:
    '经 FFmpeg 流式解码灰帧，以相邻帧绝对差检测运动峰与场景切换，按 round(frame*sampleRate/fps) 的累计帧采样时钟（48kHz/30fps 严格为 1600 采样/帧）生成兼容 schema:1 的 sfx-events.json，并用 clean-ui / warm-wood / glass-bell / tactile-mech / soft-cinematic 五套纯 JS 和声音色渲染确定性 PCM16 立体声 WAV，实测 EBU R128 积分响度且保持真峰 ≤ -1.5 dBTP。仅供 CLI，不增加 MCP 工具 Schema。',
  examples: [
    'sfx_auto({"video": "silent.mp4", "palette": "clean-ui", "out": "foley.wav", "events_out": "sfx-events.json"})',
  ],
  params: {
    video: {
      type: 'string',
      description: '待分析的静音渲染 MP4（或需要替换音轨的视频）',
      required: true,
      positional: 0,
    },
    palette: { type: 'string', enum: AutoFoleyPaletteIds, description: '程序化五声音阶音色', default: 'clean-ui' },
    out: { type: 'string', description: '输出 48kHz PCM16 立体声 WAV', default: 'foley-auto.wav' },
    events_out: { type: 'string', description: '输出标准 schema:1 拟音事件 JSON', default: 'sfx-events.json' },
    analysis_out: { type: 'string', description: '可选：保存逐帧运动能量、运动峰与源视频 SHA-256 的分析 JSON' },
  },
  run: async (p, { out, signal }) => {
    const video = requiredFile(p.video, '输入视频');
    const palette = autoPalette(p.palette);
    const wavPath = outputFile(p.out, 'foley-auto.wav');
    const eventsPath = outputFile(p.events_out, 'sfx-events.json');
    const analysisRaw = str(p.analysis_out).trim();
    const analysisPath = analysisRaw ? outputFile(analysisRaw, 'motion-analysis.json') : null;
    rejectPathConflicts(video, [
      ['WAV', wavPath],
      ['事件 JSON', eventsPath],
      ...(analysisPath ? [['分析 JSON', analysisPath] as const] : []),
    ]);
    signal.throwIfAborted();
    const toolchain = newToolchain(currentEnvironment());
    const analyzed = await analyzeAndDraftAutoFoley({ toolchain, video, palette, signal });
    signal.throwIfAborted();
    if (analyzed.events.events.length === 0) throw new ParamError('未检测到足够显著的运动峰，未生成自动拟音');
    const rendered = await renderAutoFoley({ analysis: analyzed.analysis, palette, toolchain, signal });
    signal.throwIfAborted();
    writeArtifactSet([
      { target: wavPath, data: rendered.wav },
      { target: eventsPath, data: rendered.event_json },
      ...(analysisPath
        ? [
            {
              target: analysisPath,
              data: `${marshalIndent({ ...analyzed.analysis, source_sha256: analyzed.source_sha256 }, '  ', false)}\n`,
            },
          ]
        : []),
    ]);
    const data = {
      video,
      palette,
      output_wav: wavPath,
      events_out: eventsPath,
      ...(analysisPath ? { analysis_out: analysisPath } : {}),
      event_count: rendered.events.events.length,
      fps: analyzed.analysis.fps,
      sample_rate: analyzed.analysis.sample_rate,
      samples_per_frame: analyzed.analysis.samples_per_frame,
      sha256: rendered.sha256,
      integrated_lufs: rendered.integrated_lufs,
      true_peak_dbtp: rendered.true_peak_dbtp,
      loudness_measured: rendered.loudness_measured,
      loudness_passed: rendered.loudness_passed,
    };
    out.write(
      `自动拟音完成：${data.event_count} 个运动事件，${palette}，${data.sample_rate}Hz / ${data.fps}fps（${data.samples_per_frame} 采样/帧）\n`,
    );
    out.write(`WAV：${wavPath}\n事件：${eventsPath}\nSHA-256：${rendered.sha256}\n`);
    const integratedText =
      rendered.integrated_lufs === null ? '未测量' : `${formatFixed(rendered.integrated_lufs, 2)} LUFS`;
    out.write(`EBU R128：${integratedText}，真峰 ${formatFixed(rendered.true_peak_dbtp, 2)} dBTP\n`);
    return { data };
  },
});

defineOp({
  name: 'sfx_verify_sync',
  cli: ['sfx', 'verify-sync'],
  scopes: ['cli'],
  summary: '客观测量音频瞬态与画面运动峰偏移，输出 LUFS / dBTP / 频谱平衡和逐事件 JSON',
  description:
    '解码视频逐帧运动能量及 48kHz 单声道音频，以 1ms RMS 能量包络定位音频瞬态；保持时间顺序一对一匹配后报告平均有符号偏移、max/p95 绝对偏移与逐事件表，并经 FFmpeg ebur128 实测积分响度、响度范围及真峰。--audio 可检验独立 WAV，省略时读取视频内音轨。仅供 CLI，不增加 MCP 工具 Schema。',
  examples: ['sfx_verify_sync({"video": "silent.mp4", "audio": "foley.wav", "tolerance_ms": 50})'],
  params: {
    video: { type: 'string', description: '用于提取视觉运动峰的视频文件', required: true, positional: 0 },
    audio: { type: 'string', description: '可选：独立音轨；省略时使用视频内第一音轨' },
    tolerance_ms: { type: 'number', description: '每个匹配事件的绝对偏移容差（默认 50ms）', default: 50 },
    sheet: {
      type: 'string',
      description: '可选：输出纯 Node 视觉声谱图 PNG（20Hz-20kHz 频谱、事件/瞬态、立体声声像与削波标注）',
    },
  },
  run: async (p, { out, signal }) => {
    const video = requiredFile(p.video, '输入视频');
    const audioRaw = str(p.audio).trim();
    const audio = audioRaw ? requiredFile(audioRaw, '音轨') : undefined;
    const sheetRaw = str(p.sheet).trim();
    const sheetPath = sheetRaw ? outputFile(sheetRaw, 'sound-sheet.png') : undefined;
    if (sheetPath) {
      rejectInputOutputConflicts(
        [['输入视频', video], ...(audio ? [['独立音轨', audio] as const] : [])],
        [['声谱图', sheetPath]],
      );
    }
    const toleranceMs = isParamProvided(p, 'tolerance_ms') ? num(p.tolerance_ms) : 50;
    if (!Number.isFinite(toleranceMs) || toleranceMs <= 0 || toleranceMs > 140)
      throw new ParamError('tolerance_ms 必须在 (0, 140] 之间');
    const toolchain = newToolchain(currentEnvironment());
    const report = await verifyMotionAudioSync(toolchain, video, {
      audio,
      toleranceMs,
      signal,
    });
    signal.throwIfAborted();
    let sheetInfo: { path: string; width: number; height: number; clipping_samples: number } | undefined;
    if (sheetPath) {
      const targetAudio = audio ?? video;
      const expectedSamples = Math.max(1, Math.round(report.duration_seconds * report.sample_rate));
      const stereo = await decodeStereoFloat32PCM(toolchain, targetAudio, expectedSamples, signal);
      const rendered = writeSoundSheetPng(sheetPath, {
        left: stereo[0],
        right: stereo[1],
        sampleRate: report.sample_rate,
        title: path.basename(targetAudio),
        events: report.matches.map((m) => ({
          time_s: m.motion_time_ms / 1000,
          matched: m.status === 'matched',
        })),
        onsetsSeconds: report.audio_transients.map((t) => t.time_ms / 1000),
      });
      sheetInfo = {
        path: sheetPath,
        width: rendered.width,
        height: rendered.height,
        clipping_samples: rendered.clipping_samples,
      };
    }
    out.write(
      `音画同步：${report.sync.matched_events}/${report.matches.length} 匹配，平均偏移 ${report.sync.mean_offset_ms ?? 'N/A'}ms，P95 ${report.sync.p95_abs_offset_ms ?? 'N/A'}ms\n`,
    );
    out.write(
      `响度 ${formatFixed(report.integrated_lufs, 2)} LUFS，真峰 ${formatFixed(report.true_peak_dbtp, 2)} dBTP，${report.sync.passed ? '通过' : '未通过'} ${toleranceMs}ms 容差\n`,
    );
    if (sheetInfo) out.write(`声谱图：${sheetInfo.path}（${sheetInfo.width}x${sheetInfo.height}）\n`);
    for (const match of report.matches)
      out.write(
        `  帧 ${match.motion_frame}：${match.offset_ms === null ? '未匹配' : `${match.offset_ms >= 0 ? '+' : ''}${match.offset_ms}ms`}\n`,
      );
    return { data: sheetInfo ? { ...report, sheet: sheetInfo } : report };
  },
});
