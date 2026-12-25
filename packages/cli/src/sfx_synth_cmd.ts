/** Offline physical/chiptune synthesis and zero-dependency PCM WAV verification operations. */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '@onset/engine/fsutil';
import * as sfx from '@onset/engine/sfx';
import { bool, num, str, strs } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

defineOp({
  name: 'sfx_synth',
  cli: ['sfx', 'synth'],
  summary: '离线合成 48kHz 16-bit 物理参数化/复古芯片音效，支持无缝循环与 MIT 来源清单',
  description:
    '固定 mulberry32 种子，零网络、零外部音频素材；loop 使用尾首混合和零交叉收尾，provenance 写出参数、许可证与 WAV SHA-256。',
  examples: [
    'sfx_synth({"preset": "ocean-wave", "out": "assets/sfx/ocean.wav", "duration": 2, "seed": 7, "loop": true, "provenance": true})',
  ],
  params: {
    preset: { type: 'string', description: '合成预设', required: true, enum: sfx.PhysicalSfxPresets },
    out: { type: 'string', description: '输出 WAV 路径', required: true },
    duration: { type: 'number', description: '时长秒数（>0.02 且 <=30）', default: 1.5 },
    seed: { type: 'integer', description: '确定性随机种子', default: 1 },
    loop: { type: 'boolean', description: '启用无缝循环尾首混合与零交叉边界', default: false },
    provenance: { type: 'boolean', description: '写出 <name>.sfx-provenance.json', default: false },
    wave_height: { type: 'number', description: 'ocean-wave：浪高 0..20' },
    wind_speed: { type: 'number', description: 'ocean-wave：风速 0..60' },
    blade_thickness: { type: 'number', description: 'sword-whoosh：刃厚 (0,0.5]' },
  },
  run: (p, { out }) => {
    const outFile = str(p.out).trim();
    if (!outFile) throw new ParamError('sfx_synth 的 out 不能为空');
    try {
      const result = sfx.synthesizePhysicalSfx(str(p.preset) as sfx.PhysicalSfxPreset, {
        durationSec: num(p.duration),
        seed: num(p.seed),
        loop: bool(p.loop),
        ...(isParamProvided(p, 'wave_height') ? { waveHeight: num(p.wave_height) } : {}),
        ...(isParamProvided(p, 'wind_speed') ? { windSpeed: num(p.wind_speed) } : {}),
        ...(isParamProvided(p, 'blade_thickness') ? { bladeThickness: num(p.blade_thickness) } : {}),
      });
      const wavPath = path.resolve(outFile);
      atomicWrite(wavPath, result.wav);
      const provenancePath = bool(p.provenance) ? sfx.writeSfxProvenance(wavPath, result) : undefined;
      out.write(
        `已合成 ${result.preset}：${wavPath}（${result.durationSec}s，48kHz/16-bit/mono，seed=${result.seed}，loop=${result.params.loop}）\n`,
      );
      out.write(`SHA-256：${result.sha256}\n`);
      if (provenancePath) out.write(`MIT 来源清单：${provenancePath}\n`);
      return {
        data: {
          out: wavPath,
          preset: result.preset,
          seed: result.seed,
          params: result.params,
          duration_seconds: result.durationSec,
          sample_rate: result.sampleRate,
          bit_depth: result.bitDepth,
          sha256: result.sha256,
          ...(provenancePath ? { provenance_path: provenancePath } : {}),
        },
      };
    } catch (error) {
      if (error instanceof ParamError) throw error;
      throw new ParamError(`sfx_synth 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  },
});

defineOp({
  name: 'sfx_verify',
  cli: ['sfx', 'verify'],
  summary: '纯 TypeScript 校验 PCM WAV 截断、精确/最短时长、峰值/RMS、循环接缝与多变体重复',
  description:
    '无需 FFmpeg；读取 RIFF fmt/data 和 PCM16 样本。传多个 WAV 时额外比较归一化能量包络哈希与相关性，阻止换皮重复变体。',
  examples: ['sfx_verify({"paths": ["assets/sfx/ocean.wav"], "loop": true, "min_duration": 1.5})'],
  params: {
    paths: {
      type: 'strings',
      description: '一个或多个 PCM16 WAV；多个时启用防重复比较',
      required: true,
      positional: 'rest',
    },
    loop: { type: 'boolean', description: '检查循环边界跳变与零交叉', default: false },
    min_duration: { type: 'number', description: '每条音效的最短时长秒数', default: 0 },
    expected_duration: { type: 'number', description: '可选：必须精确匹配的时长秒数' },
  },
  run: (p, { out }) => {
    const paths = strs(p.paths)
      .map((file) => file.trim())
      .filter(Boolean);
    if (paths.length === 0) throw new ParamError('sfx_verify 至少需要一个 WAV 路径');
    const minDuration = num(p.min_duration);
    if (minDuration < 0) throw new ParamError('min_duration 不能为负数');
    try {
      const files = paths.map((file) => {
        const resolved = path.resolve(file);
        const report = sfx.verifyWav(fs.readFileSync(resolved), {
          loop: bool(p.loop),
          minDurationSec: minDuration,
          ...(isParamProvided(p, 'expected_duration') ? { expectedDurationSec: num(p.expected_duration) } : {}),
        });
        return { path: resolved, ...report };
      });
      const repetition = paths.length > 1 ? sfx.verifySfxVariants(paths) : undefined;
      const pass = files.every((file) => file.pass) && (repetition?.pass ?? true);
      for (const file of files) {
        out.write(
          `${file.path}：pass=${file.pass}，${file.durationSec}s，peak=${file.peakDbFs.toFixed(2)}dBFS，RMS=${file.rmsDbFs.toFixed(2)}dBFS\n`,
        );
        for (const violation of file.violations) out.write(`  [${violation.code}] ${violation.message}\n`);
      }
      if (repetition) out.write(`多变体防重复：pass=${repetition.pass}，比较=${repetition.comparisons.length}\n`);
      return { data: { pass, files, ...(repetition ? { repetition } : {}) } };
    } catch (error) {
      throw new ParamError(`sfx_verify 失败：${error instanceof Error ? error.message : String(error)}`);
    }
  },
});
