/**
 * Declarative scientific cutaway routing and on-demand Blender craft retrieval.
 * Clean-room mechanism study: cyfcyfff/3d-cutaway-explainer (MIT),
 * Sandflow-ai/sand3d (Apache-2.0), and viettranx/3dviz-pro-max (MIT).
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../assets';

export type CutawayBackend = 'threejs' | 'blender_glb' | 'blender_render' | 'procedural_cad' | 'external_asset';
export type Axis = 'x' | 'y' | 'z';
export interface CutawayPlaneObject {
  axis?: Axis;
  normal?: readonly [number, number, number];
  offset?: number;
  constant?: number;
  keep?: 'positive' | 'negative';
}
export interface MechanismPart {
  id: string;
  label: string;
  role: string;
  geometryType: string;
  cutawayPlane?: CutawayPlaneObject | readonly [number, number, number, number];
  anchorWorld?: readonly [number, number, number];
}
export interface MechanismSpec {
  title: string;
  aspectRatio: string | number;
  parts: MechanismPart[];
  animationAxes?: Axis[];
  requiresCycles?: boolean;
  requiresCadPrecision?: boolean;
  hasExternalGlb?: boolean;
}
export interface CutawayRoute {
  backend: CutawayBackend;
  reason: string;
  fallbackReason: string | null;
  blenderAvailable: boolean;
}
export interface BlenderSpecialist {
  id: string;
  title: string;
  tags: string[];
  file: string;
  summary: string;
  whenToUse: string;
}

const BlenderGeometryTypes = new Set(['blend', 'blender', 'character', 'organic', 'sculpt', 'skinned_mesh']);
function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} must be a non-empty string`);
  return value;
}
function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be finite`);
  return value;
}
function vec(value: unknown, size: number, label: string): void {
  if (!Array.isArray(value) || value.length !== size) throw new Error(`${label} must have ${size} components`);
  for (let index = 0; index < size; index++) finite(value[index], `${label}[${index}]`);
}
function optionalBoolean(doc: Record<string, unknown>, key: string): void {
  if (doc[key] !== undefined && typeof doc[key] !== 'boolean') throw new Error(`${key} must be boolean`);
}
function validatePlane(value: unknown, label: string): void {
  if (Array.isArray(value)) {
    vec(value, 4, label);
    if (Math.hypot(...value.slice(0, 3).map(Number)) < 1e-12) throw new Error(`${label} normal must be non-zero`);
    return;
  }
  const plane = record(value, label);
  if (plane.axis === undefined && plane.normal === undefined) throw new Error(`${label} requires axis or normal`);
  if (plane.axis !== undefined && (typeof plane.axis !== 'string' || !['x', 'y', 'z'].includes(plane.axis)))
    throw new Error(`${label}.axis must be x, y, or z`);
  if (plane.normal !== undefined) {
    vec(plane.normal, 3, `${label}.normal`);
    if (Math.hypot(...(plane.normal as number[])) < 1e-12) throw new Error(`${label}.normal must be non-zero`);
  }
  if (plane.offset !== undefined) finite(plane.offset, `${label}.offset`);
  if (plane.constant !== undefined) finite(plane.constant, `${label}.constant`);
  if (plane.keep !== undefined && (typeof plane.keep !== 'string' || !['positive', 'negative'].includes(plane.keep)))
    throw new Error(`${label}.keep must be positive or negative`);
}
function validAspect(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0;
  if (typeof value !== 'string') return false;
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value);
  return match !== null && Number(match[1]) > 0 && Number(match[2]) > 0;
}

/** Validate the portable mechanism_spec.json contract without changing its data. */
export function validateMechanismSpec(input: unknown): MechanismSpec {
  const doc = record(input, 'mechanism spec');
  text(doc.title, 'title');
  if (!validAspect(doc.aspectRatio)) throw new Error('aspectRatio must be a positive number or width:height string');
  if (!Array.isArray(doc.parts) || doc.parts.length === 0) throw new Error('parts must be a non-empty array');
  const ids = new Set<string>();
  for (const [index, raw] of doc.parts.entries()) {
    const part = record(raw, `parts[${index}]`);
    const id = text(part.id, `parts[${index}].id`);
    if (ids.has(id)) throw new Error(`duplicate part id: ${id}`);
    ids.add(id);
    text(part.label, `parts[${index}].label`);
    text(part.role, `parts[${index}].role`);
    text(part.geometryType, `parts[${index}].geometryType`);
    if (part.cutawayPlane !== undefined) validatePlane(part.cutawayPlane, `parts[${index}].cutawayPlane`);
    if (part.anchorWorld !== undefined) vec(part.anchorWorld, 3, `parts[${index}].anchorWorld`);
  }
  if (doc.animationAxes !== undefined) {
    if (
      !Array.isArray(doc.animationAxes) ||
      doc.animationAxes.some((axis) => typeof axis !== 'string' || !['x', 'y', 'z'].includes(axis))
    )
      throw new Error('animationAxes must contain only x, y, or z');
  }
  for (const key of ['requiresCycles', 'requiresCadPrecision', 'hasExternalGlb']) optionalBoolean(doc, key);
  return doc as unknown as MechanismSpec;
}

