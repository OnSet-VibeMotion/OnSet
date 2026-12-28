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

function stripCommentsForStandaloneJs(source: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      if (i < source.length) {
        out += '  ';
        i += 2;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function scanStandaloneJsFiles(root: string, target: string): CriticRunResult {
  const files = isRegularFile(target)
    ? [target]
    : sortedDirEntries(target)
        .filter((e) => e.isFile() && JsExtensions.has(path.extname(e.name).toLowerCase()))
        .map((e) => path.join(target, e.name));
  const blocking: ArgusIssue[] = [];
  const rules = determinism.scriptRules;
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const rel = toPosixRel(root, file);
    const lines = raw.split('\n');
    const cleanLines = stripCommentsForStandaloneJs(raw).split('\n');
    for (let idx = 0; idx < cleanLines.length; idx++) {
      if ((lines[idx] ?? '').includes(determinism.AllowMarker)) continue;
      const lineText = cleanLines[idx] ?? '';
      for (const rule of rules) {
        rule.pattern.lastIndex = 0;
        if (rule.pattern.test(lineText)) {
          blocking.push({
            check: 'determinism',
            severity: 'blocking',
            code: rule.id,
            message: `${rule.message}: ${(lines[idx] ?? '').trim()}`,
            file: rel,
            line: idx + 1,
          });
        }
      }
    }
  }
  return { pass: blocking.length === 0, blocking, warnings: [], details: { filesScanned: files.length } };
}

export function runDeterminismCritic(root: string, target: string): CriticRunResult {
  const dir = isRegularFile(target) ? path.dirname(target) : target;
  if (isRegularFile(target) && JsExtensions.has(path.extname(target).toLowerCase())) {
    const probe = determinism.scan(dir);
    if (probe.entries.length === 0) return scanStandaloneJsFiles(root, target);
  }
  const report = determinism.scan(dir);
  if (report.entries.length === 0) return scanStandaloneJsFiles(root, dir);
  const contract = determinism.checkEngineContract(dir, { files: report.files });
  const glsl = determinism.checkSceneGlsl(dir, { files: report.files });
  const blocking: ArgusIssue[] = [
    ...report.findings.map((f) => ({
      check: 'determinism' as const,
      severity: 'blocking' as const,
      code: f.rule,
      message: `${f.message}: ${f.snippet}`,
      file: f.file,
      line: f.line,
    })),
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
  return {
    pass: blocking.length === 0,
    blocking,
    warnings,
    details: { entries: report.entries, filesScanned: report.files.length, shadersChecked: glsl.shaders_checked },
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
