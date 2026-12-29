/**
 * Clean-room thin-wall multi-contact gap, overlap, and floating-part geometric QA runner.
 * Workflow inspired by sixtysevenlf/dsh-blender-plugin (BSD-3-Clause); no source copied.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { type AddFindingInput, addFinding, type FindingItem } from '../sceneqa/findings-ledger';
import {
  type ContactPairEvaluation,
  type ContactPairMeasurement,
  type ContactPairSpec,
  type ContactQaFinding,
  type ContactQaSeverity,
  evaluateContactMeasurements,
  readContactQaSpec,
} from './contact-qa-eval';
import { contactQaPythonSource } from './contact-qa-script';
import { existingFile, outputPath } from './paths';
import { BlenderProcessError, type BlenderRunResult, type RunBlenderOptions, runBlender } from './runner';

export {
  type ContactPairEvaluation,
  type ContactPairMeasurement,
  type ContactPairSpec,
  type ContactQaEvaluationResult,
  type ContactQaFinding,
  type ContactQaIssueKind,
  type ContactQaMode,
  ContactQaModes,
  type ContactQaSeverity,
  type ContactQaSpec,
  evaluateContactMeasurements,
  parseContactQaSpec,
  readContactQaSpec,
} from './contact-qa-eval';

export interface ContactQaOptions {
  specPath: string;
  outPath?: string;
  ledgerPath?: string;
  shot?: string | null;
  version?: string | null;
  env?: Record<string, string | undefined>;
  executable?: string;
  projectDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  tempRoot?: string;
  runner?: (options: RunBlenderOptions) => Promise<BlenderRunResult>;
}

export interface ContactQaUnavailable {
  ok: true;
  installed: false;
  available: false;
  reason: string;
  blend_sha256: string;
  spec_sha256: string;
  planned_pairs: ContactPairSpec[];
  report_path?: string;
}

export interface ContactQaReport {
  ok: true;
  installed: true;
  available: true;
  pass: boolean;
  status: ContactQaSeverity;
  blend_sha256: string;
  spec_sha256: string;
  unit_scale_mm: number;
  summary: { total: number; pass: number; warn: number; fail: number };
  pairs: ContactPairEvaluation[];
  findings: ContactQaFinding[];
  ledger_entries: AddFindingInput[];
  report_path?: string;
  executable: string | null;
}

const sha256File = (file: string) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export function writeContactQaToLedger(
  ledgerPath: string,
  report: Pick<ContactQaReport, 'ledger_entries'>,
  opts: { shot?: string | null; version?: string | null } = {},
): FindingItem[] {
  return report.ledger_entries.map((entry) =>
    addFinding(ledgerPath, {
      ...entry,
      ...(opts.shot !== undefined ? { shot: opts.shot } : {}),
      ...(opts.version !== undefined ? { version: opts.version } : {}),
    }),
  );
}

export async function runBlenderContactQa(
  blend: string,
  options: ContactQaOptions,
): Promise<ContactQaReport | ContactQaUnavailable> {
  const source = existingFile(blend, 'blend', '.blend');
  const { spec, sha256: specSha } = readContactQaSpec(options.specPath);
  const blendSha = sha256File(source);
  const temporary = fs.mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), 'onset-contact-qa-'));
  const scriptPath = path.join(temporary, 'contact_qa.py');
  const specSnapshot = path.join(temporary, 'spec.json');
  try {
    fs.writeFileSync(scriptPath, contactQaPythonSource(), { mode: 0o600 });
    fs.writeFileSync(specSnapshot, `${marshalIndent(spec, '  ', false)}\n`, { mode: 0o600 });
    const result = await (options.runner ?? runBlender)({
      script: scriptPath,
      blend: source,
      disableAutoexec: true,
      env: options.env,
      executable: options.executable,
      projectDir: options.projectDir,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      args: ['--spec', specSnapshot],
    });
    if (sha256File(source) !== blendSha) throw new Error(`contact-qa 意外改写了源 .blend：${source}`);
    if (result.code === 2 && result.installHint !== undefined) {
      return {
        ok: true,
        installed: false,
        available: false,
        reason: result.error ?? result.installHint,
        blend_sha256: blendSha,
        spec_sha256: specSha,
        planned_pairs: spec.contactPairs,
      };
    }
    if (!result.ok || !result.data) {
      throw new BlenderProcessError(
        result.code === 0 ? 1 : result.code,
        result.error ?? 'contact-qa 没有返回 JSON',
        result,
      );
    }
    const pairs = Array.isArray(result.data.pairs) ? (result.data.pairs as ContactPairMeasurement[]) : [];
    const evalRes = evaluateContactMeasurements(spec, pairs, { shot: options.shot, version: options.version });
    const reportPath = options.outPath ? outputPath(options.outPath, 'out', '.json') : undefined;
    const report: ContactQaReport = {
      ok: true,
      installed: true,
      available: true,
      blend_sha256: blendSha,
      spec_sha256: specSha,
      unit_scale_mm: typeof result.data.unit_scale_mm === 'number' ? result.data.unit_scale_mm : 1000,
      ...evalRes,
      ...(reportPath ? { report_path: reportPath } : {}),
      executable: result.executable,
    };
    if (reportPath) atomicWrite(reportPath, `${marshalIndent(report, '  ', false)}\n`, 0o644);
    if (options.ledgerPath) {
      writeContactQaToLedger(options.ledgerPath, report, { shot: options.shot, version: options.version });
    }
    return report;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
