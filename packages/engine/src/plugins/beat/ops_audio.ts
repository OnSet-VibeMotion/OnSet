/**
 * 卡点模式扩展音频操作：纯 Node 三频段瞬态分析（beat_audio_cues）与离线程序化示范曲（beat_demo_bgm）。
 *
 * 两者均不加入 CompactCoreOps（经 tool_search + tool_call 按需调用，+0 B 顶层 MCP Schema 增量）；
 * runAudioCuesOp 亦复用于 beat_cues 的 CLI 音频分析模式（cliOnly 参数，保持 beat_cues MCP Schema 零变化）。
 */
import fs from 'node:fs';
import * as beat from '../../beat';
import { envMap } from '../../envutil';
import { formatFixed } from '../../gofmt';
import { newToolchain } from '../../mediaprobe';
import { bool, num, ParamError, projectRoot, str } from '../../opkit';
import type { PluginContext } from '../../plugin/types';
import * as scene from '../../scene';

type Out = { write(text: string): void };

const audioExtensions = /\.(wav|mp3|m4a|flac|ogg|aac|opus|mp4|mov|mkv|webm)$/i;

/** 判定 beat_cues 调用是否进入纯 Node 三频段音频 cue 分析模式（而非传统的按小节写 scenes/ 镜头时长模式）。 */
export function isAudioCuesInvocation(target: string, p: Record<string, unknown>): boolean {
  if (num(p.start) > 0 || num(p.duration) > 0 || num(p.fps) > 0 || str(p.out) !== '') return true;
  if (target === '') return false;
  try {
    return fs.statSync(target).isFile();
  } catch {
    // 路径不存在时再看音频后缀，给缺失音频文件明确报错而非落进 scenes/ 目录校验
    return audioExtensions.test(target);
  }
}

function resolveFps(root: string, explicitFps: number): number {
  if (explicitFps > 0) {
    if (!Number.isFinite(explicitFps)) throw new ParamError(`fps 必须是正有限数字，收到 ${explicitFps}`);
    return explicitFps;
  }
  try {
    return scene.canvasOf(root, 'frame.md').fps;
  } catch {
    return 30;
  }
}

export async function runAudioCuesOp(
  opts: {
    audio: string;
    startSec: number;
    durationSec: number;
    fps: number;
    outPath: string;
    root: string;
    signal: AbortSignal;
  },
  out: Out,
): Promise<{ data: beat.AudioCuesReport & { outPath?: string } }> {
  let audioPath = opts.audio.trim();
  if (audioPath === '') {
    try {
      const track = beat.loadTrack(opts.root);
      audioPath = beat.trackAudioPath(track, opts.root);
    } catch {
      throw new ParamError('缺少音频文件路径（audio），或先在卡点项目内执行 beat_import() 导入配乐');
    }
  }
  if (opts.startSec < 0 || !Number.isFinite(opts.startSec)) {
    throw new ParamError(`start 必须是非负有限数字，收到 ${opts.startSec}`);
  }
  if (opts.durationSec < 0 || !Number.isFinite(opts.durationSec)) {
    throw new ParamError(`duration 必须是非负有限数字，收到 ${opts.durationSec}`);
  }
  const fps = resolveFps(opts.root, opts.fps);
  const media = newToolchain(envMap());
  const outPath = opts.outPath.trim() || undefined;
  const report = await beat.analyzeAudioCues(audioPath, {
    startSec: opts.startSec,
    durationSec: opts.durationSec > 0 ? opts.durationSec : undefined,
    fps,
    outPath,
    toolchain: media,
    signal: opts.signal,
  });

  const lowCount = report.events.filter((e) => e.band === 'low').length;
  const midCount = report.events.filter((e) => e.band === 'mid').length;
  const highCount = report.events.filter((e) => e.band === 'high').length;
  const bpmText =
    report.estimatedBpm !== null
      ? `约 ${formatFixed(report.estimatedBpm, 1)} BPM（规律度 ${formatFixed(report.gridRegularity, 2)}）`
      : `节拍不明确（规律度 ${formatFixed(report.gridRegularity, 2)}）`;
  out.write(
    `三频段音频分析完成：${formatFixed(report.durationSec, 2)} 秒 @ ${report.fps}fps，${bpmText}，` +
      `共 ${report.events.length} 个瞬态（low ${lowCount} / mid ${midCount} / high ${highCount}），` +
      `${report.energyEnvelope.length} 个能量包络段\n`,
  );
  if (outPath) out.write(`已写出：${outPath}\n`);
  return { data: { ...report, ...(outPath ? { outPath } : {}) } };
}

