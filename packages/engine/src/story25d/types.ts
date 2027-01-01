/**
 * Document types for the zero-GPU 2.5D story compiler.
 * Inspired by Clara-Vale-Studio/2.5d-story-animation (Apache-2.0). No upstream source was copied.
 */
export const Story25dSchemaVersion = 1;
export const StoryGestures = ['wave', 'nod', 'point'] as const;
export const StoryPostures = ['stand', 'crouch', 'lean'] as const;
export type StoryGestureName = (typeof StoryGestures)[number];
export type StoryPostureName = (typeof StoryPostures)[number];

export interface StoryJoint {
  x: number;
  y: number;
  z: number;
}

export interface StoryJointKeyframe {
  t: number;
  joints: Record<string, StoryJoint>;
}

export interface StoryGesture {
  name: StoryGestureName;
  t: number;
  duration: number;
}

export interface StoryGaze {
  t: number;
  duration: number;
  target: { x: number; y: number } | { joint: string };
}

export interface StoryPosture {
  t: number;
  name: StoryPostureName;
}

export interface StoryCharacter {
  id: string;
  origin?: [number, number];
  joints: StoryJointKeyframe[];
  gestures: StoryGesture[];
  gaze: StoryGaze[];
  posture: StoryPosture[];
}

export interface StoryLayer {
  id: string;
  depth: number;
  parallax: number;
  color: string;
  src?: string;
}

export interface StoryAudioCue {
  track: string;
  t: number;
  duration: number;
  label: string;
  gain: number;
  src?: string;
}

export interface StoryCameraKey {
  t: number;
  x: number;
  y: number;
}

export interface Story25dDocument {
  schemaVersion: typeof Story25dSchemaVersion;
  fps: number;
  duration: number;
  width: number;
  height: number;
  camera: StoryCameraKey[];
  characters: StoryCharacter[];
  layers: StoryLayer[];
  audio: StoryAudioCue[];
}

const Palette = ['#8fb8d6', '#d7c4a3', '#6e8b74', '#c9846a', '#2c333a'] as const;
const IdPattern = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const TrackPattern = /^[a-z][a-z0-9-]{0,31}$/;

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 必须是 JSON 对象`);
  return value as Record<string, unknown>;
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} 必须是有限数字`);
  return value;
}

function colorFromId(id: string): string {
  let hash = 0;
  for (let index = 0; index < id.length; index++) hash = (hash + id.charCodeAt(index)) % Palette.length;
  return Palette[hash]!;
}

function relativeSrc(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${label} 必须是相对路径`);
  const src = value.trim();
  if (src.startsWith('/') || src.includes('\\') || src.split('/').includes('..'))
    throw new Error(`${label} 不能越出场景目录`);
  return src;
}

function gestureName(value: unknown, label: string): StoryGestureName {
  if (value === 'wave' || value === 'nod' || value === 'point') return value;
  throw new Error(`${label} 无效`);
}

function postureName(value: unknown, label: string): StoryPostureName {
  if (value === 'stand' || value === 'crouch' || value === 'lean') return value;
  throw new Error(`${label} 无效`);
}

function parseJoint(raw: unknown, label: string): StoryJoint {
  const body = asObject(raw, label);
  const z = body.z === undefined ? 0.5 : finite(body.z, `${label}.z`);
  if (z < 0 || z > 1) throw new Error(`${label}.z 必须在 0..1`);
  return { x: finite(body.x, `${label}.x`), y: finite(body.y, `${label}.y`), z };
}

function parseCharacter(raw: unknown, label: string): StoryCharacter {
  const body = asObject(raw, label);
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!IdPattern.test(id)) throw new Error(`${label}.id 必须是 1..32 位标识符`);
  const joints = Array.isArray(body.joints) ? body.joints : [];
  const parsedJoints = joints.map((key, index) => {
    const frame = asObject(key, `${label}.joints[${index}]`);
    const t = finite(frame.t, `${label}.joints[${index}].t`);
    const map = asObject(frame.joints ?? {}, `${label}.joints[${index}].joints`);
    const named: Record<string, StoryJoint> = {};
    for (const [name, value] of Object.entries(map)) {
      if (!IdPattern.test(name)) throw new Error(`${label} 关节名无效：${name}`);
      named[name] = parseJoint(value, `${label}.joints[${index}].joints.${name}`);
    }
    return { t, joints: named };
  });
  parsedJoints.sort((a, b) => a.t - b.t);
  const gestures = (Array.isArray(body.gestures) ? body.gestures : []).map((item, index) => {
    const gesture = asObject(item, `${label}.gestures[${index}]`);
    const name = gestureName(gesture.name, `${label}.gestures[${index}].name`);
    const duration = finite(gesture.duration, `${label}.gestures[${index}].duration`);
    if (duration <= 0) throw new Error(`${label}.gestures[${index}].duration 必须大于 0`);
    return { name, t: finite(gesture.t, `${label}.gestures[${index}].t`), duration };
  });
  const gaze = (Array.isArray(body.gaze) ? body.gaze : []).map((item, index) => {
    const spec = asObject(item, `${label}.gaze[${index}]`);
    const target = asObject(spec.target, `${label}.gaze[${index}].target`);
    const duration = spec.duration === undefined ? 0.5 : finite(spec.duration, `${label}.gaze[${index}].duration`);
    if (duration <= 0) throw new Error(`${label}.gaze[${index}].duration 必须大于 0`);
    if (typeof target.joint === 'string') {
      if (!IdPattern.test(target.joint)) throw new Error(`${label}.gaze[${index}].target.joint 无效`);
      return { t: finite(spec.t, `${label}.gaze[${index}].t`), duration, target: { joint: target.joint } };
    }
    return {
      t: finite(spec.t, `${label}.gaze[${index}].t`),
      duration,
      target: {
        x: finite(target.x, `${label}.gaze[${index}].target.x`),
        y: finite(target.y, `${label}.gaze[${index}].target.y`),
      },
    };
  });
  const posture = (Array.isArray(body.posture) ? body.posture : []).map((item, index) => {
    const spec = asObject(item, `${label}.posture[${index}]`);
    const name = postureName(spec.name, `${label}.posture[${index}].name`);
    return { t: finite(spec.t, `${label}.posture[${index}].t`), name };
  });
  posture.sort((a, b) => a.t - b.t);
  let origin: [number, number] | undefined;
  if (body.origin !== undefined) {
    if (!Array.isArray(body.origin) || body.origin.length !== 2) throw new Error(`${label}.origin 必须是 [x, y]`);
    origin = [finite(body.origin[0], `${label}.origin[0]`), finite(body.origin[1], `${label}.origin[1]`)];
  }
  return { id, ...(origin ? { origin } : {}), joints: parsedJoints, gestures, gaze, posture };
}

function parseLayer(raw: unknown, label: string): StoryLayer {
  const body = asObject(raw, label);
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!IdPattern.test(id)) throw new Error(`${label}.id 无效`);
  const depth = finite(body.depth, `${label}.depth`);
  const parallax = finite(body.parallax, `${label}.parallax`);
  if (depth < 0 || depth > 1) throw new Error(`${label}.depth 必须在 0..1`);
  if (parallax < 0 || parallax > 4) throw new Error(`${label}.parallax 必须在 0..4`);
  const color = body.color === undefined ? colorFromId(id) : body.color;
  if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error(`${label}.color 必须是 #RRGGBB`);
  return {
    id,
    depth,
    parallax,
    color,
    ...(relativeSrc(body.src, `${label}.src`) ? { src: relativeSrc(body.src, `${label}.src`) } : {}),
  };
}

