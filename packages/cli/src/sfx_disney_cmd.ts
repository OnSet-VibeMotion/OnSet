/** CLI-only Disney 7-stem psychoacoustic synthesizer. Stays out of the compact MCP core. */
import path from 'node:path';
import * as foley from '@onset/engine/foley';
import { atomicWrite } from '@onset/engine/fsutil';
import { num, str } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

defineOp({
  name: 'sfx_disney',
  cli: ['sfx', 'disney'],
  summary: '合成 48kHz 立体声 7 轨迪士尼感打击音效',
  description:
    '纯 Node 固定种子合成 sub-bass、60–140Hz 预备微颤、0.20–0.30 秒冲击前严格静音、冲击瞬态、金属弹簧尾音、呼啸扫频和房间混响。输出 48kHz 16-bit 立体声 WAV，并在写盘前把峰值压到 -1 dBFS 以下。真空窗内所有采样为 0。',
  examples: ['sfx_disney({"out": "assets/sfx/hit.wav", "seed": 7, "vacuum_hold": 0.25, "tremor_hz": 96})'],
  scopes: ['cli'],
  params: {
    out: { type: 'string', description: '输出 WAV 路径', required: true },
    seed: { type: 'integer', description: '确定性随机种子', default: 1 },
    duration: { type: 'number', description: '总时长秒数，必须盖过冲击点且不超过 30 秒', default: 1.6 },
    impact: { type: 'number', description: '可选冲击时间（秒）。缺省为预备时长加真空保持' },
    anticipation: { type: 'number', description: '冲击前预备时长（秒），默认 0.4', default: 0.4 },
    vacuum_hold: { type: 'number', description: '冲击前严格静音时长，会夹到 0.20..0.30 秒', default: 0.25 },
    tremor_hz: { type: 'number', description: '预备微颤频率，会夹到 60..140Hz', default: 96 },
  },
  run: (p, { out }) => {
    const outFile = str(p.out).trim();
    if (!outFile) throw new ParamError('sfx_disney 的 out 不能为空');
    try {
      const result = foley.synthesizeSevenStemSfx({
        seed: num(p.seed),
        durationSec: num(p.duration),
        anticipationSec: num(p.anticipation),
        vacuumHoldSec: num(p.vacuum_hold),
        tremorHz: num(p.tremor_hz),
        ...(isParamProvided(p, 'impact') ? { impactSec: num(p.impact) } : {}),
      });
      const wavPath = path.resolve(outFile);
      atomicWrite(wavPath, result.wav);
      const vacuum = result.timeline;
      out.write(
        `已合成 7 轨：${wavPath}（${result.timeline.durationSec}s，48kHz/16-bit/stereo，seed=${result.seed}）\n`,
      );
      out.write(
        `真空 ${vacuum.vacuumStartSec.toFixed(3)}s–${vacuum.vacuumEndSec.toFixed(3)}s（${vacuum.holdSec.toFixed(3)}s），微颤 ${vacuum.tremorHz}Hz，峰值 ${result.peakAfter.toFixed(4)}\n`,
      );
      out.write(`SHA-256：${result.sha256}\n`);
      return {
        data: {
          out: wavPath,
          seed: result.seed,
          sample_rate: result.sampleRate,
          bit_depth: result.bitDepth,
          channels: result.channels,
          duration_seconds: result.timeline.durationSec,
          impact_seconds: result.timeline.impactSec,
          vacuum: {
            start_seconds: result.timeline.vacuumStartSec,
            end_seconds: result.timeline.vacuumEndSec,
            hold_seconds: result.timeline.holdSec,
            start_sample: result.vacuumSamples.start,
            end_sample: result.vacuumSamples.endExclusive,
          },
          tremor_hz: result.timeline.tremorHz,
          peak_before: result.peakBefore,
          peak_after: result.peakAfter,
          clipped: result.clipped,
          stem_peaks: result.stemPeaks,
          sha256: result.sha256,
        },
      };
    } catch (error) {
      if (error instanceof ParamError) throw error;
      throw new ParamError(`sfx_disney 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  },
});
