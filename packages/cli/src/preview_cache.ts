import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Report } from '@onset/engine/determinism';
import { atomicWrite } from '@onset/engine/fsutil';
import { goRound } from '@onset/engine/gofmt';
import * as hyperframes from '@onset/engine/hyperframes';
import type { Region } from '@onset/engine/mediaprobe';
import { rejectSymlinkPath } from '@onset/engine/project';
import * as resources from '@onset/engine/renderassets';
import { contained, type Scene, sceneCanvas } from '@onset/engine/scene';
import { ParamError } from './ops/op';

export const maxPreviewFrames = 12;
export const maxPreviewZoomFrames = 4;
const previewStatsWindowMs = 2 * 60 * 60 * 1000;

const ignored =
  /^(?:\.onset(?:$|-render(?:\.json$|-leases$))|\.git$|\.env(?:\.|$)|attempts$|visual-qc$|renders$|snapshots$|render-.*\.(?:log|jsonl|attempt\.json)$)/;
const hyperframesArtifacts = new Set([
  '.hyperframes/artifacts',
  '.hyperframes/render-outputs-lock',
  '.hyperframes/video-state-lock',
  '.hyperframes/video-state.json',
  '.hyperframes/history-id',
]);
const remoteRef = /(?:https?:\/\/|["'`]\/\/)(?!www\.w3\.org\/(?:1999\/(?:xhtml|xlink)|2000\/svg)\b)/i;
const localAssetRef =
  /\b(?:src|href|poster|data-composition-src)\s*=\s*(?:"([^"]+)"|'([^']+)')|url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s'"]+))\s*\)/gi;

function referencedLocalPaths(relative: string, body: string): string[] {
  const baseDir = path.posix.dirname(relative);
  const refs: string[] = [];
  for (const m of body.matchAll(localAssetRef)) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
    if (
      !raw ||
      raw.startsWith('#') ||
      raw.startsWith('data:') ||
      raw.startsWith('blob:') ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) ||
      raw.startsWith('//')
    )
      continue;
    const clean = raw.split(/[?#]/)[0]!.trim();
    if (!clean) continue;
    const resolved = clean.startsWith('/')
      ? path.posix.normalize(clean.slice(1))
      : path.posix.normalize(baseDir === '.' ? clean : path.posix.join(baseDir, clean));
    if (resolved && resolved !== '.' && !resolved.startsWith('../') && resolved !== '..') refs.push(resolved);
  }
  return refs;
}

function digest(body: string | Buffer): string {
  return createHash('sha256').update(body).digest('hex');
}