function parseCue(raw: unknown, label: string, duration: number): StoryAudioCue {
  const body = asObject(raw, label);
  const track = typeof body.track === 'string' ? body.track.trim() : '';
  if (!TrackPattern.test(track)) throw new Error(`${label}.track 必须是小写音轨名`);
  const t = finite(body.t, `${label}.t`);
  const cueDuration = finite(body.duration, `${label}.duration`);
  if (t < 0 || cueDuration <= 0 || t + cueDuration > duration + 1e-6) throw new Error(`${label} 必须落在成片时长内`);
  const labelText = typeof body.label === 'string' ? body.label.trim() : '';
  if (!labelText) throw new Error(`${label}.label 不能为空`);
  const gain = body.gain === undefined ? 1 : finite(body.gain, `${label}.gain`);
  if (gain < 0 || gain > 1) throw new Error(`${label}.gain 必须在 0..1`);
  const src = relativeSrc(body.src, `${label}.src`);
  return { track, t, duration: cueDuration, label: labelText, gain, ...(src ? { src } : {}) };
}

/** Parse a story document. Collects nothing: the first bad field throws. */
export function parseStory25d(value: unknown): Story25dDocument {
  const body = asObject(value, 'story25d');
  if (body.schemaVersion !== undefined && body.schemaVersion !== Story25dSchemaVersion) {
    throw new Error('story25d.schemaVersion 必须是 1');
  }
  const fps = finite(body.fps, 'story25d.fps');
  const duration = finite(body.duration, 'story25d.duration');
  const width = finite(body.width, 'story25d.width');
  const height = finite(body.height, 'story25d.height');
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) throw new Error('story25d.fps 必须是 1..60 的整数');
  if (duration <= 0 || duration > 120) throw new Error('story25d.duration 必须在 (0, 120]');
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 16 ||
    height < 16 ||
    width > 3840 ||
    height > 3840
  ) {
    throw new Error('story25d 宽高必须是 16..3840 的整数');
  }
  if (!Array.isArray(body.characters) || body.characters.length === 0)
    throw new Error('story25d.characters 必须是非空数组');
  const characters = body.characters.map((item, index) => parseCharacter(item, `story25d.characters[${index}]`));
  const layers = (Array.isArray(body.layers) ? body.layers : []).map((item, index) =>
    parseLayer(item, `story25d.layers[${index}]`),
  );
  const audio = (Array.isArray(body.audio) ? body.audio : []).map((item, index) =>
    parseCue(item, `story25d.audio[${index}]`, duration),
  );
  const camera = (Array.isArray(body.camera) ? body.camera : []).map((item, index) => {
    const key = asObject(item, `story25d.camera[${index}]`);
    return {
      t: finite(key.t, `story25d.camera[${index}].t`),
      x: finite(key.x, `story25d.camera[${index}].x`),
      y: finite(key.y, `story25d.camera[${index}].y`),
    };
  });
  camera.sort((a, b) => a.t - b.t);
  const characterIds = new Set<string>();
  for (const character of characters) {
    if (characterIds.has(character.id)) throw new Error(`story25d 角色 id 重复：${character.id}`);
    characterIds.add(character.id);
  }
  const layerIds = new Set<string>();
  for (const layer of layers) {
    if (layerIds.has(layer.id)) throw new Error(`story25d 图层 id 重复：${layer.id}`);
    layerIds.add(layer.id);
  }
  return { schemaVersion: Story25dSchemaVersion, fps, duration, width, height, camera, characters, layers, audio };
}

/** Validate without throwing so the CLI can list every problem on a single document. */
export function validateStory25d(
  value: unknown,
): { ok: true; document: Story25dDocument } | { ok: false; errors: string[] } {
  try {
    return { ok: true, document: parseStory25d(value) };
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
}
