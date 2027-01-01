/**
 * Pure-TypeScript AABB BVH contact-graph linter.
 *
 * No external binary and no third-party geometry library. Operates on scene
 * bounding boxes (or world-space mesh positions reduced to an AABB) and reports
 * floating gaps, ground-plane sinking, and pairwise interpenetration together
 * with a delta that removes the contact.
 */
export const CONTACT_SCHEMA_VERSION = 1;
export const DEFAULT_FLOAT_TOLERANCE = 0.02;
export const DEFAULT_SINK_TOLERANCE = 0.005;
export const DEFAULT_OVERLAP_TOLERANCE = 0.01;
export const DEFAULT_GROUND_Y = 0;

export type Vec3 = [number, number, number];
export type ContactAxis = 'x' | 'y' | 'z';
export type ContactIssueKind = 'floating' | 'sinking' | 'interpenetration';

export interface ContactAabb {
  min: Vec3;
  max: Vec3;
}

export interface ContactObjectInput {
  id: string;
  /** Support surfaces are not themselves flagged as floating or sinking. */
  support?: boolean;
  aabb?: ContactAabb;
  /** World-space xyz triples. Used only when `aabb` is omitted. */
  mesh?: { positions: ArrayLike<number> };
}

export interface ContactLintOptions {
  groundY?: number;
  floatTolerance?: number;
  sinkTolerance?: number;
  overlapTolerance?: number;
}

export interface ContactLintInput extends ContactLintOptions {
  objects: ContactObjectInput[];
}

export interface ContactEdge {
  kind: ContactIssueKind;
  subject: string;
  other: string;
  depth: number;
  delta: Vec3;
  deltaY: number;
  axis: ContactAxis;
  action: string;
}

export interface ContactLintReport {
  schema_version: 1;
  kind: 'onset-bvh-contact-graph';
  ok: true;
  clean: boolean;
  elapsedMs: number;
  objectCount: number;
  bvhNodeCount: number;
  counts: { floating: number; sinking: number; interpenetration: number };
  edges: ContactEdge[];
}

export class ContactLintError extends Error {
  override name = 'ContactLintError';
}

interface Body {
  id: string;
  support: boolean;
  min: Vec3;
  max: Vec3;
}

interface BvhNode {
  min: Vec3;
  max: Vec3;
  left: number;
  right: number;
  leaf: number;
}

const AXES: ContactAxis[] = ['x', 'y', 'z'];
const KIND_RANK: Record<ContactIssueKind, number> = { sinking: 0, floating: 1, interpenetration: 2 };

function fail(message: string): never {
  throw new ContactLintError(message);
}

function vec3(raw: unknown, label: string): Vec3 {
  if (
    !Array.isArray(raw) ||
    raw.length !== 3 ||
    raw.some((value) => typeof value !== 'number' || !Number.isFinite(value))
  ) {
    fail(`${label} 必须是三个有限数值`);
  }
  return [raw[0], raw[1], raw[2]];
}

