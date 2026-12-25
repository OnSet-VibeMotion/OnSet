import { marshalIndent } from '../gojson';
import type { MotionClip } from './types';
import { validateMotionClip } from './validate';

/** Stable, human-readable JSON suitable for content hashing and source control. */
export function serializeMotionClip(clip: MotionClip): string {
  validateMotionClip(clip);
  return `${marshalIndent(clip)}\n`;
}

export function parseMotionClip(text: string): MotionClip {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`动作 JSON 无法解析：${(err as Error).message}`, { cause: err });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('动作 JSON 顶层必须是对象');
  const clip = parsed as MotionClip;
  validateMotionClip(clip);
  return clip;
}
