/**
 * Clean-room types for the markerless clip2rig bridge.
 * Inspired by LuuHung247/clip2rig (Apache-2.0). No upstream source was copied.
 */
export const Clip2RigSchemaVersion = 1;
export const DefaultMaxDriftPx = 1;
export const DefaultContinuityThreshold = 0.55;
export const ClipObservations = ['observed', 'inferred', 'occluded'] as const;
export type ClipObservation = (typeof ClipObservations)[number];
export type ClipVec2 = [number, number];
export type ClipVec3 = [number, number, number];
export type ClipMat3 = [ClipVec3, ClipVec3, ClipVec3];

export const IdentityRotation: ClipMat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

export interface ClipImage {
  width: number;
  height: number;
}

export interface ClipCamera {
  focalPx: number;
  principal: ClipVec2;
  rotation: ClipMat3;
  translation: ClipVec3;
}

export interface ClipJointSample {
  name: string;
  pixel: ClipVec2 | null;
  world: ClipVec3 | null;
  confidence: number;
  observation: ClipObservation;
}

export interface ClipFrame {
  frame: number;
  time: number;
  joints: ClipJointSample[];
}

export interface ClipTrack {
  localId: string;
  appearance: number[];
  scale: number;
  pelvis: ClipVec2[];
  frames: ClipFrame[];
}

export interface ClipShot {
  id: string;
  camera: ClipCamera;
  tracks: ClipTrack[];
}

export interface Clip2RigInput {
  image: ClipImage;
  shots: ClipShot[];
}

export interface ReconciledPerson {
  id: string;
  localId: string;
  appearance: number[];
  scale: number;
  pelvis: ClipVec2[];
  frames: ClipFrame[];
}

export interface ReconciledShot {
  id: string;
  camera: ClipCamera;
  people: ReconciledPerson[];
}

export interface ClipAssignment {
  shotId: string;
  localId: string;
  personId: string;
  /** Null when this shot introduces the person. Otherwise the continuity score that kept the id. */
  score: number | null;
}

export interface ReconciledClip {
  image: ClipImage;
  shots: ReconciledShot[];
  assignments: ClipAssignment[];
}

export interface ClipExportJoint {
  name: string;
  pixel: ClipVec2 | null;
  world: ClipVec3 | null;
  confidence: number;
  observation: ClipObservation;
  inferred: boolean;
  occluded: boolean;
  debugDraw: 'solid' | 'dashed';
}

export interface ClipExportKeyframe {
  frame: number;
  time: number;
  joints: ClipExportJoint[];
}

export interface ClipExportPerson {
  id: string;
  localId: string;
  keyframes: ClipExportKeyframe[];
}

export interface ClipExportShot {
  id: string;
  camera: ClipCamera;
  people: ClipExportPerson[];
}

export interface Clip2RigExport {
  schemaVersion: typeof Clip2RigSchemaVersion;
  kind: 'onset-mimic-clip2rig';
  image: ClipImage;
  shots: ClipExportShot[];
}

export interface ClipDetection {
  shotId: string;
  personId: string;
  frame: number;
  joint: string;
  pixel: ClipVec2;
  observation: ClipObservation;
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 必须是 JSON 对象`);
  return value as Record<string, unknown>;
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} 必须是有限数字`);
  return value;
}

function vec<N extends number>(value: unknown, length: N, label: string): number[] {
  if (!Array.isArray(value) || value.length !== length) throw new Error(`${label} 必须是 ${length} 个有限数字`);
  return value.map((item, index) => finite(item, `${label}[${index}]`));
}

function observationOf(value: unknown, label: string): ClipObservation {
  if (value === 'observed' || value === 'inferred' || value === 'occluded') return value;
  throw new Error(`${label} 必须是 observed、inferred 或 occluded`);
}

function parseCamera(raw: unknown, label: string): ClipCamera {
  const body = asObject(raw, label);
  const rotation = body.rotation === undefined ? IdentityRotation : (vecRows(body.rotation, label) as ClipMat3);
  const translation = (
    body.translation === undefined ? [0, 0, 0] : vec(body.translation, 3, `${label}.translation`)
  ) as ClipVec3;
  const focalPx = finite(body.focalPx, `${label}.focalPx`);
  if (focalPx <= 0) throw new Error(`${label}.focalPx 必须大于 0`);
  return { focalPx, principal: vec(body.principal, 2, `${label}.principal`) as ClipVec2, rotation, translation };
}

function vecRows(value: unknown, label: string): number[][] {
  if (!Array.isArray(value) || value.length !== 3) throw new Error(`${label}.rotation 必须是 3x3 矩阵`);
  return value.map((row, index) => vec(row, 3, `${label}.rotation[${index}]`));
}

function parseJoint(raw: unknown, label: string): ClipJointSample {
  const body = asObject(raw, label);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw new Error(`${label}.name 不能为空`);
  const confidence = finite(body.confidence, `${label}.confidence`);
  if (confidence < 0 || confidence > 1) throw new Error(`${label}.confidence 必须在 0..1`);
  return {
    name,
    pixel: body.pixel === undefined || body.pixel === null ? null : (vec(body.pixel, 2, `${label}.pixel`) as ClipVec2),
    world: body.world === undefined || body.world === null ? null : (vec(body.world, 3, `${label}.world`) as ClipVec3),
    confidence,
    observation: observationOf(body.observation, `${label}.observation`),
  };
}