function identity(file: string) {
  const real = fs.realpathSync(file);
  const stat = fs.statSync(real, { bigint: true });
  return [real, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
}

/** The bundled GSAP uses URLs in license and diagnostic text. Verify the local copy byte for byte. */
function matchesBundledGSAP(cli: string, relative: string, body: Buffer): boolean {
  if (!relative.startsWith('vendor/') || path.posix.basename(relative) !== 'gsap.min.js') return false;
  const npm = path.join(cli, 'node_modules', 'hyperframes', 'dist', 'vendor', 'npm');
  try {
    return fs
      .readdirSync(npm)
      .filter((name) => /^gsap@\d+\.\d+\.\d+$/.test(name))
      .some((name) => {
        const bundle = path.join(npm, name, 'dist', 'gsap.min.js');
        return fs.existsSync(bundle) && body.equals(fs.readFileSync(bundle));
      });
  } catch {
    return false;
  }
}

/** The render record intentionally excludes generated source. Preview reuse checks the actual workspace. */
export function previewKey(s: Scene, source: Report, cli: string, env: Record<string, string>): string {
  if (!source.entries.length || source.allowed?.length) return '';
  try {
    const root = fs.realpathSync(s.directory);
    const browser = hyperframes.browserFor(env);
    // If HyperFrames chooses a browser on its own, its identity isn't fixed before launch.
    if (!browser) return '';
    const mounted = resources.inputs(root, []);
    const active = new Set(source.files);
    const files: [string, string][] = [];
    function walk(dir: string, prefix: string) {
      for (const name of fs.readdirSync(dir).sort()) {
        const relative = prefix + name;
        if (relative === s.output || ignored.test(name) || hyperframesArtifacts.has(relative)) {
          if (active.has(relative) || source.files.some((file) => file.startsWith(relative + '/'))) {
            throw new Error('Preview depends on a generated artifact');
          }
          continue;
        }
        const file = path.join(dir, name);
        const stat = fs.lstatSync(file);
        if (stat.isDirectory()) {
          walk(file, relative + '/');
          continue;
        }
        if (stat.isSymbolicLink()) {
          const hash = mounted['asset:' + relative];
          if (!hash) throw new Error('Unmanaged preview link');
          if (!active.has(relative)) {
            files.push([relative, hash]);
            continue;
          }
          // Only read a shared link after renderassets has verified its destination and bytes.
          resources.verify(root);
        } else if (!stat.isFile()) {
          throw new Error('Unsupported preview input');
        }
        const body = fs.readFileSync(file);
        if (active.has(relative)) {
          const text = body.toString('utf8');
          if (remoteRef.test(text) && !matchesBundledGSAP(cli, relative, body)) {
            throw new Error('Unpinned preview input');
          }
          for (const ref of referencedLocalPaths(relative, text)) {
            const top = ref.split('/')[0]!;
            if (ref === s.output || ignored.test(top) || hyperframesArtifacts.has(ref)) {
              throw new Error('Preview depends on a generated artifact');
            }
          }
        }
        files.push([relative, digest(body)]);
      }
    }
    walk(root, '');
    // The installed CLI has a pinned version. The entry and lock also distinguish replaced local installs.
    const entry = hyperframes.cliEntry(cli) || hyperframes.cliBinary(cli);
    const lock = path.join(cli, 'package-lock.json');
    const options = Object.entries(env)
      .filter(([name]) => /^(?:HYPERFRAMES_|PRODUCER_|ONSET_BROWSER|ELECTRON_RUN_AS_NODE$|LANG$|LC_|TZ$)/.test(name))
      .sort(([a], [b]) => a.localeCompare(b));
    return digest(
      JSON.stringify([
        2,
        root,
        files,
        mounted,
        s.output,
        sceneCanvas(s),
        hyperframes.PinnedVersion,
        identity(entry),
        fs.existsSync(lock) ? identity(lock) : null,
        identity(browser),
        identity(process.execPath),
        process.versions,
        options,
      ]),
    );
  } catch {
    // Preview remains available for old projects and dependencies we cannot safely fingerprint.
    return '';
  }
}

export interface CachedArtifact {
  file: string;
  sha256: string;
}

export interface PreviewCache {
  check?: CachedArtifact & { warnings: string[]; passed?: string[] };
  qa?: CachedArtifact & { errors: string[]; warnings: string[]; frames?: number[] };
  frames: Record<string, CachedArtifact>;
  sheets: Record<string, CachedArtifact>;
  details?: Record<string, CachedArtifact>;
}

export function loadPreviewCache(file: string, key: string): PreviewCache {
  if (key) {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        value?.key === key &&
        value.frames &&
        typeof value.frames === 'object' &&
        value.sheets &&
        typeof value.sheets === 'object'
      ) {
        return { ...value, details: value.details && typeof value.details === 'object' ? value.details : {} };
      }
    } catch {
      /* A missing or damaged index is a cache miss. */
    }
  }
  return { frames: {}, sheets: {}, details: {} };
}

export function savePreviewCache(file: string, key: string, data: PreviewCache): void {
  atomicWrite(file, JSON.stringify({ ...data, key }) + '\n');
}

export function rememberArtifact(root: string, file: string): CachedArtifact {
  return { file: path.relative(root, file), sha256: digest(fs.readFileSync(file)) };
}

export function cachedArtifact(root: string, record?: CachedArtifact): string {
  if (!record || typeof record.file !== 'string' || !/^preview-[^/\\]+[/\\]/.test(record.file)) return '';
  try {
    const file = contained(root, record.file, '预览缓存');
    const bytes = fs.readFileSync(file);
    return bytes.length && digest(bytes) === record.sha256 ? file : '';
  } catch {
    return '';
  }
}

