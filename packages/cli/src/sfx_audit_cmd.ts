/**
 * CLI-only sound mix audit operation:
 * - sfx_verify_mix: pure-Node WAV/stem-sum parity, audibility floor, repeated-grain & loop audit,
 *   optional double-run SHA-256 comparison, and optional visual spectrogram PNG sheet.
 * Keeps Compact MCP Core delta at exactly +0 B.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { auditSoundMix, DefaultAudibilityFloorDb, type StemMixInput, writeSoundSheetPng } from '@onset/engine/foley';
import { formatFixed } from '@onset/engine/gofmt';
import { ExitError } from './cobra';
import { bool, num, str, strs } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';
import { rejectInputOutputConflicts } from './sfx_auto_cmd';

function requiredFile(raw: unknown, label: string): string {
  const file = str(raw).trim();
  if (!file) throw new ParamError(`${label} 不能为空`);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new ParamError(`${label} 不存在或不是文件：${file}`);
  return path.resolve(file);
}

function parseStemArg(spec: string): StemMixInput {
  const trimmed = spec.trim();
  if (!trimmed) throw new ParamError('--stems 条目不能为空');
  const eq = trimmed.lastIndexOf('=');
  if (eq > 0 && /^-?\d+(?:\.\d+)?$/.test(trimmed.slice(eq + 1).trim())) {
    const file = requiredFile(trimmed.slice(0, eq), '分轨 WAV');
    const gain = Number(trimmed.slice(eq + 1).trim());
    if (!Number.isFinite(gain)) throw new ParamError(`分轨增益无效：${trimmed}`);
    return { name: path.basename(file), wav: file, gain };
  }
  const file = requiredFile(trimmed, '分轨 WAV');
  return { name: path.basename(file), wav: file, gain: 1 };
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

defineOp({
  name: 'sfx_verify_mix',
  cli: ['sfx', 'verify-mix'],
  scopes: ['cli'],
  summary: '纯 Node 校验 WAV 混音：分轨求和一致、可听度底线、重复 grain、循环与双跑哈希',
  description:
    '零外部依赖检查 16-bit PCM WAV 的采样数、NaN/Inf/削波、分轨精确求和（gain * stem = mix）、可听度底线（最响 1 秒低于 mix >30 dB 提示）、40ms 重复 grain 与循环自相关；可选 --compare-mix 校验双跑字节一致，可选 --sheet 输出纯 Node 视觉声谱图 PNG。',
  examples: [
    'sfx_verify_mix({"mix":"production/audio/foley-bed.wav","stems":["stem1.wav","stem2.wav"],"sheet":"production/audio/sound-sheet.png"})',
  ],
  params: {
    mix: { type: 'string', description: '待审计的 16-bit PCM WAV 混音文件', required: true, positional: 0 },
    stems: { type: 'strings', description: '可选分轨列表（支持 "path" 或 "path=gain"）' },
    expect_samples: { type: 'integer', description: '可选期望总采样帧数' },
    audibility_floor_db: {
      type: 'number',
      description: '分轨最响 1 秒相对 mix 的可听度底线阈值（dB，默认 30）',
      default: DefaultAudibilityFloorDb,
    },
    compare_mix: { type: 'string', description: '可选第二次运行的混音 WAV，用于双跑 SHA-256 字节一致性比对' },
    sheet: { type: 'string', description: '可选输出视觉声谱图 PNG 路径' },
    strict: { type: 'boolean', description: '若校验未通过则以退出码 1 返回失败', default: false },
  },
  run: (p, { out }) => {
    const mixFile = requiredFile(p.mix, '混音 WAV');
    const stems = strs(p.stems).map(parseStemArg);
    const expectFrames = isParamProvided(p, 'expect_samples') ? num(p.expect_samples) : undefined;
    if (expectFrames !== undefined && (!Number.isSafeInteger(expectFrames) || expectFrames < 1)) {
      throw new ParamError('expect_samples 必须是正整数');
    }
    const floorDb = isParamProvided(p, 'audibility_floor_db') ? num(p.audibility_floor_db) : DefaultAudibilityFloorDb;
    if (!Number.isFinite(floorDb) || floorDb <= 0 || floorDb > 120) {
      throw new ParamError('audibility_floor_db 必须在 (0, 120] 之间');
    }
    const compareRaw = str(p.compare_mix).trim();
    const compareFile = compareRaw ? requiredFile(compareRaw, 'compare_mix WAV') : undefined;
    const sheetRaw = str(p.sheet).trim();
    let sheetPath: string | undefined;
    if (sheetRaw) {
      if (!path.isAbsolute(sheetRaw) && sheetRaw.includes('..')) {
        throw new ParamError(`输出路径不允许包含 ..：${sheetRaw}`);
      }
      sheetPath = path.resolve(sheetRaw);
      const inputs: Array<readonly [string, string]> = [
        ['混音 WAV', mixFile],
        ...stems.map((s, idx) => [`分轨 ${idx + 1}（${s.name}）`, String(s.wav)] as const),
        ...(compareFile ? [['compare_mix WAV', compareFile] as const] : []),
      ];
      rejectInputOutputConflicts(inputs, [['声谱图', sheetPath]]);
    }
    const report = auditSoundMix({
      mixWav: mixFile,
      stems,
      expectedFrames: expectFrames,
      audibilityFloorDb: floorDb,
    });
    let doubleRun: { ok: boolean; compare_mix: string; sha_a: string; sha_b: string } | undefined;
    if (compareFile) {
      const shaB = sha256File(compareFile);
      const match = report.mix_sha256 === shaB;
      doubleRun = { ok: match, compare_mix: compareFile, sha_a: report.mix_sha256, sha_b: shaB };
      if (!match) {
        report.failures.push(`双跑字节不一致：${report.mix_sha256} !== ${shaB}`);
        report.ok = false;
      }
    }
    let sheetInfo: { path: string; width: number; height: number; clipping_samples: number } | undefined;
    if (sheetPath) {
      const rendered = writeSoundSheetPng(sheetPath, {
        wav: fs.readFileSync(mixFile),
        title: path.basename(mixFile),
        onsetsSeconds: report.onsets_samples.map((s) => s / report.sample_rate),
        loopLagSeconds: report.loop_check?.loop ? report.loop_check.lag_s : undefined,
      });
      sheetInfo = {
        path: sheetPath,
        width: rendered.width,
        height: rendered.height,
        clipping_samples: rendered.clipping_samples,
      };
    }
    const data = {
      ...report,
      ...(doubleRun ? { double_run: doubleRun } : {}),
      ...(sheetInfo ? { sheet: sheetInfo } : {}),
    };
    out.write(
      `混音审计：${data.ok ? '通过' : '未通过'}（${data.sample_rate}Hz/${data.channels}ch/${data.frames} 帧，峰值 ${formatFixed(data.sanity.peak_db, 2)} dBFS，onset ${data.onsets_samples.length}）\n`,
    );
    if (data.sum_check) out.write(`分轨求和：${data.sum_check.ok ? '精确一致' : data.sum_check.problems.join('；')}\n`);
    if (doubleRun) out.write(`双跑确定性：${doubleRun.ok ? 'SHA-256 一致' : '不一致'}\n`);
    if (sheetInfo) out.write(`声谱图：${sheetInfo.path}（${sheetInfo.width}x${sheetInfo.height}）\n`);
    for (const msg of data.failures) out.write(`失败：${msg}\n`);
    for (const msg of data.findings) out.write(`提示：${msg}\n`);
    if (bool(p.strict) && !data.ok) {
      throw new ExitError(1, `混音审计未通过：${data.failures.join('；') || '存在采样异常'}`);
    }
    return { data };
  },
});
