/**
 * Clean-room single-machine Blender shot-lock contract validation, 4/16/48 linear timing calibration,
 * 5x <=960px 1:1 local crop box math, and SHA-256 lock receipt verification.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import { decodePngRgb } from '../mediaprobe/png_codec';
import { existingFile, outputPath } from './paths';
import { BlenderProcessError, type BlenderRunResult, type RunBlenderOptions, runBlender } from './runner';
import {
  fstopFloorForSize,
  parseShotLockContract,
  readShotLockContract,
  type ShotLockContract,
  type ShotSize,
} from './shot-lock-contract';
import { ShotLockCropTags, shotLockPythonSource } from './shot-lock-script';

export { fstopFloorForSize, parseShotLockContract, readShotLockContract, type ShotLockContract, type ShotSize };

export const DefaultShotLockBudgetSeconds = 60;
export const MinShotLockReachSamples = 64;
export const MaxShotLockCropSize = 960;
export const ShotLockCropFiles = ['crop_c.png', 'crop_l.png', 'crop_r.png', 'crop_s.png', 'crop_b.png'] as const;
export const ShotLockRuleNames = [
  'resolution_ok',
  'fps_ok',
  'frames_ok',
  'camera_ok',
  'time_ok',
  'not_black',
  'camera_zone_ok',
  'subject_in_frame_ok',
  'dof_ok',
  'lens_ok',
  'no_python_drivers_ok',
  'must_see_ok',
] as const;

export type ShotLockCropTag = (typeof ShotLockCropTags)[number];
export type ShotLockCropBox = [x0: number, y0: number, x1: number, y1: number];

export interface ShotLockTiming {
  warm_s?: number;
  s16_s: number;
  s48_s: number;
  per_sample_s: number;
  fixed_s: number;
  budget_s: number;
  reach_samples: number;
  time_ok: boolean;
}
export interface ShotLockCropEntry {
  file: string;
  box: ShotLockCropBox;
  sha256: string;
}
export interface ShotLockReceipt {
  schema: 1;
  shot_id: string;
  blend_sha256: string;
  contract_sha256: string;
  budget_s: number;
  rules_only: boolean;
  pass: boolean;
  as_delivered: Record<string, unknown>;
  timing: ShotLockTiming | null;
  rules: Record<string, boolean>;
  rules_failed: string[];
  unmeasured: string[];
  must_see: Record<string, number>;
  python_drivers: number;
  crops: Partial<Record<ShotLockCropTag, ShotLockCropEntry>>;
  proof_files: Record<string, string>;
  errors: string[];
}
export interface ShotLockOptions {
  contractPath: string;
  outDir: string;
  budgetS?: number;
  rulesOnly?: boolean;
  env?: Record<string, string | undefined>;
  executable?: string;
  projectDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  tempRoot?: string;
  runner?: (options: RunBlenderOptions) => Promise<BlenderRunResult>;
}
export interface ShotLockUnavailable {
  ok: true;
  installed: false;
  available: false;
  reason: string;
  blend_sha256: string;
  contract_sha256: string;
  planned_rules: readonly string[];
  planned_crops: readonly string[];
}
export interface ShotLockResult {
  ok: true;
  installed: true;
  available: true;
  pass: boolean;
  receipt_path: string;
  receipt: ShotLockReceipt;
  executable: string | null;
}

const sha256Buf = (data: Uint8Array) => crypto.createHash('sha256').update(data).digest('hex');
const sha256File = (file: string) => sha256Buf(fs.readFileSync(file));

function assertNoSymlink(target: string, label: string): void {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error(`${label} 不能是符号链接：${target}`);
}

function assertOutputDirSafe(outDir: string): void {
  const resolved = path.resolve(outDir);
  assertNoSymlink(resolved, '输出目录');
  for (const name of ['proof_mid.png', ...ShotLockCropFiles, 'lock-receipt.json']) {
    assertNoSymlink(path.join(resolved, name), `输出文件 ${name}`);
  }
}

/** 4/16/48 linear timing model: per = max((t48 - t16)/32, 1e-3), fixed = max(t16 - 16*per, 0). */
export function calibrateLinearTiming(
  s16Seconds: number,
  s48Seconds: number,
  budgetSeconds = DefaultShotLockBudgetSeconds,
  warmSeconds?: number,
): ShotLockTiming {
  if (!Number.isFinite(s16Seconds) || s16Seconds < 0 || !Number.isFinite(s48Seconds) || s48Seconds < 0)
    throw new Error('timing 采样耗时必须是非负有限数字');
  if (!Number.isFinite(budgetSeconds) || budgetSeconds <= 0) throw new Error('budget_s 必须是有限正数');
  const per = Math.max((s48Seconds - s16Seconds) / 32, 1e-3);
  const fixed = Math.max(s16Seconds - 16 * per, 0);
  const reach = Math.floor(Math.max(budgetSeconds - fixed - 2, 0) / per);
  return {
    ...(warmSeconds !== undefined ? { warm_s: Number(warmSeconds.toFixed(4)) } : {}),
    s16_s: Number(s16Seconds.toFixed(4)),
    s48_s: Number(s48Seconds.toFixed(4)),
    per_sample_s: Number(per.toFixed(6)),
    fixed_s: Number(fixed.toFixed(4)),
    budget_s: budgetSeconds,
    reach_samples: reach,
    time_ok: reach >= MinShotLockReachSamples,
  };
}