export interface PreviewStats {
  updated_at: number;
  last_key: string;
  total_calls: number;
  zoom_calls: number;
  rounds: number;
}

export function recordPreviewStats(artifacts: string, key: string, isZoom: boolean): PreviewStats {
  const file = path.join(artifacts, 'preview-stats.json');
  const now = Date.now();
  let stats: PreviewStats = { updated_at: now, last_key: '', total_calls: 0, zoom_calls: 0, rounds: 0 };
  try {
    rejectSymlinkPath(artifacts, file);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PreviewStats>;
    if (typeof raw.updated_at === 'number' && now - raw.updated_at <= previewStatsWindowMs) {
      stats = {
        updated_at: now,
        last_key: typeof raw.last_key === 'string' ? raw.last_key : '',
        total_calls: typeof raw.total_calls === 'number' && raw.total_calls >= 0 ? raw.total_calls : 0,
        zoom_calls: typeof raw.zoom_calls === 'number' && raw.zoom_calls >= 0 ? raw.zoom_calls : 0,
        rounds: typeof raw.rounds === 'number' && raw.rounds >= 0 ? raw.rounds : 0,
      };
    }
  } catch {
    // 缺失、符号链接或损坏时重新计数。
  }
  stats.total_calls += 1;
  if (isZoom) stats.zoom_calls += 1;
  if (key === '' || stats.last_key !== key) {
    stats.rounds += 1;
    stats.last_key = key;
  }
  try {
    rejectSymlinkPath(artifacts, file);
    fs.writeFileSync(file, JSON.stringify(stats) + '\n');
  } catch {
    // 统计写入失败不影响主流程。
  }
  return stats;
}

export function previewFrames(value: string, last: number): number[] {
  const frames =
    value.trim() === ''
      ? [0, goRound(last / 4), goRound(last / 2), goRound((last * 3) / 4), last]
      : value.split(',').map((frame) => (/^[0-9]+$/.test(frame.trim()) ? Number(frame) : NaN));
  if (frames.some((frame) => !Number.isSafeInteger(frame) || frame < 0 || frame > last)) {
    throw new ParamError(`frames 要用镜头内帧号，范围 0–${last}`);
  }
  const unique = [...new Set(frames)].sort((a, b) => a - b);
  if (unique.length > maxPreviewFrames) throw new ParamError(`frames 最多 ${maxPreviewFrames} 个不同的采样点`);
  return unique;
}

export function parseZoomFrame(value: string, last: number): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (!/^[0-9]+$/.test(trimmed)) throw new ParamError(`zoom_frame 要用镜头内整数帧号，范围 0–${last}`);
  const frame = Number(trimmed);
  if (!Number.isSafeInteger(frame) || frame < 0 || frame > last) {
    throw new ParamError(`zoom_frame 要用镜头内整数帧号，范围 0–${last}`);
  }
  return frame;
}

export function parseZoomFrames(value: string, last: number): number[] | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const frames = trimmed.split(',').map((frame) => (/^[0-9]+$/.test(frame.trim()) ? Number(frame) : NaN));
  if (frames.some((frame) => !Number.isSafeInteger(frame) || frame < 0 || frame > last)) {
    throw new ParamError(`zoom_frames 要用镜头内整数帧号，范围 0–${last}`);
  }
  const unique = [...new Set(frames)].sort((a, b) => a - b);
  if (unique.length > maxPreviewZoomFrames) throw new ParamError(`zoom_frames 最多 ${maxPreviewZoomFrames} 个不同的帧`);
  return unique;
}

export function parseCrop(value: string, widthPx: number, heightPx: number): Region | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parts = trimmed.split(',').map((part) => part.trim());
  if (parts.length !== 4 || parts.some((part) => !/^[0-9]+$/.test(part))) {
    throw new ParamError('crop 写法应为 "x,y,w,h"（四个非负整数像素）');
  }
  const [x, y, w, h] = parts.map(Number) as [number, number, number, number];
  if (w <= 0 || h <= 0 || x + w > widthPx || y + h > heightPx) {
    throw new ParamError(`crop 超出画布范围 ${widthPx}×${heightPx}：${trimmed}`);
  }
  return { x, y, w, h };
}
