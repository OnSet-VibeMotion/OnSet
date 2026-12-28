/**
 * Shot-lock contract schema validation and F-stop floor helpers.
 * Inspired by NVIDIA NVlabs/nanolize, Apache-2.0.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { goPathError } from '../gofmt';
import { existingFile } from './paths';

export type ShotSize = 'wide' | 'medium' | 'close';

export interface ShotLockContract {
  shot_id: string;
  frames: number;
  fps: number;
  resolution: [number, number];
  size: ShotSize;
  camera_zone?: [[number, number, number], [number, number, number]];
  subject?: [number, number, number];
  lens_mm?: number;
  must_see?: string[];
  dark_ok?: boolean;
}

const AllowedContractKeys = new Set([
  'shot_id',
  'frames',
  'fps',
  'resolution',
  'size',
  'camera_zone',
  'subject',
  'lens_mm',
  'must_see',
  'dark_ok',
]);
const ShotSizes = new Set<ShotSize>(['wide', 'medium', 'close']);

export function fstopFloorForSize(size: ShotSize): number {
  return size === 'wide' ? 2.8 : size === 'close' ? 1.8 : 2.0;
}

function expectVec3(value: unknown, label: string): [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3 || value.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
    throw new Error(`${label} 必须是 3 个有限数字组成的数组`);
  }
  return [value[0], value[1], value[2]];
}

export function parseShotLockContract(raw: unknown, label = 'shot.json'): ShotLockContract {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是 JSON 对象`);
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!AllowedContractKeys.has(key)) throw new Error(`${label} 包含未知字段：${key}`);
  }
  if (typeof obj.shot_id !== 'string' || !obj.shot_id.trim()) throw new Error(`${label}.shot_id 必须是非空字符串`);
  if (typeof obj.frames !== 'number' || !Number.isSafeInteger(obj.frames) || obj.frames < 1) {
    throw new Error(`${label}.frames 必须是正整数`);
  }
  if (typeof obj.fps !== 'number' || !Number.isFinite(obj.fps) || obj.fps <= 0) {
    throw new Error(`${label}.fps 必须是有限正数`);
  }
  if (
    !Array.isArray(obj.resolution) ||
    obj.resolution.length !== 2 ||
    obj.resolution.some((v) => typeof v !== 'number' || !Number.isSafeInteger(v) || v < 2)
  ) {
    throw new Error(`${label}.resolution 必须是 [width, height]（均 >= 2 的整数）`);
  }
  const size = obj.size === undefined ? 'medium' : obj.size;
  if (typeof size !== 'string' || !ShotSizes.has(size as ShotSize)) {
    throw new Error(`${label}.size 必须是 wide / medium / close`);
  }
  const out: ShotLockContract = {
    shot_id: obj.shot_id.trim(),
    frames: obj.frames,
    fps: obj.fps,
    resolution: [obj.resolution[0], obj.resolution[1]],
    size: size as ShotSize,
  };
  if (obj.camera_zone !== undefined) {
    if (!Array.isArray(obj.camera_zone) || obj.camera_zone.length !== 2) {
      throw new Error(`${label}.camera_zone 必须是 [[x0,y0,z0],[x1,y1,z1]]`);
    }
    out.camera_zone = [
      expectVec3(obj.camera_zone[0], `${label}.camera_zone[0]`),
      expectVec3(obj.camera_zone[1], `${label}.camera_zone[1]`),
    ];
  }
  if (obj.subject !== undefined) out.subject = expectVec3(obj.subject, `${label}.subject`);
  if (obj.lens_mm !== undefined) {
    if (typeof obj.lens_mm !== 'number' || !Number.isFinite(obj.lens_mm) || obj.lens_mm <= 0) {
      throw new Error(`${label}.lens_mm 必须是有限正数`);
    }
    out.lens_mm = obj.lens_mm;
  }
  if (obj.must_see !== undefined) {
    if (!Array.isArray(obj.must_see) || obj.must_see.some((v) => typeof v !== 'string' || !v.trim())) {
      throw new Error(`${label}.must_see 必须是非空字符串数组`);
    }
    out.must_see = obj.must_see.map((v) => v.trim());
  }
  if (obj.dark_ok !== undefined) {
    if (typeof obj.dark_ok !== 'boolean') throw new Error(`${label}.dark_ok 必须是布尔值`);
    out.dark_ok = obj.dark_ok;
  }
  return out;
}

export function readShotLockContract(filePath: string): { contract: ShotLockContract; sha256: string } {
  const resolved = existingFile(filePath, 'contract', '.json');
  let raw: Buffer;
  try {
    raw = fs.readFileSync(resolved);
  } catch (err) {
    throw new Error(`读取 shot-lock 合同失败：${goPathError('open', resolved, err)}`, { cause: err });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch (err) {
    throw new Error(`shot-lock 合同不是合法 JSON：${resolved}`, { cause: err });
  }
  return {
    contract: parseShotLockContract(parsed, resolved),
    sha256: crypto.createHash('sha256').update(raw).digest('hex'),
  };
}