/** Compute 5 <=960px 1:1 square crop boxes (c/l/r/s/b) with auto-offset for s near center. */
export function computeShotLockCropBoxes(
  width: number,
  height: number,
  subjectNdc?: [number, number],
): Record<ShotLockCropTag, ShotLockCropBox> {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw new Error('分辨率必须是正整数');
  const size = Math.min(MaxShotLockCropSize, width, height);
  let sx = subjectNdc ? Math.min(Math.max(subjectNdc[0], 0), 1) : 0.5;
  const sy = subjectNdc ? Math.min(Math.max(subjectNdc[1], 0), 1) : 0.62;
  if (Math.abs(sx - 0.5) * width < size * 0.4 && Math.abs(sy - 0.5) * height < size * 0.4)
    sx = 0.5 + (sx <= 0.5 ? 0.28 : -0.28);
  const centres: Record<ShotLockCropTag, [number, number]> = {
    c: [0.5, 0.5],
    l: [0.2, 0.55],
    r: [0.8, 0.55],
    s: [sx, sy],
    b: [0.5, 0.82],
  };
  const out = {} as Record<ShotLockCropTag, ShotLockCropBox>;
  for (const tag of ShotLockCropTags) {
    const [cx, cy] = centres[tag];
    const x0 = Math.trunc(Math.min(Math.max(cx * width - size / 2, 0), width - size));
    const y0 = Math.trunc(Math.min(Math.max(cy * height - size / 2, 0), height - size));
    out[tag] = [x0, y0, x0 + size, y0 + size];
  }
  return out;
}