function aabbFromMesh(positions: ArrayLike<number>, label: string): ContactAabb {
  if (positions.length < 3 || positions.length % 3 !== 0) fail(`${label} 的 positions 长度必须是 3 的正整数倍`);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[i + axis]!;
      if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label} 含有非有限坐标`);
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  return { min, max };
}

function normalizeBodies(objects: ContactObjectInput[]): Body[] {
  if (!Array.isArray(objects)) fail('objects 必须是数组');
  const seen = new Set<string>();
  return objects.map((object, index) => {
    if (!object || typeof object !== 'object') fail(`objects[${index}] 必须是对象`);
    const id = typeof object.id === 'string' ? object.id.trim() : '';
    if (!id) fail(`objects[${index}] 缺少 id`);
    if (id === 'ground') fail('对象 id 不能使用保留名 ground');
    if (seen.has(id)) fail(`对象 id 重复：${id}`);
    seen.add(id);
    const box = object.aabb
      ? { min: vec3(object.aabb.min, `${id}.aabb.min`), max: vec3(object.aabb.max, `${id}.aabb.max`) }
      : object.mesh
        ? aabbFromMesh(object.mesh.positions, id)
        : fail(`${id} 需要 aabb 或 mesh.positions`);
    for (let axis = 0; axis < 3; axis++) if (box.min[axis] > box.max[axis]) fail(`${id} 的 aabb.min 不能大于 aabb.max`);
    return { id, support: object.support === true, min: box.min, max: box.max };
  });
}

function finiteOption(value: number | undefined, fallback: number, label: string, allowNegative = false): number {
  const picked = value ?? fallback;
  if (!Number.isFinite(picked) || (!allowNegative && picked < 0))
    fail(`${label} 必须是${allowNegative ? '有限数字' : '非负有限数字'}`);
  return picked;
}

function xzOverlap(a: Body, b: Body): boolean {
  return a.min[0] <= b.max[0] && a.max[0] >= b.min[0] && a.min[2] <= b.max[2] && a.max[2] >= b.min[2];
}

function aabbHit(minA: Vec3, maxA: Vec3, minB: Vec3, maxB: Vec3): boolean {
  return (
    minA[0] <= maxB[0] &&
    maxA[0] >= minB[0] &&
    minA[1] <= maxB[1] &&
    maxA[1] >= minB[1] &&
    minA[2] <= maxB[2] &&
    maxA[2] >= minB[2]
  );
}

function center(body: Body, axis: 0 | 1 | 2): number {
  return (body.min[axis] + body.max[axis]) * 0.5;
}

function fmt(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

function buildBvh(bodies: Body[]): BvhNode[] {
  const nodes: BvhNode[] = [];
  const build = (indices: number[]): number => {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const index of indices) {
      const body = bodies[index]!;
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], body.min[axis]);
        max[axis] = Math.max(max[axis], body.max[axis]);
      }
    }
    const node: BvhNode = { min, max, left: -1, right: -1, leaf: indices.length === 1 ? indices[0]! : -1 };
    const nodeIndex = nodes.length;
    nodes.push(node);
    if (indices.length <= 1) return nodeIndex;
    const extent = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    let split: 0 | 1 | 2 = 0;
    if (extent[1] > extent[split]) split = 1;
    if (extent[2] > extent[split]) split = 2;
    const ordered = indices.slice().sort((a, b) => {
      const delta = center(bodies[a]!, split) - center(bodies[b]!, split);
      if (delta !== 0) return delta;
      return bodies[a]!.id < bodies[b]!.id ? -1 : 1;
    });
    const mid = ordered.length >> 1;
    node.left = build(ordered.slice(0, mid));
    node.right = build(ordered.slice(mid));
    return nodeIndex;
  };
  if (bodies.length > 0) build(bodies.map((_, index) => index));
  return nodes;
}

function queryBvh(nodes: BvhNode[], min: Vec3, max: Vec3): number[] {
  const hits: number[] = [];
  const visit = (index: number) => {
    const node = nodes[index];
    if (!node || !aabbHit(node.min, node.max, min, max)) return;
    if (node.leaf >= 0) {
      hits.push(node.leaf);
      return;
    }
    if (node.left >= 0) visit(node.left);
    if (node.right >= 0) visit(node.right);
  };
  if (nodes.length > 0) visit(0);
  return hits;
}

function penetration(a: Body, b: Body): { depth: number; axis: 0 | 1 | 2 } | null {
  const overlap: Vec3 = [
    Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0]),
    Math.min(a.max[1], b.max[1]) - Math.max(a.min[1], b.min[1]),
    Math.min(a.max[2], b.max[2]) - Math.max(a.min[2], b.min[2]),
  ];
  if (overlap[0] <= 0 || overlap[1] <= 0 || overlap[2] <= 0) return null;
  let axis: 0 | 1 | 2 = 0;
  if (overlap[1] < overlap[axis]) axis = 1;
  if (overlap[2] < overlap[axis]) axis = 2;
  return { depth: overlap[axis], axis };
}

function yEdge(
  kind: 'floating' | 'sinking',
  subject: string,
  other: string,
  depth: number,
  deltaY: number,
): ContactEdge {
  const motion = deltaY >= 0 ? '上移' : '下移';
  const reason = kind === 'sinking' ? `地面穿透 ${fmt(depth)}` : `高于支撑 ${other} 的间隙 ${fmt(depth)}`;
  return {
    kind,
    subject,
    other,
    depth,
    delta: [0, deltaY, 0],
    deltaY,
    axis: 'y',
    action: `${motion} ${fmt(Math.abs(deltaY))} 修正 ${subject}（${reason}，deltaY=${fmt(deltaY)}）`,
  };
}

function bestSupport(
  subject: Body,
  bodies: Body[],
  nodes: BvhNode[],
  slack: number,
  groundY: number,
): { id: string; top: number } {
  const columnMin: Vec3 = [subject.min[0], -1e9, subject.min[2]];
  const columnMax: Vec3 = [subject.max[0], subject.min[1] + slack, subject.max[2]];
  let top = groundY;
  let id = 'ground';
  for (const index of queryBvh(nodes, columnMin, columnMax)) {
    const other = bodies[index];
    if (!other || other.id === subject.id || !xzOverlap(subject, other)) continue;
    if (other.max[1] <= subject.min[1] + slack && other.max[1] > top) {
      top = other.max[1];
      id = other.id;
    }
  }
  return { id, top };
}

function stuckInSupport(subject: Body, bodies: Body[], nodes: BvhNode[], overlapTolerance: number): boolean {
  for (const index of queryBvh(nodes, subject.min, subject.max)) {
    const other = bodies[index];
    if (!other || other.id === subject.id || !xzOverlap(subject, other)) continue;
    const hit = penetration(subject, other);
    if (hit && hit.depth > overlapTolerance && other.min[1] < subject.min[1] - 1e-8) return true;
  }
  return false;
}

/** Build a millisecond AABB BVH and return the contact graph for one scene. */
export function lintContactGraph(input: ContactLintInput): ContactLintReport {
  const started = performance.now();
  const bodies = normalizeBodies(input.objects);
  const groundY = finiteOption(input.groundY, DEFAULT_GROUND_Y, 'groundY', true);
  const floatTolerance = finiteOption(input.floatTolerance, DEFAULT_FLOAT_TOLERANCE, 'floatTolerance');
  const sinkTolerance = finiteOption(input.sinkTolerance, DEFAULT_SINK_TOLERANCE, 'sinkTolerance');
  const overlapTolerance = finiteOption(input.overlapTolerance, DEFAULT_OVERLAP_TOLERANCE, 'overlapTolerance');
  const nodes = buildBvh(bodies);
  const edges: ContactEdge[] = [];

  for (let i = 0; i < bodies.length; i++) {
    const left = bodies[i]!;
    for (const index of queryBvh(nodes, left.min, left.max)) {
      if (index <= i) continue;
      const right = bodies[index];
      if (!right) continue;
      const hit = penetration(left, right);
      if (!hit || hit.depth <= overlapTolerance) continue;
      const moveDynamic = left.support !== right.support;
      const mover = moveDynamic ? (left.support ? right : left) : left.id > right.id ? left : right;
      const stayed = mover === left ? right : left;
      const sign = center(mover, hit.axis) >= center(stayed, hit.axis) ? 1 : -1;
      const delta: Vec3 = [0, 0, 0];
      delta[hit.axis] = sign * hit.depth;
      const axis = AXES[hit.axis]!;
      edges.push({
        kind: 'interpenetration',
        subject: mover.id,
        other: stayed.id,
        depth: hit.depth,
        delta,
        deltaY: delta[1],
        axis,
        action: `沿 ${axis.toUpperCase()} 平移 ${fmt(delta[hit.axis])} 分开 ${mover.id} 与 ${stayed.id}（穿透深度 ${fmt(hit.depth)}，deltaY=${fmt(delta[1])}）`,
      });
    }
  }

  for (const body of bodies) {
    if (body.support) continue;
    if (body.min[1] < groundY - sinkTolerance) {
      const depth = groundY - body.min[1];
      edges.push(yEdge('sinking', body.id, 'ground', depth, depth));
    }
    if (stuckInSupport(body, bodies, nodes, overlapTolerance)) continue;
    const support = bestSupport(body, bodies, nodes, overlapTolerance, groundY);
    const gap = body.min[1] - support.top;
    if (gap > floatTolerance) edges.push(yEdge('floating', body.id, support.id, gap, -gap));
  }

  edges.sort(
    (a, b) =>
      KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
      (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0) ||
      (a.other < b.other ? -1 : a.other > b.other ? 1 : 0),
  );
  const counts = { floating: 0, sinking: 0, interpenetration: 0 };
  for (const edge of edges) counts[edge.kind] += 1;
  return {
    schema_version: CONTACT_SCHEMA_VERSION,
    kind: 'onset-bvh-contact-graph',
    ok: true,
    clean: edges.length === 0,
    elapsedMs: Math.max(0, performance.now() - started),
    objectCount: bodies.length,
    bvhNodeCount: nodes.length,
    counts,
    edges,
  };
}

function numericField(source: Record<string, unknown>, key: string): number | undefined {
  if (source[key] === undefined) return undefined;
  if (typeof source[key] !== 'number' || !Number.isFinite(source[key])) fail(`场景字段 ${key} 必须是有限数字`);
  return source[key] as number;
}

/** Read a scene JSON object into the linter input. Tolerances stay undefined when omitted. */
export function parseContactScene(raw: unknown): ContactLintInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('接触场景必须是 JSON 对象');
  const scene = raw as Record<string, unknown>;
  if (!Array.isArray(scene.objects)) fail('接触场景缺少 objects 数组');
  return {
    objects: scene.objects as ContactObjectInput[],
    groundY: numericField(scene, 'ground_y'),
    floatTolerance: numericField(scene, 'float_tolerance'),
    sinkTolerance: numericField(scene, 'sink_tolerance'),
    overlapTolerance: numericField(scene, 'overlap_tolerance'),
  };
}
