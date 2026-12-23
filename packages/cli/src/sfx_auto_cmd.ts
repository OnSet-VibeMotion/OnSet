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
} from '@onset/engine/foley';
import { formatFixed } from '@onset/engine/gofmt';
import { marshalIndent } from '@onset/engine/gojson';
import { newToolchain } from '@onset/engine/mediaprobe';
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

function rejectPathConflicts(video: string, outputs: readonly (readonly [string, string])[]): void {
  const key = (file: string) => {
    const canonical = canonicalPath(file);
    return process.platform === 'win32' || process.platform === 'darwin' ? canonical.toLowerCase() : canonical;
  };
  const claimed = new Map<string, string>([[key(video), '输入视频']]);
  for (const [label, file] of outputs) {
    const canonical = key(file);
    const previous = claimed.get(canonical);
    if (previous) throw new ParamError(`${label}与${previous}不能指向同一路径：${file}`);
    claimed.set(canonical, label);
  }
}

interface Artifact {
  target: string;
  data: string | Uint8Array;
  temp?: string;
  backup?: string;
  hadOriginal: boolean;
  published: boolean;
}

/** Stage every artifact before replacement and restore the prior set if any rename fails. */
export function writeArtifactSet(outputs: readonly { target: string; data: string | Uint8Array }[]): void {
  const artifacts: Artifact[] = outputs.map((output) => ({ ...output, hadOriginal: false, published: false }));
  const temporary = (target: string, kind: string) =>
    path.join(path.dirname(target), `.onset-auto-${kind}-${crypto.randomBytes(8).toString('hex')}`);
  const cleanup = (file: string | undefined) => {
    if (!file) return;
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Cleanup failure must not hide the original write error or invalidate a committed set.
    }
  };
  try {
    for (const artifact of artifacts) {
      fs.mkdirSync(path.dirname(artifact.target), { recursive: true });
      const stat = fs.statSync(artifact.target, { throwIfNoEntry: false });
      if (stat?.isDirectory()) throw new Error(`输出路径是目录：${artifact.target}`);
      artifact.temp = temporary(artifact.target, 'tmp');
      fs.writeFileSync(artifact.temp, artifact.data, { flag: 'wx', mode: stat ? stat.mode & 0o777 : 0o666 });
      if (stat) fs.chmodSync(artifact.temp, stat.mode & 0o777);
    }
    for (const artifact of artifacts) {
      if (fs.lstatSync(artifact.target, { throwIfNoEntry: false })) {
        artifact.backup = temporary(artifact.target, 'backup');
        fs.renameSync(artifact.target, artifact.backup);
        artifact.hadOriginal = true;
      }
      fs.renameSync(artifact.temp!, artifact.target);
      artifact.published = true;
    }
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const artifact of [...artifacts].reverse()) {
      try {
        if (artifact.published) fs.rmSync(artifact.target, { force: true });
        if (artifact.hadOriginal && artifact.backup) fs.renameSync(artifact.backup, artifact.target);
      } catch (rollbackError) {
        rollbackErrors.push(
          `${artifact.target}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        );
      }
    }
    for (const artifact of artifacts) cleanup(artifact.temp);
    const detail = rollbackErrors.length ? `；回滚失败：${rollbackErrors.join('；')}` : '';
    throw new Error(`写入自动拟音产物失败：${error instanceof Error ? error.message : String(error)}${detail}`, {
      cause: error,
    });
  }
  for (const artifact of artifacts) cleanup(artifact.backup);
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
    '经 FFmpeg 流式解码灰帧，以相邻帧绝对差检测运动峰与场景切换，按 round(frame*sampleRate/fps) 的累计帧采样时钟（48kHz/30fps 严格为 1600 采样/帧）生成兼容 schema:1 的拟音事件 JSON，并用 clean-ui / warm-wood / glass-bell / tactile-mech / soft-cinematic 五套纯 JS 和声音色渲染确定性 PCM16 立体声 WAV，实测 EBU R128 积分响度且保持真峰 ≤ -1.5 dBTP。仅供 CLI，不增加 MCP 工具 Schema。',
  examples: [
    'sfx_auto({"video": "silent.mp4", "palette": "clean-ui", "out": "foley.wav", "events_out": "sfx-auto-events.json"})',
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
    events_out: {
      type: 'string',
      description: '输出标准 schema:1 拟音事件 JSON（默认避开既有 sfx-events.json 配方）',
      default: 'sfx-auto-events.json',
    },
    analysis_out: { type: 'string', description: '可选：保存逐帧运动能量、运动峰与源视频 SHA-256 的分析 JSON' },
  },
  run: async (p, { out, signal }) => {
    const video = requiredFile(p.video, '输入视频');
    const palette = autoPalette(p.palette);
    const wavPath = outputFile(p.out, 'foley-auto.wav');
    const eventsPath = outputFile(p.events_out, 'sfx-auto-events.json');
    const analysisRaw = str(p.analysis_out).trim();
    const analysisPath = analysisRaw ? outputFile(analysisRaw, 'motion-analysis.json') : null;
    rejectPathConflicts(video, [
      ['WAV ', wavPath],
      ['事件 JSON ', eventsPath],
      ...(analysisPath ? [['分析 JSON ', analysisPath] as const] : []),
    ]);
    signal.throwIfAborted();
    const toolchain = newToolchain(currentEnvironment());
    const analyzed = await analyzeAndDraftAutoFoley({ toolchain, video, palette, signal });
    signal.throwIfAborted();
    if (analyzed.events.events.length === 0) throw new ParamError('未检测到足够显著的运动峰，未生成自动拟音');
    const rendered = await renderAutoFoley({ analysis: analyzed.analysis, palette, toolchain, signal });
    if (rendered.integrated_lufs === null || rendered.loudness_passed === null)
      throw new Error('自动拟音未完成 EBU R128 测量');
    signal.throwIfAborted();
    const analysisJson = analysisPath
      ? `${marshalIndent({ ...analyzed.analysis, source_sha256: analyzed.source_sha256 }, '  ', false)}\n`
      : null;
    writeArtifactSet([
      { target: wavPath, data: rendered.wav },
      { target: eventsPath, data: rendered.event_json },
      ...(analysisPath && analysisJson ? [{ target: analysisPath, data: analysisJson }] : []),
    ]);
    signal.throwIfAborted();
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
    out.write(
      `EBU R128：${formatFixed(rendered.integrated_lufs, 2)} LUFS，真峰 ${formatFixed(rendered.true_peak_dbtp, 2)} dBTP\n`,
    );
    return { data };
  },
});

defineOp({
  name: 'sfx_verify_sync',
  cli: ['sfx', 'verify-sync'],
  scopes: ['cli'],
  summary: '客观测量音频瞬态与画面运动峰偏移，输出 LUFS / dBTP / 频谱平衡和逐事件 JSON',
  description:
    '解码视频逐帧运动能量及 48kHz 单声道音频，以 1ms RMS 能量包络定位音频瞬态；保持时间顺序一对一匹配后报告平均有符号偏移、max/p95 绝对偏移与逐事件表，并经 FFmpeg ebur128 实测同一首音轨的积分响度、响度范围及真峰。--audio 可检验独立 WAV，省略时读取视频内首音轨并补偿容器起始时间差。仅供 CLI，不增加 MCP 工具 Schema。',
  examples: ['sfx_verify_sync({"video": "silent.mp4", "audio": "foley.wav", "tolerance_ms": 50})'],
  params: {
    video: { type: 'string', description: '用于提取视觉运动峰的视频文件', required: true, positional: 0 },
    audio: { type: 'string', description: '可选：独立音轨；省略时使用视频内第一音轨' },
    tolerance_ms: { type: 'number', description: '每个匹配事件的绝对偏移容差（默认 50ms）', default: 50 },
  },
  run: async (p, { out, signal }) => {
    const video = requiredFile(p.video, '输入视频');
    const audioRaw = str(p.audio).trim();
    const audio = audioRaw ? requiredFile(audioRaw, '音轨') : undefined;
    const toleranceMs = isParamProvided(p, 'tolerance_ms') ? num(p.tolerance_ms) : 50;
    if (!Number.isFinite(toleranceMs) || toleranceMs <= 0 || toleranceMs > 140)
      throw new ParamError('tolerance_ms 必须在 (0, 140] 之间');
    const report = await verifyMotionAudioSync(newToolchain(currentEnvironment()), video, {
      audio,
      toleranceMs,
      signal,
    });
    signal.throwIfAborted();
    out.write(
      `音画同步：${report.sync.matched_events}/${report.matches.length} 匹配，平均偏移 ${report.sync.mean_offset_ms ?? 'N/A'}ms，P95 ${report.sync.p95_abs_offset_ms ?? 'N/A'}ms\n`,
    );
    out.write(
      `响度 ${formatFixed(report.integrated_lufs, 2)} LUFS，真峰 ${formatFixed(report.true_peak_dbtp, 2)} dBTP，${report.sync.passed ? '通过' : '未通过'} ${toleranceMs}ms 容差\n`,
    );
    for (const match of report.matches)
      out.write(
        `  帧 ${match.motion_frame}：${match.offset_ms === null ? '未匹配' : `${match.offset_ms >= 0 ? '+' : ''}${match.offset_ms}ms`}\n`,
      );
    return { data: report };
  },
});
