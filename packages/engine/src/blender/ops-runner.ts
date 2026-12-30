/**
 * Clean-room dry-run validator and transactional executor for BlenderOpBatch jobs.
 * Workflow inspired by sixtysevenlf/dsh-blender-plugin (BSD-3-Clause); no source copied.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BlenderCheckpoint, type RestoreCheckpointResult, restoreCheckpoint, saveCheckpoint } from './checkpoint';
import type { BlenderDaemonClient } from './daemon';
import type { BlenderDenoisePreset, BlenderDevicePreset } from './device-presets';
import {
  type BlenderOpBatch,
  type BlenderOpDryRunPlan,
  buildDryRunPlan,
  parseOpBatchFile,
  validateOpBatch,
} from './ops-contract';
import { compileOpBatchScript } from './ops-script';
import { existingFile, outputPath } from './paths';
import { type BlenderRunResult, type RunBlenderOptions, runBlender } from './runner';

export interface RunBlenderOpsOptions {
  blend?: string;
  out?: string;
  dryRun?: boolean;
  device?: BlenderDevicePreset;
  denoise?: BlenderDenoisePreset;
  checkpoint?: boolean;
  checkpointWorkDir?: string;
  checkpointLabel?: string;
  env?: Record<string, string | undefined>;
  executable?: string;
  projectDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  tempRoot?: string;
  runner?: (options: RunBlenderOptions) => Promise<BlenderRunResult>;
  daemon?: Pick<BlenderDaemonClient, 'request'>;
}

export interface BlenderOpsDryRunResult {
  ok: true;
  dry_run: true;
  installed: null;
  plan: BlenderOpDryRunPlan;
  script_sha256: string;
  checkpoint: null;
  rolled_back: false;
}

export interface BlenderOpsUnavailableResult {
  ok: true;
  dry_run: false;
  installed: false;
  available: false;
  reason: string;
  plan: BlenderOpDryRunPlan;
  checkpoint: BlenderCheckpoint | null;
  rolled_back: false;
}

export interface BlenderOpsSuccessResult {
  ok: true;
  dry_run: false;
  installed: true;
  available: true;
  applied: number;
  steps: unknown[];
  outputs: string[];
  saved?: string;
  plan: BlenderOpDryRunPlan;
  checkpoint: BlenderCheckpoint | null;
  rolled_back: false;
  executable: string | null;
}

export interface BlenderOpsFailureResult {
  ok: false;
  dry_run: false;
  installed: true;
  code: 1 | 3;
  error: string;
  failed_index?: number;
  failed_op?: string;
  plan: BlenderOpDryRunPlan;
  checkpoint: BlenderCheckpoint | null;
  rolled_back: boolean;
  rollback_restored?: RestoreCheckpointResult;
}

export type RunBlenderOpsResult =
  BlenderOpsDryRunResult | BlenderOpsUnavailableResult | BlenderOpsSuccessResult | BlenderOpsFailureResult;

function commonAncestorDir(paths: readonly string[]): string {
  if (paths.length === 0) return process.cwd();
  const dirs = paths.map((p) => path.resolve(path.dirname(p)));
  let candidate = dirs[0]!;
  for (const dir of dirs.slice(1)) {
    while (true) {
      const rel = path.relative(candidate, dir);
      if (rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))) break;
      const parent = path.dirname(candidate);
      if (parent === candidate) break;
      candidate = parent;
    }
  }
  return candidate;
}

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function rollbackOutputs(
  workDir: string,
  blendPath: string | undefined,
  blendCheckpoint: BlenderCheckpoint | null,
  outPath: string | undefined,
  outCheckpoint: BlenderCheckpoint | null,
  outExistedBefore: boolean,
): { rolledBack: boolean; restored?: RestoreCheckpointResult } {
  let rolledBack = false;
  let restored: RestoreCheckpointResult | undefined;
  if (blendCheckpoint && blendPath) {
    restored = restoreCheckpoint(blendCheckpoint.id, blendPath, { workDir });
    rolledBack = true;
  }
  if (outPath && outPath !== blendPath) {
    if (outCheckpoint) {
      restoreCheckpoint(outCheckpoint.id, outPath, { workDir });
      rolledBack = true;
    } else if (!outExistedBefore && fs.existsSync(outPath)) {
      fs.rmSync(outPath, { force: true });
      rolledBack = true;
    }
  }
  return { rolledBack, ...(restored ? { restored } : {}) };
}

function failurePayload(
  plan: BlenderOpDryRunPlan,
  error: string,
  code: 1 | 3,
  checkpoint: BlenderCheckpoint | null,
  rollback: { rolledBack: boolean; restored?: RestoreCheckpointResult },
  extra?: Record<string, unknown> | null,
): BlenderOpsFailureResult {
  const failedIndex = typeof extra?.failed_index === 'number' ? extra.failed_index : undefined;
  const failedOp = typeof extra?.failed_op === 'string' ? extra.failed_op : undefined;
  return {
    ok: false,
    dry_run: false,
    installed: true,
    code,
    error,
    ...(failedIndex !== undefined ? { failed_index: failedIndex } : {}),
    ...(failedOp !== undefined ? { failed_op: failedOp } : {}),
    plan,
    checkpoint,
    rolled_back: rollback.rolledBack,
    ...(rollback.restored ? { rollback_restored: rollback.restored } : {}),
  };
}

/** Validate a BlenderOpBatch and either dry-run or execute it with optional checkpoint rollback. */
export async function runBlenderOps(
  batchInput: BlenderOpBatch | string,
  options: RunBlenderOpsOptions = {},
): Promise<RunBlenderOpsResult> {
  const batch = typeof batchInput === 'string' ? parseOpBatchFile(batchInput).batch : validateOpBatch(batchInput);
  const plan = buildDryRunPlan(batch);
  if (options.dryRun) {
    if (options.blend) outputPath(options.blend, 'blend', '.blend');
    if (options.out) outputPath(options.out, 'out', '.blend');
    const source = compileOpBatchScript(batch, {
      mode: 'standalone',
      outBlendPath: options.out,
      device: options.device,
      denoise: options.denoise,
    });
    return {
      ok: true,
      dry_run: true,
      installed: null,
      plan,
      script_sha256: sha256Text(source),
      checkpoint: null,
      rolled_back: false,
    };
  }
  const blendPath = options.blend ? existingFile(options.blend, 'blend', '.blend') : undefined;
  const outPath = options.out ? outputPath(options.out, 'out', '.blend') : undefined;
  const outExistedBefore = outPath ? fs.existsSync(outPath) : false;
  let cpWorkDir = '';
  let blendCheckpoint: BlenderCheckpoint | null = null;
  let outCheckpoint: BlenderCheckpoint | null = null;
  if (options.checkpoint) {
    const targets = [blendPath, outPath].filter((v): v is string => Boolean(v));
    cpWorkDir = options.checkpointWorkDir ? path.resolve(options.checkpointWorkDir) : commonAncestorDir(targets);
    if (blendPath) {
      blendCheckpoint = saveCheckpoint(blendPath, {
        workDir: cpWorkDir,
        label: options.checkpointLabel ?? 'pre-blender-ops',
      });
    }
    if (outPath && outPath !== blendPath && outExistedBefore) {
      outCheckpoint = saveCheckpoint(outPath, { workDir: cpWorkDir, label: 'pre-blender-ops-out' });
    }
  }
  const doRollback = () =>
    options.checkpoint
      ? rollbackOutputs(cpWorkDir, blendPath, blendCheckpoint, outPath, outCheckpoint, outExistedBefore)
      : { rolledBack: false };

  if (options.daemon) {
    const code = compileOpBatchScript(batch, {
      mode: 'daemon',
      openBlendPath: blendPath,
      outBlendPath: outPath,
      device: options.device,
      denoise: options.denoise,
    });
    try {
      const resp = await options.daemon.request<Record<string, unknown>>(
        { op: 'exec', code },
        { timeoutMs: options.timeoutMs, signal: options.signal },
      );
      if (!resp.available) {
        return {
          ok: true,
          dry_run: false,
          installed: false,
          available: false,
          reason: resp.reason,
          plan,
          checkpoint: blendCheckpoint,
          rolled_back: false,
        };
      }
      if (!resp.ok) {
        const rb = doRollback();
        return failurePayload(plan, resp.error?.message ?? 'Blender daemon ops failed', 1, blendCheckpoint, rb);
      }
      const rawData = resp.data?.result as Record<string, unknown> | undefined;
      return {
        ok: true,
        dry_run: false,
        installed: true,
        available: true,
        applied: typeof rawData?.applied === 'number' ? rawData.applied : batch.ops.length,
        steps: Array.isArray(rawData?.steps) ? rawData.steps : [],
        outputs: Array.isArray(rawData?.outputs) ? rawData.outputs.map(String) : [],
        ...(typeof rawData?.saved === 'string' ? { saved: rawData.saved } : {}),
        plan,
        checkpoint: blendCheckpoint,
        rolled_back: false,
        executable: 'daemon',
      };
    } catch (error) {
      const rb = doRollback();
      return failurePayload(plan, error instanceof Error ? error.message : String(error), 1, blendCheckpoint, rb);
    }
  }

  const temporary = fs.mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), 'onset-blender-ops-'));
  const scriptPath = path.join(temporary, 'ops.py');
  try {
    fs.writeFileSync(
      scriptPath,
      compileOpBatchScript(batch, {
        mode: 'standalone',
        outBlendPath: outPath,
        device: options.device,
        denoise: options.denoise,
      }),
      { mode: 0o600 },
    );
    const run = options.runner ?? runBlender;
    const result = await run({
      script: scriptPath,
      ...(blendPath ? { blend: blendPath, disableAutoexec: true } : {}),
      env: options.env,
      executable: options.executable,
      projectDir: options.projectDir,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
    if (result.code === 2 && result.installHint !== undefined) {
      return {
        ok: true,
        dry_run: false,
        installed: false,
        available: false,
        reason: result.error ?? result.installHint,
        plan,
        checkpoint: blendCheckpoint,
        rolled_back: false,
      };
    }
    if (!result.ok || !result.data || result.data.ok === false) {
      const rb = doRollback();
      const message =
        typeof result.data?.error === 'string'
          ? result.data.error
          : (result.error ?? `Blender ops failed (code ${result.code})`);
      return failurePayload(plan, message, result.code === 3 ? 3 : 1, blendCheckpoint, rb, result.data);
    }
    const data = result.data;
    return {
      ok: true,
      dry_run: false,
      installed: true,
      available: true,
      applied: typeof data.applied === 'number' ? data.applied : batch.ops.length,
      steps: Array.isArray(data.steps) ? data.steps : [],
      outputs: Array.isArray(data.outputs) ? data.outputs.map(String) : [],
      ...(typeof data.saved === 'string' ? { saved: data.saved } : {}),
      plan,
      checkpoint: blendCheckpoint,
      rolled_back: false,
      executable: result.executable,
    };
  } catch (error) {
    const rb = doRollback();
    return failurePayload(plan, error instanceof Error ? error.message : String(error), 1, blendCheckpoint, rb);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