function route(
  backend: CutawayBackend,
  reason: string,
  blenderAvailable: boolean,
  fallbackReason: string | null = null,
): CutawayRoute {
  return { backend, reason, fallbackReason, blenderAvailable };
}
function unavailable(preferred: 'Cycles rendering' | 'Blender GLB authoring'): CutawayRoute {
  return route(
    'threejs',
    'Use offline Three.js primitives and world-space clipping as the deterministic fallback.',
    false,
    `Blender unavailable: ${preferred} was preferred; falling back to threejs. No render request was attempted.`,
  );
}

/** Route by hard requirements first; simple primitives stay in Three.js even when Blender exists. */
export function routeCutaway(input: unknown, capabilities: { blenderAvailable: boolean }): CutawayRoute {
  const spec = validateMechanismSpec(input);
  if (typeof capabilities.blenderAvailable !== 'boolean') throw new Error('blenderAvailable must be boolean');
  if (spec.requiresCycles) {
    if (!capabilities.blenderAvailable) return unavailable('Cycles rendering');
    return route(
      'blender_render',
      'requiresCycles=true needs Cycles shading, volumetrics, and a rendered frame sequence.',
      true,
    );
  }
  if (spec.requiresCadPrecision)
    return route(
      'procedural_cad',
      'requiresCadPrecision=true needs exact analytic sections rather than visual mesh clipping.',
      capabilities.blenderAvailable,
    );
  if (spec.hasExternalGlb)
    return route(
      'external_asset',
      'hasExternalGlb=true reuses the supplied GLB without synthesizing replacement geometry.',
      capabilities.blenderAvailable,
    );
  const needsBlender = spec.parts.some((part) => BlenderGeometryTypes.has(part.geometryType.toLowerCase()));
  if (needsBlender) {
    if (!capabilities.blenderAvailable) return unavailable('Blender GLB authoring');
    return route(
      'blender_glb',
      'Organic, sculpted, or skinned parts benefit from Blender authoring followed by a GLB handoff.',
      true,
    );
  }
  return route(
    'threejs',
    'Primitive geometry, clipping planes, and animation axes are fully supported by the offline Three.js runtime.',
    capabilities.blenderAvailable,
  );
}
export const routeMechanism = routeCutaway;

export function specialistIndexPath(): string {
  return path.join(assetsBase(), 'assets', 'plugins', 'blender-3d-styles', 'specialist-index.json');
}
function readSpecialists(indexPath: string): BlenderSpecialist[] {
  const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8')) as unknown;
  const entries = Array.isArray(parsed) ? parsed : record(parsed, 'specialist index').specialists;
  if (!Array.isArray(entries)) throw new Error('specialist index must be an array or contain specialists[]');
  return entries.map((raw, index) => {
    const entry = record(raw, `specialists[${index}]`);
    if (!Array.isArray(entry.tags) || entry.tags.some((tag) => typeof tag !== 'string'))
      throw new Error('specialist tags must be strings');
    return {
      id: text(entry.id, 'specialist id'),
      title: text(entry.title, 'specialist title'),
      tags: [...entry.tags] as string[],
      file: text(entry.file, 'specialist file'),
      summary: text(entry.summary, 'specialist summary'),
      whenToUse: text(entry.whenToUse, 'specialist whenToUse'),
    };
  });
}

/** Read only the compact index; recipe Markdown remains on disk until the agent chooses a match. */
export function searchBlenderSpecialists(query = '', indexPath = specialistIndexPath()): BlenderSpecialist[] {
  const entries = readSpecialists(indexPath);
  const terms = query
    .toLowerCase()
    .split(/[\t\n\f\r ]+/)
    .filter(Boolean);
  const scored = entries
    .map((entry, order) => {
      const fields: Array<[string, number]> = [
        [entry.id.toLowerCase(), 4],
        [entry.title.toLowerCase(), 4],
        [entry.tags.join(' ').toLowerCase(), 3],
        [entry.summary.toLowerCase(), 1],
        [entry.whenToUse.toLowerCase(), 1],
      ];
      const score = terms.reduce(
        (sum, term) => sum + fields.reduce((part, [body, weight]) => part + (body.includes(term) ? weight : 0), 0),
        0,
      );
      return { entry, order, score };
    })
    .filter((entry) => terms.length === 0 || entry.score > 0);
  scored.sort(
    (a, b) =>
      b.score - a.score || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0) || a.order - b.order,
  );
  return scored.map((entry) => entry.entry);
}
