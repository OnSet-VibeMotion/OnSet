/**
 * Cross-platform deterministic shot state fingerprinting and out-of-window regression verifier.
 * Normalizes line endings (CRLF -> LF), sorts POSIX paths & JSON keys, and quantizes numeric frame samples to 1e-5.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, ProjectSkippedDirs } from '../fsutil';
import { goRound } from '../gofmt';
import { compareBytes, marshal, marshalIndent } from '../gojson';
import { resolveExisting, safeRelative } from '../validate';
import type {
  CompareFingerprintOptions,
  ComputeFingerprintOptions,
  FileDiff,
  FingerprintComparison,
  FingerprintFileEntry,
  FrameDrift,
  FrameWindow,
  ShotFingerprint,
} from './types';

export const DefaultFingerprintRelativePath = '.onset/argus-fingerprints.json';
export const DefaultQuantizeStep = 1e-5;
const MaxFingerprintBytes = 64 * 1024 * 1024;

const DefaultIgnoredDirs = new Set<string>([
  ...ProjectSkippedDirs,
  'dist',
  'out',
  'release',
  'renders',
  'visual-qc',
  'snapshots',
]);

const BinaryExtensions = new Set(
  '.png .jpg .jpeg .webp .gif .bmp .ico .mp4 .mov .mkv .webm .wav .mp3 .ogg .flac .m4a .aac .glb .bin .woff .woff2 .ttf .otf .pdf .zip .gz .tar .blend'.split(
    ' ',
  ),
);

const TextExtensions = new Set(
  '.html .htm .js .mjs .cjs .ts .tsx .jsx .css .json .jsonc .md .txt .svg .glsl .vert .frag .py .yaml .yml .srt .csv .xml'.split(
    ' ',
  ),
);

const StateSampleBasenames = new Set([
  'state-samples.json',
  'camera.json',
  'trajectory.json',
  'camera-trajectory.json',
  'feet.json',
  'foot-skate.json',
  'feet-trajectory.json',
  'pose-contact.json',
  'pose-scene.json',
  'pose.json',
]);

function sha256Hex(data: string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** Quantize finite floats deterministically to `step` (default 1e-5) and collapse -0 to +0. */
export function quantizeFloat(value: number, step = DefaultQuantizeStep): number {
  if (!Number.isFinite(value)) return value;
  const scaled = goRound(value / step);
  const inv = Math.round(1 / step);
  const result = Math.abs(inv * step - 1) < 1e-12 ? scaled / inv : scaled * step;
  return Object.is(result, -0) || result === 0 ? 0 : result;
}

function canonicalizeValue(value: unknown, step: number): unknown {
  if (typeof value === 'number') return quantizeFloat(value, step);
  if (typeof value === 'string') return value.replace(/\r\n?/g, '\n');
  if (Array.isArray(value)) return value.map((item) => canonicalizeValue(item, step));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record).sort(compareBytes)) {
      const entry = record[key];
      if (entry !== undefined) out[key] = canonicalizeValue(entry, step);
    }
    return out;
  }
  return value;
}

function normalizeFileBytes(filePath: string, raw: Buffer): Buffer {
  const ext = path.extname(filePath).toLowerCase();
  const isText = BinaryExtensions.has(ext) ? false : TextExtensions.has(ext) ? true : !raw.includes(0);
  if (!isText) return raw;
  return Buffer.from(raw.toString('utf8').replace(/\r\n?/g, '\n'), 'utf8');
}

function extractFrameMap(parsed: unknown): Map<number, unknown> {
  const map = new Map<number, unknown>();
  const addRow = (row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return;
    const rec = row as Record<string, unknown>;
    const frame = rec.frame;
    if (typeof frame === 'number' && Number.isSafeInteger(frame) && frame >= 0) map.set(frame, rec);
  };
  if (Array.isArray(parsed)) {
    for (const row of parsed) addRow(row);
    return map;
  }
  if (!parsed || typeof parsed !== 'object') return map;
  const doc = parsed as Record<string, unknown>;
  for (const key of ['frames', 'samples', 'frameStates']) {
    const bucket = doc[key];
    if (Array.isArray(bucket)) {
      for (const row of bucket) addRow(row);
      if (map.size > 0) return map;
    } else if (bucket && typeof bucket === 'object') {
      for (const [k, v] of Object.entries(bucket as Record<string, unknown>)) {
        if (/^\d+$/.test(k)) map.set(Number(k), v);
      }
      if (map.size > 0) return map;
    }
  }
  return map;
}

