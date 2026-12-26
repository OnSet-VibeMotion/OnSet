/**
 * Deterministic character acting and prop-contact QA; no renderer or Blender required.
 * Clean-room mechanism study: remi-kailli/blender-procedural-animation-skill (MIT).
 * No upstream source or assets are copied.
 */
export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];

export interface PoseJoint {
  pos: Vec3;
  quat?: Quat;
}
export interface PoseContact {
  actorBone: string;
  targetId: string;
  distanceMeters: number;
  expectedContact: boolean;
}
export interface PoseFrame {
  frame: number;
  timeSec: number;
  joints: Record<string, PoseJoint>;
  contacts: PoseContact[];
}
export interface PoseTelemetry {
  frames: PoseFrame[];
}
export interface PoseContactOptions {
  maxGapMeters?: number;
  maxWristTwistDeg?: number;
  maxSnapDegPerFrame?: number;
  penetrationToleranceMeters?: number;
  minLimbClearanceMeters?: number;
  maxSilhouetteAspectRatio?: number;
}
export interface PoseViolation {
  frame: number;
  code:
    | 'floating'
    | 'penetration'
    | 'wrist_twist'
    | 'wrist_gimbal_flip'
    | 'orientation_snap'
    | 'limb_torso_overlap'
    | 'degenerate_silhouette';
  message: string;
  actorBone?: string;
  targetId?: string;
  joint?: string;
  value?: number;
  limit?: number;
}
export interface PoseContactReport {
  pass: boolean;
  summary: {
    frames: number;
    contactsChecked: number;
    wristsChecked: number;
    posesChecked: number;
    violationCount: number;
    maxContactGapMillimeters: number;
    maxWristTwistDeg: number;
  };
  violations: PoseViolation[];
}

const Deg = 180 / Math.PI;
const aliases: Record<string, string[]> = {
  Hips: ['hips', 'pelvis'],
  Chest: ['chest', 'spine', 'spine3', 'spine003'],
  LeftShoulder: ['leftshoulder', 'shoulderl', 'mixamorigleftshoulder'],
  RightShoulder: ['rightshoulder', 'shoulderr', 'mixamorigrightshoulder'],
  LeftLowerArm: ['leftlowerarm', 'lowerarml', 'forearml', 'mixamorigleftforearm'],
  RightLowerArm: ['rightlowerarm', 'lowerarmr', 'forearmr', 'mixamorigrightforearm'],
  LeftHand: ['lefthand', 'handl', 'mixamoriglefthand'],
  RightHand: ['righthand', 'handr', 'mixamorigrighthand'],
};
const normalized = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

