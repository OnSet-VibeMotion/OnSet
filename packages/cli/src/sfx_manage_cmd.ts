/**
 * CC0 实录音效本地缓存拉取、48kHz 规范化与声学质检操作（仅编排端可见，渲染器严禁暴露）：
 * - sfx_get：按 ID 从本地缓存或远端获取 CC0/CC-BY 音效到指定目录，可选静音裁剪与 -14 LUFS 规范化并记录归属账本
 * - sfx_inspect：用 FFmpeg/ffprobe 分析本地音频的时长、峰值、积分响度、首尾静音与尾音衰减曲线
 */
import { formatFixed } from '@onset/engine/gofmt';
import { DefaultSfxSilenceThresholdDB, DefaultSfxTargetLUFS, DefaultSfxTruePeakMaxDB } from '@onset/engine/mediaprobe';
import * as sfx from '@onset/engine/sfx';
import { currentEnvironment } from './cli';
import { bool, num, str, strs } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

defineOp({
  name: 'sfx_get',
  cli: ['sfx', 'get'],
  summary: '按 ID 获取 CC0/CC-BY 实录音效到目标目录（支持缓存复用、静音裁剪与 -14 LUFS 规范化）',
  description:
    '按一条或多条规范 ID（如 fs:12345 或纯数字 ID）从本地跨项目缓存或远端获取实录音效，严格校验许可证（默认 cc0，严禁静默下载非商用或未知许可音频；传 by 允许 CC-BY 并同时写入缓存 attribution.json 与目标目录 sfx-credits.json）。开启 normalize 或 trim_silence 时经 FFmpeg 转为 48kHz 立体声 WAV 并按目标响度与真峰值安全上限规范化，可直接接入混音管线。',
  examples: [
    'sfx_get({"ids": ["fs:12345"], "out": "assets/sfx", "normalize": true})',
    'sfx_get({"ids": ["fs:12345", "fs:67890"], "out": "assets/sfx", "license": "by", "normalize": true, "trim_silence": true})',
  ],
  params: {
    ids: {
      type: 'strings',
      description: '一个或多个音效 ID（如 fs:12345 或纯数字 ID）',
      required: true,
      positional: 'rest',
    },
    out: {
      type: 'string',
      description: '目标输出目录（如 assets/sfx），同时写出 sfx-credits.json 归属账本',
      required: true,
    },
    license: {
      type: 'string',
      description: '允许的许可证策略（默认 cc0；可选 cc0 / by / cc0,by，拒绝非商用或未知许可）',
      default: sfx.DefaultSfxLicense,
    },
    normalize: {
      type: 'boolean',
      description: '转为 48kHz 立体声 WAV 并按目标响度（默认 -14 LUFS）与真峰值上限规范化',
      default: false,
    },
    trim_silence: {
      type: 'boolean',
      description: '自动裁去首尾静音（保留瞬态与自然尾音余量）并输出 48kHz 立体声 WAV',
      default: false,
    },
    target_lufs: {
      type: 'number',
      description: '规范化目标积分响度（LUFS，默认 -14）',
      default: DefaultSfxTargetLUFS,
    },
    ceiling_db: {
      type: 'number',
      description: '规范化真峰值上限（dBTP，默认 -1.0）',
      default: DefaultSfxTruePeakMaxDB,
    },
    name: {
      type: 'string',
      description: '可选：单条获取时的自定义文件名前缀（自动清洗防路径穿越）',
    },
  },
  run: async (p, { out, signal }) => {
    const ids = strs(p.ids)
      .map((s) => s.trim())
      .filter(Boolean);
    if (ids.length === 0) throw new ParamError('sfx_get 至少需要一个音效 ID');
    const outDir = str(p.out).trim();
    if (!outDir) throw new ParamError('sfx_get 的 out 目录不能为空');

    const targetLufs = isParamProvided(p, 'target_lufs') ? num(p.target_lufs) : DefaultSfxTargetLUFS;
    if (!Number.isFinite(targetLufs) || targetLufs < -36 || targetLufs > -6) {
      throw new ParamError('target_lufs 必须在 -36 到 -6 之间');
    }
    const ceilingDb = isParamProvided(p, 'ceiling_db') ? num(p.ceiling_db) : DefaultSfxTruePeakMaxDB;
    if (!Number.isFinite(ceilingDb) || ceilingDb < -12 || ceilingDb > -0.1) {
      throw new ParamError('ceiling_db 必须在 -12 到 -0.1 之间');
    }

    const res = await sfx.getSfx({
      ids,
      outDir,
      license: str(p.license).trim() || sfx.DefaultSfxLicense,
      normalize: bool(p.normalize),
      trimSilence: bool(p.trim_silence),
      targetLufs,
      ceilingDb,
      name: str(p.name).trim() || undefined,
      env: currentEnvironment(),
      signal,
    });

    out.write(`已获取 ${res.items.length} 条音效到 ${res.out_dir}（许可策略：${res.license_policy}）：\n`);
    for (const item of res.items) {
      const flags = [
        item.from_cache ? '命中缓存' : '新下载',
        item.normalized ? '已规范化 48k WAV' : '原始格式',
        ...(item.trimmed_silence ? ['已裁静音'] : []),
      ].join(' / ');
      const lufsText =
        item.acoustic && item.acoustic.integrated_lufs !== null
          ? `，${formatFixed(item.acoustic.integrated_lufs, 1)} LUFS / 真峰 ${formatFixed(item.acoustic.true_peak_dbtp, 1)} dBTP`
          : '';
      out.write(`  - ${item.id} → ${item.file}（${item.license_short}，${flags}${lufsText}）\n`);
      if (item.attribution_required) {
        out.write(`    需署名：${item.attribution}\n`);
      }
    }
    out.write(`归属账本：${res.credits_path}\n`);
    return { data: res };
  },
});