/** 登记纯 Node 三频段音频 cue 与离线示范曲操作。 */
export function registerBeatAudioOps(ctx: PluginContext): void {
  ctx.op({
    name: 'beat_audio_cues',
    cli: ['beat', 'audio-cues'],
    summary: '纯 Node + FFmpeg 三频段瞬态与 RMS 能量包络分析（零 Python）',
    description:
      '解码单声道 24kHz PCM 并以纯 TypeScript FFT 提取 low（<180Hz 底鼓/贝斯）、mid（180–2000Hz 军鼓/合成器/人声）、high（>2000Hz 踩镲/高频瞬态）三频段事件、精确帧号（round(t*fps)）、自相关 BPM 估计与 0.5 秒 RMS dBFS 能量包络。无需安装 Python 或 PyTorch。',
    examples: [
      'beat_audio_cues({"audio": "production/beat/demo-groove.wav", "fps": 60, "out": "production/beat/cues.json"})',
      'beat_audio_cues({"audio": "track.mp3", "start": 8, "duration": 12, "fps": 60})',
    ],
    params: {
      audio: {
        type: 'string',
        description: '音频文件路径；在已导入配乐的卡点项目内省略时自动读取 track.json',
        positional: 0,
      },
      start: { type: 'number', description: '起始截取秒数', default: 0 },
      duration: { type: 'number', description: '截取分析时长（秒，0 表示全长）', default: 0 },
      fps: { type: 'number', description: '帧率（用于换算事件帧号，缺省读 frame.md 或 30）', default: 0 },
      out: { type: 'string', description: '可选：写出 cues.json 的输出路径' },
      project_root: projectRoot,
    },
    run: async (p, { out, signal }) =>
      runAudioCuesOp(
        {
          audio: str(p.audio),
          startSec: num(p.start),
          durationSec: num(p.duration),
          fps: num(p.fps),
          outPath: str(p.out),
          root: str(p.project_root),
          signal,
        },
        out,
      ),
  });

  ctx.op({
    name: 'beat_demo_bgm',
    cli: ['beat', 'demo-bgm'],
    summary: '离线合成确定性 48kHz 立体声零版权 Funk / Synth 示范配乐 WAV',
    description:
      '使用确定性种子纯 TypeScript 合成带底鼓、军鼓、踩镲、贝斯线、和弦点奏与呼吸留白的 48kHz 立体声示范曲（归一化至 -14 dBFS，无外部下载、无版权风险），便于无自备配乐时一键试拍卡点流程。',
    examples: [
      'beat_demo_bgm({"style": "funk", "bpm": 118, "duration": 12})',
      'beat_demo_bgm({"out": "production/beat/demo-groove.wav", "style": "synth", "bpm": 124, "duration": 8, "import_track": true})',
    ],
    params: {
      out: { type: 'string', description: '输出 WAV 路径，缺省为项目内 production/beat/demo-groove.wav' },
      duration: { type: 'number', description: '时长（秒，2–60）', default: beat.DefaultDemoGrooveDurationSec },
      bpm: { type: 'number', description: '速度 BPM（60–200）', default: beat.DefaultDemoGrooveBpm },
      style: {
        type: 'string',
        description: '曲风（funk 或 synth）',
        default: 'funk',
        enum: ['funk', 'synth'],
      },
      import_track: { type: 'boolean', description: '生成后自动导入为当前卡点项目配乐', default: false },
      replace: {
        type: 'boolean',
        description: '配合 import_track 使用：允许替换项目内已导入的另一首配乐',
        default: false,
      },
      project_root: projectRoot,
    },
    run: (p, { out }) => {
      const root = str(p.project_root);
      const explicitOut = str(p.out).trim();
      const target = explicitOut !== '' ? explicitOut : beat.localPath(root, beat.Store + '/demo-groove.wav');
      const style = (str(p.style) || 'funk') as beat.DemoGrooveStyle;
      const result = beat.generateDemoGroove(target, {
        durationSec: num(p.duration),
        bpm: num(p.bpm),
        style,
      });
      let imported = false;
      if (bool(p.import_track)) {
        const media = newToolchain(envMap());
        beat.importTrack(root, target, media, bool(p.replace));
        imported = true;
      }
      out.write(
        `已离线合成 ${result.style} 示范曲：${result.path}（${formatFixed(result.durationSec, 2)} 秒，${result.bpm} BPM，${result.sampleRate}Hz 立体声，RMS ${formatFixed(result.rmsDbfs, 1)} dBFS / 峰值 ${formatFixed(result.peakDbfs, 1)} dBFS）${imported ? '，并已导入项目' : ''}\n`,
      );
      return { data: { ...result, ...(imported ? { imported: true } : {}) } };
    },
  });
}
