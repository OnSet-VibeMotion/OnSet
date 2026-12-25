import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { existingFile } from './paths';
import { RigAuditChecklist, rigAuditPythonSource } from './rig-audit-script';
import { BlenderProcessError, type BlenderRunResult, type RunBlenderOptions, runBlender } from './runner';

export { RigAuditChecklist, rigAuditPythonSource } from './rig-audit-script';

export interface RigAuditOptions {
  env?: Record<string, string | undefined>;
  executable?: string;
  projectDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test/integration seam; production always uses the secured Blender runner. */
  runner?: (options: RunBlenderOptions) => Promise<BlenderRunResult>;
}

export interface RigAuditUnavailable {
  ok: true;
  available: false;
  reason: string;
  checklist: typeof RigAuditChecklist;
  read_ledger: { script: string; blend_writes: 0; blend_saves: 0 };
}

export interface RigAuditReport {
  ok: true;
  available: true;
  executable: string | null;
  audit: Record<string, unknown>;
  checklist: typeof RigAuditChecklist;
  read_ledger: { script: string; blend_writes: 0; blend_saves: 0 };
}

/** Read a .blend once and probe pose transforms in memory; never invoke a save operator. */
export async function auditBlenderRig(
  blend: string,
  opts: RigAuditOptions = {},
): Promise<RigAuditReport | RigAuditUnavailable> {
  const input = existingFile(blend, 'blend', '.blend');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-rig-audit-'));
  const script = path.join(temporary, 'rig_audit.py');
  const ledger = {
    script: 'packages/engine/src/blender/rig-audit-script.ts',
    blend_writes: 0,
    blend_saves: 0,
  } as const;
  try {
    fs.writeFileSync(script, rigAuditPythonSource(), { mode: 0o600 });
    const run = opts.runner ?? runBlender;
    const result = await run({
      script,
      blend: input,
      env: opts.env,
      executable: opts.executable,
      projectDir: opts.projectDir,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    // Detection failures carry installHint; a launched Blender process may itself exit 2.
    if (result.code === 2 && result.installHint !== undefined) {
      return {
        ok: true,
        available: false,
        reason: result.error ?? result.installHint ?? 'Blender 不可用；已返回静态绑定检查清单',
        checklist: RigAuditChecklist,
        read_ledger: ledger,
      };
    }
    if (!result.ok || !result.data)
      throw new BlenderProcessError(
        result.code === 0 ? 1 : result.code,
        result.error ?? '绑定审计没有返回 JSON',
        result,
      );
    return {
      ok: true,
      available: true,
      executable: result.executable,
      audit: result.data,
      checklist: RigAuditChecklist,
      read_ledger: ledger,
    };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