function joint(frame: PoseFrame, name: string): PoseJoint | undefined {
  const entries = Object.entries(frame.joints).map(([key, value]) => [normalized(key), value] as const);
  const canonical = normalized(name);
  for (const [key, value] of entries) if (key === canonical) return value;
  for (const alias of aliases[name] ?? []) for (const [key, value] of entries) if (key === alias) return value;
  return undefined;
}
function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}
function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be finite`);
  return value;
}
function vector(value: unknown, size: number, label: string): number[] {
  if (!Array.isArray(value) || value.length !== size) throw new Error(`${label} must have ${size} components`);
  return value.map((entry, index) => finite(entry, `${label}[${index}]`));
}
function quaternion(value: unknown, label: string): Quat {
  const q = vector(value, 4, label);
  const length = Math.hypot(...q);
  if (length < 1e-12) throw new Error(`${label} must not be degenerate`);
  return q.map((entry) => entry / length) as unknown as Quat;
}
function parseTelemetry(input: unknown): PoseTelemetry {
  const doc = object(input, 'pose telemetry');
  if (!Array.isArray(doc.frames) || doc.frames.length === 0) throw new Error('frames must be a non-empty array');
  let previousFrame = -Infinity;
  const frames = doc.frames.map((raw, index) => {
    const row = object(raw, `frames[${index}]`);
    const frame = finite(row.frame, `frames[${index}].frame`);
    if (!Number.isSafeInteger(frame) || frame <= previousFrame)
      throw new Error('frame values must be strictly increasing integers');
    previousFrame = frame;
    const rawJoints = object(row.joints, `frames[${index}].joints`);
    const joints: Record<string, PoseJoint> = {};
    for (const [name, rawJoint] of Object.entries(rawJoints)) {
      const value = object(rawJoint, `joint ${name}`);
      joints[name] = {
        pos: vector(value.pos, 3, `joint ${name}.pos`) as unknown as Vec3,
        ...(value.quat === undefined ? {} : { quat: quaternion(value.quat, `joint ${name}.quat`) }),
      };
    }
    const contacts: unknown = row.contacts ?? [];
    if (!Array.isArray(contacts)) throw new Error(`frames[${index}].contacts must be an array`);
    return {
      frame,
      timeSec: finite(row.timeSec, `frames[${index}].timeSec`),
      joints,
      contacts: contacts.map((rawContact, contactIndex) => {
        const contact = object(rawContact, `contact ${contactIndex}`);
        if (typeof contact.actorBone !== 'string' || !contact.actorBone) throw new Error('actorBone must be non-empty');
        if (typeof contact.targetId !== 'string' || !contact.targetId) throw new Error('targetId must be non-empty');
        if (typeof contact.expectedContact !== 'boolean') throw new Error('expectedContact must be boolean');
        return {
          actorBone: contact.actorBone,
          targetId: contact.targetId,
          distanceMeters: finite(contact.distanceMeters, 'distanceMeters'),
          expectedContact: contact.expectedContact,
        };
      }),
    };
  });
  return { frames };
}
function multiply(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
function relativeQuaternion(lower: Quat, hand: Quat): Quat {
  return quaternion(multiply([-lower[0], -lower[1], -lower[2], lower[3]], hand), 'relative quaternion');
}
function angle(q: Quat): number {
  return 2 * Math.acos(Math.min(1, Math.abs(q[3]))) * Deg;
}
function between(a: Quat, b: Quat): number {
  const compatible =
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? (b.map((value) => -value) as unknown as Quat) : b;
  return angle(multiply([-a[0], -a[1], -a[2], a[3]], compatible));
}
function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
function segmentDistance(point: Vec3, a: Vec3, b: Vec3): number {
  const delta = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length2 = delta[0] ** 2 + delta[1] ** 2 + delta[2] ** 2;
  const t =
    length2 < 1e-12
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            ((point[0] - a[0]) * delta[0] + (point[1] - a[1]) * delta[1] + (point[2] - a[2]) * delta[2]) / length2,
          ),
        );
  return distance(point, [a[0] + delta[0] * t, a[1] + delta[1] * t, a[2] + delta[2] * t]);
}

/** Validate telemetry, then evaluate contacts, wrist continuity and golden silhouettes. */
export function validatePoseContact(input: unknown, options: PoseContactOptions = {}): PoseContactReport {
  const telemetry = parseTelemetry(input);
  const maxGap = options.maxGapMeters ?? 0.005;
  const maxTwist = options.maxWristTwistDeg ?? 120;
  const maxSnap = options.maxSnapDegPerFrame ?? 65;
  const penetrationTolerance = options.penetrationToleranceMeters ?? 0.001;
  const clearanceLimit = options.minLimbClearanceMeters ?? 0.005;
  const aspectLimit = options.maxSilhouetteAspectRatio ?? 8;
  for (const [name, value] of Object.entries({ maxTwist, maxSnap, penetrationTolerance, clearanceLimit, aspectLimit }))
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive and finite`);
  if (!Number.isFinite(maxGap) || maxGap < 0) throw new Error('maxGap must be non-negative and finite');
  const violations: PoseViolation[] = [];
  let contactsChecked = 0;
  let wristsChecked = 0;
  let posesChecked = 0;
  let maxDistance = 0;
  let maxObservedTwist = 0;
  const previousRelative: Record<string, { frame: number; quat: Quat }> = {};
  for (const frame of telemetry.frames) {
    for (const contact of frame.contacts) {
      if (!contact.expectedContact) continue;
      contactsChecked++;
      maxDistance = Math.max(maxDistance, contact.distanceMeters);
      const common = {
        frame: frame.frame,
        actorBone: contact.actorBone,
        targetId: contact.targetId,
        value: contact.distanceMeters,
      };
      if (contact.distanceMeters > maxGap)
        violations.push({
          ...common,
          code: 'floating',
          limit: maxGap,
          message: `${contact.actorBone} floats ${(contact.distanceMeters * 1000).toFixed(3)} mm from ${contact.targetId}`,
        });
      if (contact.distanceMeters < -penetrationTolerance)
        violations.push({
          ...common,
          code: 'penetration',
          limit: -penetrationTolerance,
          message: `${contact.actorBone} penetrates ${contact.targetId} by ${(-contact.distanceMeters * 1000).toFixed(3)} mm`,
        });
    }
    for (const side of ['Left', 'Right']) {
      const lower = joint(frame, `${side}LowerArm`)?.quat;
      const hand = joint(frame, `${side}Hand`)?.quat;
      if (!lower || !hand) continue;
      wristsChecked++;
      const relative = relativeQuaternion(lower, hand);
      const twist = angle(relative);
      maxObservedTwist = Math.max(maxObservedTwist, twist);
      if (twist > maxTwist)
        violations.push({
          frame: frame.frame,
          code: 'wrist_twist',
          joint: `${side}Hand`,
          value: twist,
          limit: maxTwist,
          message: `${side} wrist twist ${twist.toFixed(2)}° exceeds ${maxTwist}°`,
        });
      if (twist >= 170)
        violations.push({
          frame: frame.frame,
          code: 'wrist_gimbal_flip',
          joint: `${side}Hand`,
          value: twist,
          limit: 170,
          message: `${side} wrist is in the 170–180° gimbal-flip zone`,
        });
      const previous = previousRelative[side];
      if (previous) {
        const snap = between(previous.quat, relative) / (frame.frame - previous.frame);
        if (snap > maxSnap)
          violations.push({
            frame: frame.frame,
            code: 'orientation_snap',
            joint: `${side}Hand`,
            value: snap,
            limit: maxSnap,
            message: `${side} wrist snaps ${snap.toFixed(2)}° per frame`,
          });
      }
      previousRelative[side] = { frame: frame.frame, quat: relative };
    }
    const hips = joint(frame, 'Hips')?.pos;
    const chest = joint(frame, 'Chest')?.pos;
    const leftShoulder = joint(frame, 'LeftShoulder')?.pos;
    const rightShoulder = joint(frame, 'RightShoulder')?.pos;
    if (!hips || !chest) continue;
    posesChecked++;
    const radius =
      leftShoulder && rightShoulder
        ? distance(leftShoulder, rightShoulder) / 2
        : Math.max(0.1, distance(hips, chest) * 0.35);
    for (const side of ['Left', 'Right'])
      for (const part of ['LowerArm', 'Hand']) {
        const name = `${side}${part}`;
        const point = joint(frame, name)?.pos;
        if (!point) continue;
        const clearance = segmentDistance(point, hips, chest) - radius;
        if (clearance < clearanceLimit)
          violations.push({
            frame: frame.frame,
            code: 'limb_torso_overlap',
            joint: name,
            value: clearance,
            limit: clearanceLimit,
            message: `${name} is buried in the torso silhouette`,
          });
      }
    const points = Object.values(frame.joints).map((entry) => entry.pos);
    const extents = [0, 1, 2]
      .map((axis) => Math.max(...points.map((point) => point[axis])) - Math.min(...points.map((point) => point[axis])))
      .sort((a, b) => b - a);
    const aspect = extents[1] < 1e-8 ? Infinity : extents[0] / extents[1];
    if (!Number.isFinite(aspect) || aspect > aspectLimit)
      violations.push({
        frame: frame.frame,
        code: 'degenerate_silhouette',
        ...(Number.isFinite(aspect) ? { value: aspect } : {}),
        limit: aspectLimit,
        message: `Pose bounding-box aspect ratio ${Number.isFinite(aspect) ? aspect.toFixed(2) : 'infinite'} is degenerate`,
      });
  }
  const order: Record<PoseViolation['code'], number> = {
    floating: 0,
    penetration: 1,
    wrist_twist: 2,
    wrist_gimbal_flip: 3,
    orientation_snap: 4,
    limb_torso_overlap: 5,
    degenerate_silhouette: 6,
  };
  violations.sort((a, b) => {
    const aKey = a.joint ?? a.actorBone ?? '';
    const bKey = b.joint ?? b.actorBone ?? '';
    return a.frame - b.frame || order[a.code] - order[b.code] || (aKey < bKey ? -1 : aKey > bKey ? 1 : 0);
  });
  return {
    pass: violations.length === 0,
    summary: {
      frames: telemetry.frames.length,
      contactsChecked,
      wristsChecked,
      posesChecked,
      violationCount: violations.length,
      maxContactGapMillimeters: maxDistance * 1000,
      maxWristTwistDeg: maxObservedTwist,
    },
    violations,
  };
}

export const checkPoseContact = validatePoseContact;