export function verifyShotLockReceipt(
  receiptPath: string,
  blendPath?: string,
): { ok: boolean; problems: string[]; receipt: ShotLockReceipt } {
  const resolvedReceipt = path.resolve(receiptPath);
  assertNoSymlink(resolvedReceipt, 'lock-receipt.json');
  const dir = path.dirname(resolvedReceipt);
  const receipt = JSON.parse(fs.readFileSync(resolvedReceipt, 'utf8')) as ShotLockReceipt;
  const problems: string[] = [];
  if (blendPath && sha256File(blendPath) !== receipt.blend_sha256) problems.push('源 .blend SHA-256 与封签不一致');
  const requiredProofs = receipt.rules_only ? [] : ['proof_mid.png', ...ShotLockCropFiles];
  for (const name of requiredProofs) {
    if (!Object.prototype.hasOwnProperty.call(receipt.proof_files ?? {}, name) || !receipt.proof_files[name]) {
      problems.push(`缺少证据记录：${name}`);
    }
  }
  const allProofNames = [...new Set([...requiredProofs, ...Object.keys(receipt.proof_files ?? {})])].sort(compareBytes);
  for (const name of allProofNames) {
    const expectedHash = receipt.proof_files?.[name];
    const full = path.join(dir, name);
    if (!fs.existsSync(full)) {
      if (expectedHash) problems.push(`缺少证据文件：${name}`);
      continue;
    }
    if (fs.lstatSync(full).isSymbolicLink()) {
      problems.push(`证据文件不能是符号链接：${name}`);
      continue;
    }
    if (expectedHash && sha256File(full) !== expectedHash) problems.push(`证据文件哈希不匹配：${name}`);
  }
  for (const tag of ShotLockCropTags) {
    const expectedFile = `crop_${tag}.png`;
    const entry = receipt.crops?.[tag];
    if (!entry) {
      if (!receipt.rules_only) problems.push(`缺少裁剪记录：${expectedFile}`);
      continue;
    }
    if (entry.file !== expectedFile) {
      problems.push(`crop_${tag} 文件名不匹配：期望 ${expectedFile}，实际 ${entry.file}`);
      continue;
    }
    if (receipt.proof_files?.[expectedFile] && entry.sha256 !== receipt.proof_files[expectedFile]) {
      problems.push(`crop_${tag} 摘要与 proof_files 不一致`);
    }
    const full = path.join(dir, entry.file);
    if (!fs.existsSync(full) || fs.lstatSync(full).isSymbolicLink()) continue;
    const w = entry.box[2] - entry.box[0];
    const h = entry.box[3] - entry.box[1];
    if (w !== h || w <= 0 || w > MaxShotLockCropSize) {
      problems.push(`crop_${tag} 尺寸非法：${w}x${h}`);
      continue;
    }
    try {
      const dec = decodePngRgb(fs.readFileSync(full));
      if (dec.width !== w || dec.height !== h)
        problems.push(`crop_${tag} PNG 尺寸不匹配：期望 ${w}x${h}，实际 ${dec.width}x${dec.height}`);
    } catch (err) {
      problems.push(`crop_${tag} PNG 解码失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { ok: problems.length === 0, problems, receipt };
}

export async function lockBlenderShot(
  blend: string,
  options: ShotLockOptions,
): Promise<ShotLockResult | ShotLockUnavailable> {
  const source = existingFile(blend, 'blend', '.blend');
  const contractFile = existingFile(options.contractPath, 'contract', '.json');
  const { contract, sha256: contractSha } = readShotLockContract(contractFile);
  const budgetS = options.budgetS ?? DefaultShotLockBudgetSeconds;
  if (!Number.isFinite(budgetS) || budgetS <= 0) throw new Error('budget_s 必须是有限正数');
  const outDir = outputPath(options.outDir, 'outDir');
  assertOutputDirSafe(outDir);
  const beforeBlendSha = sha256File(source);
  const temporary = fs.mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), 'onset-shot-lock-'));
  const scriptPath = path.join(temporary, 'shot_lock.py');
  const contractSnapshotPath = path.join(temporary, 'contract.json');
  const stageDir = path.join(temporary, 'out');
  try {
    fs.mkdirSync(stageDir, { mode: 0o700 });
    fs.writeFileSync(scriptPath, shotLockPythonSource(), { mode: 0o600 });
    fs.writeFileSync(contractSnapshotPath, `${marshalIndent(contract, '  ', false)}\n`, { mode: 0o600 });
    const run = options.runner ?? runBlender;
    const args = [
      '--contract',
      contractSnapshotPath,
      '--out',
      stageDir,
      '--budget-s',
      String(budgetS),
      ...(options.rulesOnly ? ['--rules-only'] : []),
    ];
    const result = await run({
      script: scriptPath,
      blend: source,
      disableAutoexec: true,
      env: options.env,
      executable: options.executable,
      projectDir: options.projectDir,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      args,
    });
    if (sha256File(source) !== beforeBlendSha) throw new Error(`shot-lock 意外改写了源 .blend：${source}`);
    if (result.code === 2 && result.installHint !== undefined) {
      return {
        ok: true,
        installed: false,
        available: false,
        reason: result.error ?? result.installHint,
        blend_sha256: beforeBlendSha,
        contract_sha256: contractSha,
        planned_rules: [...ShotLockRuleNames],
        planned_crops: [...ShotLockCropFiles],
      };
    }
    if (!result.ok || !result.data)
      throw new BlenderProcessError(
        result.code === 0 ? 1 : result.code,
        result.error ?? 'shot-lock 没有返回 JSON',
        result,
      );
    const data = result.data;
    if (data.blend_sha256 !== beforeBlendSha) throw new Error('shot-lock 返回的 blend_sha256 与源文件不一致');
    assertOutputDirSafe(outDir);
    fs.mkdirSync(outDir, { recursive: true });
    const rules = (data.rules ?? {}) as Record<string, boolean>;
    const rulesFailed = Object.keys(rules)
      .filter((k) => rules[k] !== true)
      .sort(compareBytes);
    const errors = Array.isArray(data.errors) ? data.errors.map(String) : [];
    const explicitFailure = data.pass === false || rulesFailed.length > 0 || errors.length > 0;
    const proofFiles: Record<string, string> = {};
    const crops: Partial<Record<ShotLockCropTag, ShotLockCropEntry>> = {};
    let incompleteEvidence = false;
    const publishEvidence = (name: string): string | null => {
      const staged = path.join(stageDir, name);
      if (!fs.existsSync(staged)) return null;
      assertNoSymlink(staged, `暂存证据 ${name}`);
      const target = path.join(outDir, name);
      assertNoSymlink(target, `输出文件 ${name}`);
      const bytes = fs.readFileSync(staged);
      atomicWrite(target, bytes, 0o644);
      return sha256Buf(bytes);
    };
    if (!options.rulesOnly) {
      const midDigest = publishEvidence('proof_mid.png');
      if (!midDigest) {
        if (!explicitFailure) throw new Error(`shot-lock 缺少输出：${path.join(stageDir, 'proof_mid.png')}`);
        incompleteEvidence = true;
      } else {
        proofFiles['proof_mid.png'] = midDigest;
        const rawCrops = (data.crops ?? {}) as Record<string, { file: string; box: ShotLockCropBox }>;
        for (const tag of ShotLockCropTags) {
          const entry = rawCrops[tag];
          const expected = `crop_${tag}.png`;
          if (!entry || entry.file !== expected) throw new Error(`shot-lock 缺少裁剪记录：${expected}`);
          const digest = publishEvidence(expected);
          if (!digest) throw new Error(`shot-lock 缺少裁剪图片：${path.join(stageDir, expected)}`);
          proofFiles[expected] = digest;
          crops[tag] = { file: expected, box: entry.box, sha256: digest };
        }
      }
    }
    const sortedProofs: Record<string, string> = {};
    for (const k of Object.keys(proofFiles).sort(compareBytes)) sortedProofs[k] = proofFiles[k]!;
    const passed = !incompleteEvidence && errors.length === 0 && rulesFailed.length === 0 && data.pass !== false;
    const receipt: ShotLockReceipt = {
      schema: 1,
      shot_id: contract.shot_id,
      blend_sha256: beforeBlendSha,
      contract_sha256: contractSha,
      budget_s: budgetS,
      rules_only: Boolean(options.rulesOnly),
      pass: passed,
      as_delivered: (data.as_delivered ?? {}) as Record<string, unknown>,
      timing: (data.timing as ShotLockTiming | null) ?? null,
      rules,
      rules_failed: rulesFailed,
      unmeasured: Array.isArray(data.unmeasured) ? data.unmeasured.map(String) : [],
      must_see: (data.must_see ?? {}) as Record<string, number>,
      python_drivers: typeof data.python_drivers === 'number' ? data.python_drivers : 0,
      crops,
      proof_files: sortedProofs,
      errors,
    };
    const receiptPath = path.join(outDir, 'lock-receipt.json');
    atomicWrite(receiptPath, `${marshalIndent(receipt, '  ', false)}\n`, 0o644);
    return {
      ok: true,
      installed: true,
      available: true,
      pass: passed,
      receipt_path: receiptPath,
      receipt,
      executable: result.executable,
    };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
