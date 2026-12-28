/**
 * Canonicalization and byte-normalization helpers for cross-platform Argus shot fingerprinting.
 */
import path from 'node:path';
import { goRound } from '../gofmt';
import { compareBytes } from '../gojson';

export const DefaultQuantizeStep = 1e-5;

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

export const StateSampleBasenames = new Set([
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

/** Quantize finite floats deterministically to `step` (default 1e-5) and collapse -0 to +0. */
export function quantizeFloat(value: number, step = DefaultQuantizeStep): number {
  if (!Number.isFinite(value)) return value;
  const scaled = goRound(value / step);
  const inv = Math.round(1 / step);
  const result = Math.abs(inv * step - 1) < 1e-12 ? scaled / inv : scaled * step;
  return Object.is(result, -0) || result === 0 ? 0 : result;
}

function canonicalizeValue(value: unknown, step: number, preserveFrameKey = false): unknown {
  if (typeof value === 'number') return quantizeFloat(value, step);
  if (typeof value === 'string') return value.replace(/\r\n?/g, '\n');
  if (Array.isArray(value)) return value.map((item) => canonicalizeValue(item, step, false));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = Object.create(null);
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record).sort(compareBytes)) {
      const entry = record[key];
      if (entry === undefined) continue;
      if (
        preserveFrameKey &&
        key === 'frame' &&
        typeof entry === 'number' &&
        Number.isSafeInteger(entry) &&
        entry >= 0
      ) {
        out[key] = Object.is(entry, -0) ? 0 : entry;
      } else {
        out[key] = canonicalizeValue(entry, step, false);
      }
    }
    return out;
  }
  return value;
}

/** Canonicalize a parsed state-sample JSON document while preserving integer `frame` keys unquantized. */
export function canonicalizeSampleDoc(value: unknown, step: number): unknown {
  if (Array.isArray(value)) return value.map((row) => canonicalizeValue(row, step, true));
  if (value === null || typeof value !== 'object') return canonicalizeValue(value, step, false);
  const out: Record<string, unknown> = Object.create(null);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record).sort(compareBytes)) {
    const entry = record[key];
    if (entry === undefined) continue;
    if (key === 'frames' || key === 'samples' || key === 'frameStates') {
      if (Array.isArray(entry)) {
        out[key] = entry.map((row) => canonicalizeValue(row, step, true));
      } else if (entry !== null && typeof entry === 'object') {
        const bucketOut: Record<string, unknown> = Object.create(null);
        const bucketRec = entry as Record<string, unknown>;
        for (const bk of Object.keys(bucketRec).sort(compareBytes)) {
          if (bucketRec[bk] !== undefined) bucketOut[bk] = canonicalizeValue(bucketRec[bk], step, true);
        }
        out[key] = bucketOut;
      } else {
        out[key] = canonicalizeValue(entry, step, false);
      }
    } else {
      out[key] = canonicalizeValue(entry, step, false);
    }
  }
  return out;
}

/** Normalize CRLF/CR to LF only for known text extensions; preserve raw bytes for binary and unknown types. */
export function normalizeFileBytes(filePath: string, raw: Buffer): Buffer {
  const ext = path.extname(filePath).toLowerCase();
  if (BinaryExtensions.has(ext) || !TextExtensions.has(ext)) return raw;
  return Buffer.from(raw.toString('utf8').replace(/\r\n?/g, '\n'), 'utf8');
}

export function extractFrameMap(parsed: unknown): Map<number, unknown> {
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