function parseFrame(raw: unknown, label: string): ClipFrame {
  const body = asObject(raw, label);
  const frame = finite(body.frame, `${label}.frame`);
  if (!Number.isInteger(frame) || frame < 0) throw new Error(`${label}.frame 必须是非负整数`);
  const time = finite(body.time, `${label}.time`);
  if (time < 0) throw new Error(`${label}.time 不能为负`);
  if (!Array.isArray(body.joints) || body.joints.length === 0) throw new Error(`${label}.joints 必须是非空数组`);
  const joints = body.joints.map((joint, index) => parseJoint(joint, `${label}.joints[${index}]`));
  const names = new Set<string>();
  for (const joint of joints) {
    if (names.has(joint.name)) throw new Error(`${label} 关节重复：${joint.name}`);
    names.add(joint.name);
  }
  return { frame, time, joints };
}

function pelvisOf(track: Record<string, unknown>, frames: ClipFrame[], label: string): ClipVec2[] {
  if (track.pelvis !== undefined) {
    if (!Array.isArray(track.pelvis)) throw new Error(`${label}.pelvis 必须是数组`);
    return track.pelvis.map((point, index) => vec(point, 2, `${label}.pelvis[${index}]`) as ClipVec2);
  }
  const derived: ClipVec2[] = [];
  for (const frame of frames) {
    const pelvis = frame.joints.find((joint) => joint.name === 'pelvis' && joint.pixel);
    if (pelvis?.pixel) {
      derived.push(pelvis.pixel);
      continue;
    }
    const pixels = frame.joints.flatMap((joint) => (joint.pixel ? [joint.pixel] : []));
    if (pixels.length === 0) continue;
    const x = pixels.reduce((sum, point) => sum + point[0], 0) / pixels.length;
    const y = pixels.reduce((sum, point) => sum + point[1], 0) / pixels.length;
    derived.push([x, y]);
  }
  return derived;
}

function parseTrack(raw: unknown, label: string): ClipTrack {
  const body = asObject(raw, label);
  const localId = typeof body.localId === 'string' ? body.localId.trim() : '';
  if (!localId) throw new Error(`${label}.localId 不能为空`);
  if (!Array.isArray(body.appearance) || body.appearance.length === 0)
    throw new Error(`${label}.appearance 必须是非空数组`);
  const appearance = body.appearance.map((item, index) => finite(item, `${label}.appearance[${index}]`));
  const scale = finite(body.scale, `${label}.scale`);
  if (scale <= 0) throw new Error(`${label}.scale 必须大于 0`);
  if (!Array.isArray(body.frames) || body.frames.length === 0) throw new Error(`${label}.frames 必须是非空数组`);
  const frames = body.frames.map((frame, index) => parseFrame(frame, `${label}.frames[${index}]`));
  frames.sort((a, b) => a.frame - b.frame);
  for (let index = 1; index < frames.length; index++) {
    if (frames[index]!.frame === frames[index - 1]!.frame)
      throw new Error(`${label} 帧号重复：${frames[index]!.frame}`);
  }
  return { localId, appearance, scale, pelvis: pelvisOf(body, frames, label), frames };
}

function parseShot(raw: unknown, label: string): ClipShot {
  const body = asObject(raw, label);
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) throw new Error(`${label}.id 不能为空`);
  if (!Array.isArray(body.tracks)) throw new Error(`${label}.tracks 必须是数组`);
  const tracks = body.tracks.map((track, index) => parseTrack(track, `${label}.tracks[${index}]`));
  const ids = new Set<string>();
  for (const track of tracks) {
    if (ids.has(track.localId)) throw new Error(`${label} localId 重复：${track.localId}`);
    ids.add(track.localId);
  }
  return { id, camera: parseCamera(body.camera, `${label}.camera`), tracks };
}

/** Parse a cross-cut pose bundle. Throws a Chinese error naming the bad field. */
export function parseClip2Rig(value: unknown): Clip2RigInput {
  const body = asObject(value, 'clip2rig');
  const image = asObject(body.image, 'clip2rig.image');
  const width = finite(image.width, 'clip2rig.image.width');
  const height = finite(image.height, 'clip2rig.image.height');
  if (width <= 0 || height <= 0 || width > 8192 || height > 8192)
    throw new Error('clip2rig.image 宽高必须在 (0, 8192]');
  if (!Array.isArray(body.shots) || body.shots.length === 0) throw new Error('clip2rig.shots 必须是非空数组');
  const shots = body.shots.map((shot, index) => parseShot(shot, `clip2rig.shots[${index}]`));
  const ids = new Set<string>();
  for (const shot of shots) {
    if (ids.has(shot.id)) throw new Error(`clip2rig 镜头 id 重复：${shot.id}`);
    ids.add(shot.id);
  }
  return { image: { width, height }, shots };
}

export function exportJoint(joint: ClipJointSample): ClipExportJoint {
  const dashed = joint.observation !== 'observed';
  return {
    name: joint.name,
    pixel: joint.pixel,
    world: joint.world,
    confidence: joint.confidence,
    observation: joint.observation,
    inferred: joint.observation === 'inferred',
    occluded: joint.observation === 'occluded',
    debugDraw: dashed ? 'dashed' : 'solid',
  };
}

export function detectionKey(shotId: string, personId: string, frame: number, joint: string): string {
  return `${shotId}|${personId}|${frame}|${joint}`;
}
