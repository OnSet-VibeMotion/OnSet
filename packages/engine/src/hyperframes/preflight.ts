// Millisecond static HyperFrames contract preflight executed before spawning Chrome.
import fs from 'node:fs';
import path from 'node:path';
import {
  inspectPositions,
  LINK_TAG_RE,
  OPENING_TAG_RE,
  parseAttrs,
  parsePositiveNumber,
  readBoundedExternal,
  SCRIPT_TAG_RE,
  STYLE_TAG_RE,
  stripJsComments,
} from './preflight_helpers';
import { resolveSharedMounts } from './shared-mount';

export interface PreflightIssue {
  severity: 'error' | 'warn';
  code: string;
  message: string;
  hint: string;
}

export interface PreflightResult {
  ok: boolean;
  entryPath: string;
  sceneDir: string;
  durationSeconds: number | null;
  hasNoTimeline: boolean;
  errors: PreflightIssue[];
  warnings: PreflightIssue[];
  elapsedMs: number;
}

export interface PreflightOptions {
  sharedDirs?: readonly string[];
}

const TIMELINE_HOOK_RE =
  /\b__timelines\b|\bSceneKit\s*\.\s*attach\s*\(|\bhf-seek\b|\b__hf\b|\b__player\b|\binitFilm\b|\bgsap\s*\.\s*(?:timeline|to|from|fromTo|set)\s*\(|\bplayStage\b|\bplayPixelScene\b|\bcreateStageHost\b|\bbind[A-Z]\w*Stage\b/;
const REGISTERED_SEEK_RE =
  /\b__timelines\b|\bSceneKit\s*\.\s*attach\s*\(|\bhf-seek\b|\b__hf\b|\b__player\b|\binitFilm\b/;

/** Resolve a scene directory or HTML file path into `{ sceneDir, entryPath }`. */
export function resolvePreflightEntry(targetPath: string): { sceneDir: string; entryPath: string } {
  const abs = path.resolve(targetPath);
  try {
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) return { sceneDir: abs, entryPath: path.join(abs, 'index.html') };
    return { sceneDir: path.dirname(abs), entryPath: abs };
  } catch {
    const ext = path.extname(abs).toLowerCase();
    if (ext === '.html' || ext === '.htm') return { sceneDir: path.dirname(abs), entryPath: abs };
    return { sceneDir: abs, entryPath: path.join(abs, 'index.html') };
  }
}

function resolveAllowedRoots(sceneDir: string, sharedDirs?: readonly string[]): string[] {
  try {
    const cfg = resolveSharedMounts(sceneDir, { sharedDirs, autoDetect: true });
    return [cfg.realSceneRoot, ...cfg.mounts.map((m) => m.realPath), ...(cfg.poolDir ? [cfg.poolDir] : [])];
  } catch {
    try {
      return [fs.realpathSync(sceneDir)];
    } catch {
      return [sceneDir];
    }
  }
}

/** Run fast synchronous HyperFrames HTML/asset contract checks before spawning Chrome. */
export function preflightHyperFramesScene(targetPath: string, opts: PreflightOptions = {}): PreflightResult {
  const started = Date.now();
  const { sceneDir, entryPath } = resolvePreflightEntry(targetPath);
  const errors: PreflightIssue[] = [];
  const warnings: PreflightIssue[] = [];
  const finish = (durationSeconds: number | null = null, hasNoTimeline = false): PreflightResult => ({
    ok: errors.length === 0,
    entryPath,
    sceneDir,
    durationSeconds,
    hasNoTimeline,
    errors,
    warnings,
    elapsedMs: Date.now() - started,
  });

  let html: string;
  try {
    html = fs.readFileSync(entryPath, 'utf8');
  } catch {
    errors.push({
      severity: 'error',
      code: 'missing-entry',
      message: `Composition entry file not found: ${entryPath}`,
      hint: 'Pass a scene directory containing index.html or an explicit HTML file path.',
    });
    return finish();
  }

  const strippedHtml = html.replace(/<!--[\s\S]*?-->/g, '');
  let rootAttrs: Map<string, string> | null = null;
  let hasSubCompSrc = false;
  let hasCanvas = false;
  let hasSiblingOverlayEl = false;
  let rootFound = false;

  for (const match of strippedHtml.matchAll(OPENING_TAG_RE)) {
    const tag = match[1]!.toLowerCase();
    const attrs = parseAttrs(match[2]!);
    if (tag === 'canvas') hasCanvas = true;
    if (attrs.has('data-composition-src')) {
      hasSubCompSrc = true;
      if (attrs.has('data-duration') && parsePositiveNumber(attrs.get('data-duration')!) === null) {
        errors.push({
          severity: 'error',
          code: 'invalid-data-duration',
          message: `Sub-composition "${attrs.get('data-composition-src')}" has invalid data-duration="${attrs.get('data-duration')}"`,
          hint: 'Set data-duration to a finite positive number in seconds (e.g. data-duration="5").',
        });
      }
    }
    if (!rootFound && (attrs.has('data-composition-id') || attrs.has('data-hf-inner-root'))) {
      rootFound = true;
      rootAttrs = attrs;
    } else if (rootFound && ['div', 'section', 'h1', 'h2', 'h3', 'p', 'span', 'svg', 'img', 'video'].includes(tag)) {
      hasSiblingOverlayEl = true;
    }
  }

  if (!rootAttrs) {
    errors.push({
      severity: 'error',
      code: 'missing-composition-root',
      message: 'No composition root element with data-composition-id or data-hf-inner-root found.',
      hint: 'Add data-composition-id="main" data-start="0" data-duration="<seconds>" to your root container.',
    });
    return finish();
  }

  const hasNoTimeline = rootAttrs.has('data-no-timeline');
  let durationSeconds: number | null = null;
  if (!rootAttrs.has('data-duration') || rootAttrs.get('data-duration')!.trim() === '') {
    if (!hasSubCompSrc) {
      errors.push({
        severity: 'error',
        code: 'missing-data-duration',
        message: 'Composition root is missing a data-duration attribute.',
        hint: 'Add data-duration="<positive seconds>" (matching scene.json duration_seconds) to the root element.',
      });
    }
  } else {
    durationSeconds = parsePositiveNumber(rootAttrs.get('data-duration')!);
    if (durationSeconds === null) {
      errors.push({
        severity: 'error',
        code: 'invalid-data-duration',
        message: `Composition root has invalid data-duration="${rootAttrs.get('data-duration')}".`,
        hint: 'Set data-duration to a finite positive number in seconds (e.g. data-duration="4.5").',
      });
    }
  }

  for (const dimAttr of ['data-width', 'data-height'] as const) {
    if (rootAttrs.has(dimAttr) && parsePositiveNumber(rootAttrs.get(dimAttr)!) === null) {
      errors.push({
        severity: 'error',
        code: 'invalid-stage-dimensions',
        message: `Composition root has invalid ${dimAttr}="${rootAttrs.get(dimAttr)}".`,
        hint: `Set ${dimAttr} to a positive pixel integer (e.g. ${dimAttr}="${dimAttr === 'data-width' ? 1920 : 1080}").`,
      });
    }
  }

  const allowedRoots = resolveAllowedRoots(sceneDir, opts.sharedDirs);
  const budget = { files: 0, bytes: 0 };
  const scriptRefs: string[] = [];
  const inlineScripts: string[] = [];
  for (const match of strippedHtml.matchAll(SCRIPT_TAG_RE)) {
    const attrs = parseAttrs(match[1]!);
    if (attrs.has('src')) scriptRefs.push(attrs.get('src')!);
    const body = match[2]!.trim();
    if (body !== '') inlineScripts.push(body);
  }
  const externalScripts = readBoundedExternal(scriptRefs, allowedRoots, sceneDir, budget);
  const combinedJs = [...inlineScripts, ...externalScripts].map(stripJsComments).join('\n');
  const hasTimelineHook =
    hasSubCompSrc ||
    TIMELINE_HOOK_RE.test(combinedJs) ||
    (/\bSceneKit\b/.test(combinedJs) && /\.attach\s*\(/.test(combinedJs));
  const hasRegisteredSeek =
    REGISTERED_SEEK_RE.test(combinedJs) || (/\bSceneKit\b/.test(combinedJs) && /\.attach\s*\(/.test(combinedJs));

  if (!hasNoTimeline && !hasTimelineHook) {
    errors.push({
      severity: 'error',
      code: 'missing-timeline-wiring',
      message:
        'No animation or seek timeline hook found (GSAP, SceneKit.attach, window.__timelines, hf-seek, or __hf).',
      hint: 'Register window.__timelines[id] = tl (or SceneKit.attach / hf-seek), or add data-no-timeline for static/manual stages.',
    });
  } else if (hasNoTimeline && hasCanvas && inlineScripts.length + externalScripts.length > 0 && !hasTimelineHook) {
    warnings.push({
      severity: 'warn',
      code: 'canvas-no-seek-hook',
      message:
        'Root sets data-no-timeline with <canvas> and <script>, but no seek hook (hf-seek / __hf / initFilm) was detected.',
      hint: 'Wire window.addEventListener("hf-seek", ...) or window.__hf.seek if frames should animate deterministically.',
    });
  }
  if (/gsap\s*\.\s*timeline\s*\([^)]*paused\s*:\s*true/.test(combinedJs) && !hasRegisteredSeek) {
    warnings.push({
      severity: 'warn',
      code: 'paused-timeline-unregistered',
      message:
        'Found a paused gsap.timeline(...) without window.__timelines, SceneKit.attach, hf-seek, or __hf wiring.',
      hint: 'Assign window.__timelines["<composition-id>"] = tl after creating the paused timeline.',
    });
  }

  const styleChunks: string[] = [];
  for (const match of strippedHtml.matchAll(STYLE_TAG_RE)) styleChunks.push(match[1]!);
  const cssRefs: string[] = [];
  for (const match of strippedHtml.matchAll(LINK_TAG_RE)) {
    const attrs = parseAttrs(match[1]!);
    if ((attrs.get('rel') ?? '').toLowerCase().includes('stylesheet') && attrs.has('href'))
      cssRefs.push(attrs.get('href')!);
  }
  styleChunks.push(...readBoundedExternal(cssRefs, allowedRoots, sceneDir, budget));

  const { rootPosition, hasAbsoluteOrFixedLayer } = inspectPositions(
    styleChunks.join('\n'),
    rootAttrs.get('style') ?? '',
    rootAttrs.get('id') ?? '',
    rootAttrs.get('data-composition-id') ?? '',
  );
  const positionedRoot = rootPosition === 'relative' || rootPosition === 'absolute' || rootPosition === 'fixed';

  if (rootPosition === 'static') {
    errors.push({
      severity: 'error',
      code: 'static-stage-root',
      message: 'Composition root explicitly sets position: static, which breaks absolute overlay and canvas layering.',
      hint: 'Set position: relative on the composition root container.',
    });
  } else if (!positionedRoot && (hasAbsoluteOrFixedLayer || (hasCanvas && hasSiblingOverlayEl))) {
    errors.push({
      severity: 'error',
      code: 'unpositioned-stage-root',
      message: 'Stage contains absolute/fixed layers or canvas overlays, but the composition root is not positioned.',
      hint: 'Add position: relative (or absolute) and overflow: hidden to the composition root container.',
    });
  }

  return finish(durationSeconds, hasNoTimeline);
}

/** Format a preflight failure report with actionable one-line fix hints. */
export function formatPreflightReport(result: PreflightResult): string {
  const lines = [`[hyperframes] Static contract preflight failed for ${result.entryPath}:`];
  for (const issue of result.errors) {
    lines.push(`  - [${issue.code}] ${issue.message}`);
    lines.push(`    Fix: ${issue.hint}`);
  }
  for (const warn of result.warnings) {
    lines.push(`  - [warn:${warn.code}] ${warn.message}`);
    lines.push(`    Hint: ${warn.hint}`);
  }
  lines.push('Pass --skip-preflight to bypass static preflight checks.');
  return lines.join('\n');
}
