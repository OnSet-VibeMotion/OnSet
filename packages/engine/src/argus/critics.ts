/**
 * Individual white-box critic adapters for the unified Argus dispatcher.
 * Reuses existing OnSet engine critics directly without duplicating critic rules.
 */
import fs from 'node:fs';
import path from 'node:path';
import { routeCutaway, validateMechanismSpec, validatePoseContact } from '../cutaway';
import * as determinism from '../determinism';
import { checkPlatformSafeZones, lintEditorialPlan } from '../editorial';
import { compareBytes } from '../gojson';
import { analyzeCameraMath, analyzeFootSkate } from '../sceneqa';
import { scanSourceEntries } from './source-scan';
import type { ArgusCheckName, ArgusIssue, ArgusSuiteOptions } from './types';

const MaxJsonBytes = 64 * 1024 * 1024;
export const JsExtensions = new Set(['.js', '.mjs', '.cjs']);
export const HtmlExtensions = new Set(['.html', '.htm']);

export interface CriticRunResult {
  pass: boolean;
  blocking: ArgusIssue[];
  warnings: ArgusIssue[];
  details?: Record<string, unknown>;
}

export function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function isDirectory(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function toPosixRel(root: string, target: string): string {
  const rel = path.relative(root, target).split(path.sep).join('/');
  return rel === '' ? '.' : rel;
}

export function sortedDirEntries(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareBytes(a.name, b.name));
  } catch {
    return [];
  }
}