defineOp({
  name: 'sfx_inspect',
  cli: ['sfx', 'inspect'],
  summary: '用 FFmpeg/ffprobe 分析本地音效时长、峰值、积分响度、首尾静音与尾音衰减特征',
  description:
    '检测本地音效文件（WAV / MP3 / OGG / FLAC / M4A 等）的采样率、声道数、编码格式、精确时长、整段 RMS、样本峰值、EBU R128 积分响度与真峰值、首尾静音裁剪建议、尾音能量衰减曲线（tail energy profile）以及面向 -14 LUFS 混音的安全建议增益。',
  examples: [
    'sfx_inspect({"file": "assets/sfx/whoosh.wav"})',
    'sfx_inspect({"file": "assets/sfx/paper.wav", "silence_threshold_db": -40, "target_lufs": -14})',
  ],
  params: {
    file: {
      type: 'string',
      description: '待分析的本地音频文件路径',
      required: true,
      positional: 0,
    },
    silence_threshold_db: {
      type: 'number',
      description: '首尾静音判定阈值（dBFS，默认 -45）',
      default: DefaultSfxSilenceThresholdDB,
    },
    target_lufs: {
      type: 'number',
      description: '计算建议增益时的目标积分响度（LUFS，默认 -14）',
      default: DefaultSfxTargetLUFS,
    },
    ceiling_db: {
      type: 'number',
      description: '安全增益的真峰值上限（dBTP，默认 -1.0）',
      default: DefaultSfxTruePeakMaxDB,
    },
  },
  run: (p, { out }) => {
    const file = str(p.file).trim();
    if (!file) throw new ParamError('sfx_inspect 的 file 不能为空');

    const silenceThresholdDb = isParamProvided(p, 'silence_threshold_db')
      ? num(p.silence_threshold_db)
      : DefaultSfxSilenceThresholdDB;
    if (!Number.isFinite(silenceThresholdDb) || silenceThresholdDb < -100 || silenceThresholdDb > -5) {
      throw new ParamError('silence_threshold_db 必须在 -100 到 -5 之间');
    }
    const targetLufs = isParamProvided(p, 'target_lufs') ? num(p.target_lufs) : DefaultSfxTargetLUFS;
    if (!Number.isFinite(targetLufs) || targetLufs < -36 || targetLufs > -6) {
      throw new ParamError('target_lufs 必须在 -36 到 -6 之间');
    }
    const ceilingDb = isParamProvided(p, 'ceiling_db') ? num(p.ceiling_db) : DefaultSfxTruePeakMaxDB;
    if (!Number.isFinite(ceilingDb) || ceilingDb < -12 || ceilingDb > -0.1) {
      throw new ParamError('ceiling_db 必须在 -12 到 -0.1 之间');
    }

    const profile = sfx.inspectSfxFile(file, {
      silenceThresholdDb,
      targetLufs,
      ceilingDb,
      env: currentEnvironment(),
    });

    const lufsText =
      profile.integrated_lufs !== null ? `${formatFixed(profile.integrated_lufs, 1)} LUFS` : '未触发门限（短促瞬态）';
    out.write(
      `音效声学分析：${profile.file}\n` +
        `  规格：${formatFixed(profile.duration_seconds, 3)}s，${profile.sample_rate}Hz，${profile.channels} 声道，${profile.codec}\n` +
        `  响度：RMS ${formatFixed(profile.rms_db, 2)} dBFS，样本峰值 ${formatFixed(profile.sample_peak_db, 2)} dBFS，真峰值 ${formatFixed(profile.true_peak_dbtp, 2)} dBTP，积分响度 ${lufsText}\n` +
        `  静音：前静音 ${formatFixed(profile.silence.leading_silence_seconds, 3)}s，尾静音 ${formatFixed(profile.silence.trailing_silence_seconds, 3)}s（${profile.silence.trim_recommended ? '建议裁剪首尾静音' : '无需裁剪'}）\n` +
        `  尾音：${profile.tail.character}（尾窗 ${formatFixed(profile.tail.window_seconds, 2)}s，尾 RMS ${formatFixed(profile.tail.tail_rms_db, 1)} dBFS，衰减 ${formatFixed(profile.tail.decay_db_per_second, 1)} dB/s）\n` +
        `  混音建议增益：${formatFixed(profile.recommended_gain_db, 2)} dB（目标 ${formatFixed(profile.target_lufs, 1)} LUFS，上限 ${formatFixed(profile.ceiling_db, 1)} dBTP）\n`,
    );
    return { data: profile };
  },
});