function collectFiles(root: string, ignoreDirs: ReadonlySet<string>): Array<{ rel: string; full: string }> {
  const realRoot = fs.realpathSync(root);
  const found: Array<{ rel: string; full: string }> = [];
  const walk = (dir: string, prefix: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => compareBytes(a.name, b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || ignoreDirs.has(entry.name)) continue;
        walk(full, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      const check = path.relative(realRoot, fs.realpathSync(full));
      if (check === '..' || check.startsWith(`..${path.sep}`)) continue;
      found.push({ rel, full });
    }
  };
  walk(root, '');
  found.sort((a, b) => compareBytes(a.rel, b.rel));
  return found;
}

/** Compute a canonical, cross-platform deterministic SHA-256 fingerprint for a shot directory. */
export function computeShotFingerprint(targetDir: string, options: ComputeFingerprintOptions = {}): ShotFingerprint {
  const root = path.resolve(targetDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Fingerprint target directory does not exist: ${root}`);
  }
  const step = options.quantizeStep ?? DefaultQuantizeStep;
  if (!Number.isFinite(step) || step <= 0) throw new Error('quantizeStep must be positive and finite');
  const ignoreDirs = new Set<string>([...DefaultIgnoredDirs, ...(options.ignoreDirs ?? [])]);
  const explicitSamples = options.sampleFiles
    ? new Set(options.sampleFiles.map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '')))
    : null;

  const files: FingerprintFileEntry[] = [];
  const perFrame = new Map<number, Record<string, unknown>>();
  for (const { rel, full } of collectFiles(root, ignoreDirs)) {
    const raw = fs.readFileSync(full);
    const base = path.posix.basename(rel).toLowerCase();
    const isSample = explicitSamples ? explicitSamples.has(rel) : StateSampleBasenames.has(base);
    let fileHash: string;
    if (isSample) {
      try {
        const canonicalDoc = canonicalizeValue(JSON.parse(raw.toString('utf8')) as unknown, step);
        fileHash = sha256Hex(marshal(canonicalDoc, { escapeHTML: false }));
        for (const [frame, state] of extractFrameMap(canonicalDoc).entries()) {
          const existing = perFrame.get(frame) ?? {};
          existing[rel] = state;
          perFrame.set(frame, existing);
        }
      } catch {
        fileHash = sha256Hex(normalizeFileBytes(full, raw));
      }
    } else {
      fileHash = sha256Hex(normalizeFileBytes(full, raw));
    }
    files.push({ path: rel, sha256: fileHash });
  }

  const frameHashes: Record<number, string> = {};
  const sortedFrames = [...perFrame.keys()].sort((a, b) => a - b);
  for (const frame of sortedFrames) {
    const bucket = perFrame.get(frame)!;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(bucket).sort(compareBytes)) ordered[key] = bucket[key];
    frameHashes[frame] = sha256Hex(marshal(ordered, { escapeHTML: false }));
  }

  const sourceHash = sha256Hex(marshal(files, { escapeHTML: false }));
  const overallHash = sha256Hex(
    marshal(
      { schemaVersion: 1, sourceHash, frameHashes: sortedFrames.map((frame) => [frame, frameHashes[frame]]) },
      { escapeHTML: false },
    ),
  );
  return { schemaVersion: 1, overallHash, sourceHash, frameCount: sortedFrames.length, frameHashes, files };
}

function validateWindow(window: FrameWindow): void {
  if (
    !Number.isSafeInteger(window.startFrame) ||
    !Number.isSafeInteger(window.endFrame) ||
    window.startFrame < 0 ||
    window.endFrame < window.startFrame
  ) {
    throw new Error('allowedWindow requires 0 <= startFrame <= endFrame integers');
  }
}

/**
 * Compare two shot fingerprints frame-by-frame and file-by-file.
 * When `allowedWindow` is set, `pass` proves every frame outside `[startFrame, endFrame]` is 100% hash-identical.
 */
export function compareShotFingerprints(
  before: ShotFingerprint,
  after: ShotFingerprint,
  options: CompareFingerprintOptions = {},
): FingerprintComparison {
  const allowedWindow = options.allowedWindow ?? null;
  if (allowedWindow) validateWindow(allowedWindow);

  const beforeFiles = new Map(before.files.map((f) => [f.path, f.sha256]));
  const afterFiles = new Map(after.files.map((f) => [f.path, f.sha256]));
  const fileDiffs: FileDiff[] = [];
  for (const rel of [...new Set([...beforeFiles.keys(), ...afterFiles.keys()])].sort(compareBytes)) {
    const prev = beforeFiles.get(rel) ?? null;
    const next = afterFiles.get(rel) ?? null;
    if (prev !== next) {
      fileDiffs.push({
        path: rel,
        status: prev === null ? 'added' : next === null ? 'removed' : 'modified',
        beforeSha256: prev,
        afterSha256: next,
      });
    }
  }

  const allFrames = [
    ...new Set([...Object.keys(before.frameHashes).map(Number), ...Object.keys(after.frameHashes).map(Number)]),
  ].sort((a, b) => a - b);
  const inWindowChangedFrames: number[] = [];
  const outOfWindowDrifts: FrameDrift[] = [];
  for (const frame of allFrames) {
    const prev = before.frameHashes[frame] ?? null;
    const next = after.frameHashes[frame] ?? null;
    if (prev === next) continue;
    if (allowedWindow !== null && frame >= allowedWindow.startFrame && frame <= allowedWindow.endFrame) {
      inWindowChangedFrames.push(frame);
    } else {
      outOfWindowDrifts.push({ frame, beforeHash: prev, afterHash: next });
    }
  }

  const pass =
    allowedWindow !== null ? outOfWindowDrifts.length === 0 : outOfWindowDrifts.length === 0 && fileDiffs.length === 0;
  return {
    ok: true,
    pass,
    overallChanged: before.overallHash !== after.overallHash,
    sourceChanged: before.sourceHash !== after.sourceHash,
    allowedWindow,
    inWindowChangedFrames,
    outOfWindowDrifts,
    fileDiffs,
    comparedFrameCount: allFrames.length,
  };
}

export function defaultFingerprintPath(targetDir: string): string {
  return path.join(path.resolve(targetDir), DefaultFingerprintRelativePath);
}

/** Atomically save a baseline fingerprint strictly within `targetDir` (default `.onset/argus-fingerprints.json`). */
export function saveShotFingerprint(
  targetDir: string,
  fingerprint: ShotFingerprint,
  relativePath = DefaultFingerprintRelativePath,
): string {
  const root = path.resolve(targetDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Target directory does not exist: ${root}`);
  }
  if (!relativePath || relativePath.includes('\0')) throw new Error('Invalid fingerprint output path');
  safeRelative(root, relativePath);
  const destination = path.resolve(root, relativePath);
  atomicWrite(destination, `${marshalIndent(fingerprint, '  ', false)}\n`, 0o644);
  return destination;
}