function readJsonArtifact(filePath: string): unknown {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new Error(`Artifact is not a regular file: ${filePath}`);
  if (stat.size > MaxJsonBytes) throw new Error(`Artifact exceeds 64 MiB limit: ${filePath}`);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function dedupeIssues(issues: readonly ArgusIssue[]): ArgusIssue[] {
  const seen = new Set<string>();
  const out: ArgusIssue[] = [];
  for (const issue of issues) {
    const key = `${issue.check}:${issue.severity}:${issue.code}:${issue.file ?? ''}:${issue.line ?? ''}:${issue.frame ?? ''}:${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}

function findHtmEntries(dir: string, isFile: boolean, target: string, ext: string): string[] {
  if (isFile && ext === '.htm') return [path.basename(target)];
  if (isRegularFile(path.join(dir, 'index.htm'))) return ['index.htm'];
  return sortedDirEntries(dir)
    .filter((e) => e.isFile() && path.extname(e.name).toLowerCase() === '.htm')
    .map((e) => e.name);
}

function collectContractAndGlsl(dir: string, files: readonly string[]) {
  const contract = determinism.checkEngineContract(dir, { files });
  const glsl = determinism.checkSceneGlsl(dir, { files });
  const blocking: ArgusIssue[] = [
    ...contract.errors.map((e) => ({
      check: 'determinism' as const,
      severity: 'blocking' as const,
      code: e.code,
      message: determinism.formatEngineContractIssue(e),
    })),
    ...glsl.errors.map((e) => ({
      check: 'determinism' as const,
      severity: 'blocking' as const,
      code: e.rule,
      message: determinism.formatGlslIssue(e),
      ...(e.file ? { file: e.file } : {}),
      ...(e.line !== undefined ? { line: e.line } : {}),
    })),
  ];
  const warnings: ArgusIssue[] = [
    ...contract.warnings.map((w) => ({
      check: 'determinism' as const,
      severity: 'warning' as const,
      code: w.code,
      message: determinism.formatEngineContractIssue(w),
    })),
    ...glsl.warnings.map((w) => ({
      check: 'determinism' as const,
      severity: 'warning' as const,
      code: w.rule,
      message: determinism.formatGlslIssue(w),
      ...(w.file ? { file: w.file } : {}),
      ...(w.line !== undefined ? { line: w.line } : {}),
    })),
  ];
  return { blocking, warnings, shadersChecked: glsl.shaders_checked };
}

export function runDeterminismCritic(root: string, target: string): CriticRunResult {
  const isFile = isRegularFile(target);
  const dir = isFile ? path.dirname(target) : target;
  const ext = isFile ? path.extname(target).toLowerCase() : '';
  const report = determinism.scan(dir);

  if (report.entries.length === 0) {
    const htmEntries = findHtmEntries(dir, isFile, target, ext);
    if (htmEntries.length > 0) {
      const scanned = scanSourceEntries(root, dir, htmEntries);
      const extra = collectContractAndGlsl(dir, scanned.files);
      const blocking = dedupeIssues([...scanned.blocking, ...extra.blocking]);
      const warnings = dedupeIssues(extra.warnings);
      return {
        pass: blocking.length === 0,
        blocking,
        warnings,
        details: { entries: htmEntries, filesScanned: scanned.files.length, shadersChecked: extra.shadersChecked },
      };
    }
    const jsEntries =
      isFile && JsExtensions.has(ext)
        ? [path.basename(target)]
        : sortedDirEntries(dir)
            .filter((e) => e.isFile() && JsExtensions.has(path.extname(e.name).toLowerCase()))
            .map((e) => e.name);
    const scanned = scanSourceEntries(root, dir, jsEntries);
    return {
      pass: scanned.blocking.length === 0,
      blocking: scanned.blocking,
      warnings: [],
      details: { filesScanned: scanned.files.length },
    };
  }

  const baseExtra = collectContractAndGlsl(dir, report.files);
  const blocking: ArgusIssue[] = [
    ...report.findings.map((f) => ({
      check: 'determinism' as const,
      severity: 'blocking' as const,
      code: f.rule,
      message: `${f.message}: ${f.snippet}`,
      file: f.file,
      line: f.line,
    })),
    ...baseExtra.blocking,
  ];
  const warnings: ArgusIssue[] = [...baseExtra.warnings];
  let filesScanned = report.files.length;
  let shadersChecked = baseExtra.shadersChecked;

  // Ensure an explicit JS/.htm target not referenced by index.html is still scanned and merged.
  if (isFile && (JsExtensions.has(ext) || ext === '.htm')) {
    const alreadyScanned = new Set<string>(
      [...report.files, ...(report.skipped ?? [])].map((rel) => path.resolve(dir, rel)),
    );
    if (!alreadyScanned.has(path.resolve(target))) {
      const extra = scanSourceEntries(root, dir, [path.basename(target)], alreadyScanned);
      blocking.push(...extra.blocking);
      filesScanned += extra.files.length;
      if (extra.files.length > 0) {
        const extraGlsl = determinism.checkSceneGlsl(dir, { files: extra.files });
        shadersChecked += extraGlsl.shaders_checked;
        for (const e of extraGlsl.errors) {
          blocking.push({
            check: 'determinism',
            severity: 'blocking',
            code: e.rule,
            message: determinism.formatGlslIssue(e),
            ...(e.file ? { file: e.file } : {}),
            ...(e.line !== undefined ? { line: e.line } : {}),
          });
        }
        for (const w of extraGlsl.warnings) {
          warnings.push({
            check: 'determinism',
            severity: 'warning',
            code: w.rule,
            message: determinism.formatGlslIssue(w),
            ...(w.file ? { file: w.file } : {}),
            ...(w.line !== undefined ? { line: w.line } : {}),
          });
        }
      }
    }
  }

  const dedupedBlocking = dedupeIssues(blocking);
  const dedupedWarnings = dedupeIssues(warnings);
  return {
    pass: dedupedBlocking.length === 0,
    blocking: dedupedBlocking,
    warnings: dedupedWarnings,
    details: { entries: report.entries, filesScanned, shadersChecked },
  };
}

export function runJsonCritic(
  check: Exclude<ArgusCheckName, 'determinism' | 'film-scan'>,
  root: string,
  filePath: string,
  options: ArgusSuiteOptions,
): CriticRunResult {
  const rel = toPosixRel(root, filePath);
  const parsed = readJsonArtifact(filePath);
  if (check === 'plan-lint') {
    const res = lintEditorialPlan(parsed, options.planLint);
    const blocking: ArgusIssue[] = res.findings
      .filter((f) => f.severity === 'FIX')
      .map((f) => ({ check, severity: 'blocking', code: f.rule, message: f.message, file: rel }));
    const warnings: ArgusIssue[] = res.findings
      .filter((f) => f.severity === 'CONSIDER')
      .map((f) => ({ check, severity: 'warning', code: f.rule, message: f.message, file: rel }));
    if (!res.pass && blocking.length === 0) {
      blocking.push({
        check,
        severity: 'blocking',
        code: 'plan-score',
        message: `Editorial plan score ${res.score} is below minimum ${res.minScore}`,
        file: rel,
      });
    }
    return { pass: blocking.length === 0, blocking, warnings, details: { score: res.score, shotCount: res.shotCount } };
  }
  if (check === 'safe-zone') {
    const res = checkPlatformSafeZones(parsed as Parameters<typeof checkPlatformSafeZones>[0], options.safeZone);
    const blocking: ArgusIssue[] = res.violations.map((v) => ({
      check,
      severity: 'blocking',
      code: v.zone,
      message: v.message,
      file: rel,
    }));
    return {
      pass: res.pass,
      blocking,
      warnings: [],
      details: { platform: res.platform, checkedBoxes: res.checkedBoxes },
    };
  }
  if (check === 'camera-math') {
    const res = analyzeCameraMath(parsed as Parameters<typeof analyzeCameraMath>[0], options.cameraMath);
    const blocking: ArgusIssue[] = res.violations.map((v) => ({
      check,
      severity: 'blocking',
      code: v.code,
      message: v.message,
      file: rel,
      frame: v.frame,
    }));
    return { pass: res.pass, blocking, warnings: [], details: { sampleCount: res.summary.sampleCount } };
  }
  if (check === 'foot-skate') {
    const res = analyzeFootSkate(parsed as Parameters<typeof analyzeFootSkate>[0], options.footSkate);
    const blocking: ArgusIssue[] = res.violations.map((v) => ({
      check,
      severity: 'blocking',
      code: v.code,
      message: v.message,
      file: rel,
      frame: v.frame,
    }));
    return {
      pass: res.pass,
      blocking,
      warnings: [],
      details: { frameCount: res.summary.frameCount, maxSlip: res.maxSlip },
    };
  }
  if (check === 'pose-contact') {
    const res = validatePoseContact(parsed, options.poseContact);
    const blocking: ArgusIssue[] = res.violations.map((v) => ({
      check,
      severity: 'blocking',
      code: v.code,
      message: v.message,
      file: rel,
      frame: v.frame,
    }));
    return {
      pass: res.pass,
      blocking,
      warnings: [],
      details: { frames: res.summary.frames, contactsChecked: res.summary.contactsChecked },
    };
  }
  const spec = validateMechanismSpec(parsed);
  const decision = routeCutaway(spec, { blenderAvailable: options.blenderAvailable ?? false });
  const warnings: ArgusIssue[] = decision.fallbackReason
    ? [{ check, severity: 'warning', code: 'cutaway_fallback', message: decision.fallbackReason, file: rel }]
    : [];
  return {
    pass: true,
    blocking: [],
    warnings,
    details: { backend: decision.backend, blenderAvailable: decision.blenderAvailable, title: spec.title },
  };
}
