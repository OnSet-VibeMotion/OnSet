/**
 * Writes the dual lightmap manifest contract, Three.js mix snippet, and headless bake script.
 * Clean-room bridge inspired by MIT/Apache-2.0 Leonxlnx/this-house-doesnt-exist and google/three-live.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import {
  DualLightmapManifestFile,
  DualLightmapScriptFile,
  DualLightmapSnippetFile,
  dualLightmapPythonSource,
  dualLightmapThreeSnippet,
} from './dual-lightmap-script';
import { absolutePath, existingFile } from './paths';
import { BlenderProcessError, type BlenderRunResult, type RunBlenderOptions, runBlender } from './runner';

export {
  DualLightmapManifestFile,
  DualLightmapScriptFile,
  DualLightmapSnippetFile,
  dualLightmapPythonSource,
  dualLightmapThreeSnippet,
} from './dual-lightmap-script';

export interface DualLightmapMesh {
  mesh: string;
  daylight: string;
  electric: string;
  uv?: string;
}

export interface DualLightmapManifest {
  schema_version: 1;
  kind: 'onset-dual-lightmap';
  ok: true;
  available: boolean;
  dry_run: boolean;
  readOnly: true;
  disableAutoexec: true;
  colorspace: 'Non-Color';
  channels: { lightMap: 'daylight'; lightMapElectric: 'electric' };
  mix: { lightMapIntensity: number; lightMapElectricIntensity: number };
  snippet: string;
  script: string;
  resolution: number;
  margin: number;
  meshes: DualLightmapMesh[];
  daylightLights?: string[];
  electricLights?: string[];
  reason?: string;
}

export interface DualLightmapOptions {
  blend: string;
  out: string;
  resolution?: number;
  margin?: number;
  dryRun?: boolean;
  env?: Record<string, string | undefined>;
  executable?: string;
  projectDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  runner?: (options: RunBlenderOptions) => Promise<BlenderRunResult>;
}

export function assertLightmapResolution(value: number | undefined): number {
  const resolution = value ?? 1024;
  if (!Number.isInteger(resolution) || resolution < 16 || resolution > 8192) {
    throw new Error('--resolution 必须是 16..8192 的整数');
  }
  return resolution;
}

export function assertLightmapMargin(value: number | undefined): number {
  const margin = value ?? 4;
  if (!Number.isInteger(margin) || margin < 0 || margin > 64) throw new Error('--margin 必须是 0..64 的整数');
  return margin;
}

export function buildDualLightmapManifest(input: {
  available: boolean;
  dryRun: boolean;
  resolution: number;
  margin: number;
  meshes?: DualLightmapMesh[];
  daylightLights?: string[];
  electricLights?: string[];
  reason?: string;
}): DualLightmapManifest {
  return {
    schema_version: 1,
    kind: 'onset-dual-lightmap',
    ok: true,
    available: input.available,
    dry_run: input.dryRun,
    readOnly: true,
    disableAutoexec: true,
    colorspace: 'Non-Color',
    channels: { lightMap: 'daylight', lightMapElectric: 'electric' },
    mix: { lightMapIntensity: 1, lightMapElectricIntensity: 1 },
    snippet: DualLightmapSnippetFile,
    script: DualLightmapScriptFile,
    resolution: input.resolution,
    margin: input.margin,
    meshes: input.meshes ?? [],
    ...(input.daylightLights ? { daylightLights: input.daylightLights } : {}),
    ...(input.electricLights ? { electricLights: input.electricLights } : {}),
    ...(input.reason ? { reason: input.reason } : {}),
  };
}

function writeContract(outDir: string, manifest: DualLightmapManifest): string {
  fs.mkdirSync(outDir, { recursive: true });
  atomicWrite(path.join(outDir, DualLightmapScriptFile), dualLightmapPythonSource(), 0o644);
  atomicWrite(path.join(outDir, DualLightmapSnippetFile), dualLightmapThreeSnippet(), 0o644);
  const manifestPath = path.join(outDir, DualLightmapManifestFile);
  atomicWrite(manifestPath, `${marshalIndent(manifest)}\n`, 0o644);
  return manifestPath;
}

function meshEntry(value: unknown): DualLightmapMesh {
  const row = value as Record<string, unknown>;
  if (!row || typeof row.mesh !== 'string' || typeof row.daylight !== 'string' || typeof row.electric !== 'string') {
    throw new Error('光照贴图烘焙结果缺少 mesh、daylight 或 electric');
  }
  const uv = typeof row.uv === 'string' && row.uv.length > 0 ? row.uv : undefined;
  return { mesh: row.mesh, daylight: row.daylight, electric: row.electric, ...(uv ? { uv } : {}) };
}

function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export async function bakeDualLightmaps(
  options: DualLightmapOptions,
): Promise<DualLightmapManifest & { manifestPath: string }> {
  const blend = existingFile(options.blend, 'blend', '.blend');
  const resolution = assertLightmapResolution(options.resolution);
  const margin = assertLightmapMargin(options.margin);
  const outDir = absolutePath(options.out, '--out');
  if (options.dryRun) {
    const manifest = buildDualLightmapManifest({ available: true, dryRun: true, resolution, margin });
    return { ...manifest, manifestPath: writeContract(outDir, manifest) };
  }
  const before = sha256File(blend);
  const scriptPath = path.join(outDir, DualLightmapScriptFile);
  fs.mkdirSync(outDir, { recursive: true });
  atomicWrite(scriptPath, dualLightmapPythonSource(), 0o644);
  atomicWrite(path.join(outDir, DualLightmapSnippetFile), dualLightmapThreeSnippet(), 0o644);
  const result = await (options.runner ?? runBlender)({
    script: scriptPath,
    blend,
    disableAutoexec: true,
    env: options.env,
    executable: options.executable,
    projectDir: options.projectDir,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    args: ['--out', outDir, '--resolution', String(resolution), '--margin', String(margin)],
  });
  if (sha256File(blend) !== before) throw new Error(`光照贴图烘焙意外改写了源 .blend：${blend}`);
  if (result.code === 2 && result.installHint !== undefined) {
    const manifest = buildDualLightmapManifest({
      available: false,
      dryRun: false,
      resolution,
      margin,
      reason: result.error ?? result.installHint,
    });
    return { ...manifest, manifestPath: writeContract(outDir, manifest) };
  }
  if (!result.ok || !result.data) {
    throw new BlenderProcessError(
      result.code === 0 ? 1 : result.code,
      result.error ?? '光照贴图烘焙没有返回 JSON',
      result,
    );
  }
  const baked = Array.isArray(result.data.baked) ? result.data.baked.map(meshEntry) : [];
  const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : undefined);
  const manifest = buildDualLightmapManifest({
    available: true,
    dryRun: false,
    resolution,
    margin,
    meshes: baked,
    daylightLights: strings(result.data.daylightLights),
    electricLights: strings(result.data.electricLights),
  });
  return { ...manifest, manifestPath: writeContract(outDir, manifest) };
}