function validateFingerprintPayload(raw: unknown): ShotFingerprint {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Fingerprint JSON must be an object');
  const doc = raw as Record<string, unknown>;
  if (doc.schemaVersion !== 1) throw new Error(`Unsupported fingerprint schemaVersion: ${String(doc.schemaVersion)}`);
  if (typeof doc.overallHash !== 'string' || typeof doc.sourceHash !== 'string') {
    throw new Error('Fingerprint missing overallHash or sourceHash');
  }
  if (typeof doc.frameCount !== 'number' || !Number.isSafeInteger(doc.frameCount) || doc.frameCount < 0) {
    throw new Error('Fingerprint has invalid frameCount');
  }
  if (!doc.frameHashes || typeof doc.frameHashes !== 'object' || Array.isArray(doc.frameHashes)) {
    throw new Error('Fingerprint has invalid frameHashes');
  }
  if (!Array.isArray(doc.files)) throw new Error('Fingerprint has invalid files array');
  return doc as unknown as ShotFingerprint;
}

/** Load and validate a saved fingerprint JSON file, optionally enforcing strict containment within a root directory. */
export function loadShotFingerprint(filePath: string, options: { containWithin?: string } = {}): ShotFingerprint {
  if (!filePath || filePath.includes('\0')) throw new Error('Invalid fingerprint file path');
  let resolved: string;
  if (options.containWithin) {
    const root = path.resolve(options.containWithin);
    const realRoot = fs.realpathSync(root);
    resolved = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(root, filePath);
    const rel = path.relative(realRoot, resolveExisting(resolved));
    if (rel === '..' || rel.startsWith(`..${path.sep}`)) {
      throw new Error(`Fingerprint path escapes target directory: ${filePath}`);
    }
  } else {
    resolved = path.resolve(filePath);
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`Fingerprint file not found: ${resolved}`);
  }
  if (fs.statSync(resolved).size > MaxFingerprintBytes) {
    throw new Error('Fingerprint file exceeds 64 MiB limit');
  }
  return validateFingerprintPayload(JSON.parse(fs.readFileSync(resolved, 'utf8')) as unknown);
}

/** Load the baseline fingerprint strictly contained inside `targetDir`. */
export function loadBaselineFingerprint(
  targetDir: string,
  relativePath = DefaultFingerprintRelativePath,
): ShotFingerprint {
  const root = path.resolve(targetDir);
  safeRelative(root, relativePath);
  return loadShotFingerprint(path.resolve(root, relativePath), { containWithin: root });
}
