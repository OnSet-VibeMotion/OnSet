/**
 * Deterministic Disney-style motion curves.
 * Volume-preserving squash, anticipation tremor, pre-impact vacuum, and a 2-frame impact.
 * Inspired by MarcelinoBudiman/make-disney-animation (MIT). No upstream source was copied.
 */
import { clampUnit, ImpactFlashFrames, TremorHzMax, TremorHzMin, VacuumHoldMaxSec, VacuumHoldMinSec } from './types';

export type ScaleAxis = 'x' | 'y' | 'z';

export interface VolumeScales {
  x: number;
  y: number;
  z: number;
  volume: number;
}

/** One axis squashes; the other two stretch so x * y * z stays 1. */
export function volumePreservingScales(squash: number, axis: ScaleAxis = 'y'): VolumeScales {
  if (!Number.isFinite(squash) || squash <= 0 || squash > 4) throw new Error('squash 必须在 (0, 4]');
  const other = 1 / Math.sqrt(squash);
  const scales = { x: other, y: other, z: other, volume: 1 };
  scales[axis] = squash;
  return scales;
}

export interface AnticipationSample {
  crouch: number;
  tremor: number;
  offset: number;
  tremorHz: number;
}

/**
 * Crouch grows toward the end of the anticipation window.
 * A 60–140Hz tremor rides on that crouch. Outside the window the sample is zero.
 */
export function anticipationCurve(
  t: number,
  durationSec: number,
  options: { crouch?: number; tremorHz?: number; tremorAmount?: number } = {},
): AnticipationSample {
  if (!Number.isFinite(durationSec) || durationSec <= 0) throw new Error('anticipation duration 必须大于 0');
  const tremorHz = clampUnit(options.tremorHz ?? 96, TremorHzMin, TremorHzMax, 'tremorHz');
  const crouchDepth = options.crouch ?? 1;
  const tremorAmount = options.tremorAmount ?? 0.04;
  if (!Number.isFinite(t)) throw new Error('anticipation t 必须是有限数字');
  if (t < 0 || t > durationSec) return { crouch: 0, tremor: 0, offset: 0, tremorHz };
  const u = t / durationSec;
  const crouch = crouchDepth * Math.sin(u * Math.PI * 0.5);
  const tremor = tremorAmount * Math.sin(2 * Math.PI * tremorHz * t) * Math.max(crouch, 0.15);
  return { crouch, tremor, offset: -crouch + tremor, tremorHz };
}

export interface VacuumWindow {
  startSec: number;
  endSec: number;
  holdSec: number;
}

/** Hold is clamped to the 0.20–0.30s pre-impact vacuum. The window ends on the impact. */
export function vacuumHoldWindow(impactSec: number, holdSec = 0.25): VacuumWindow {
  if (!Number.isFinite(impactSec)) throw new Error('impact 必须是有限数字');
  const hold = clampUnit(holdSec, VacuumHoldMinSec, VacuumHoldMaxSec, 'vacuumHold');
  const startSec = impactSec - hold;
  if (startSec < -1e-9) throw new Error('impact 必须不早于真空保持');
  return { startSec: Math.max(0, startSec), endSec: impactSec, holdSec: hold };
}

function framesAfterImpact(timeSec: number, impactSec: number, fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('fps 必须大于 0');
  if (!Number.isFinite(timeSec) || !Number.isFinite(impactSec)) throw new Error('impact 时间必须是有限数字');
  return (timeSec - impactSec) * fps;
}

/** Exactly two frames at `fps`. The frame-2 boundary is outside the flash. */
export function impactFlash(timeSec: number, impactSec: number, fps = 24): number {
  const frame = framesAfterImpact(timeSec, impactSec, fps);
  return frame >= -1e-6 && frame < ImpactFlashFrames - 1e-4 ? 1 : 0;
}

/** Two-frame recoil: 0 at the impact, 1 halfway through the flash, 0 when the flash ends. */
export function impactRecoil(timeSec: number, impactSec: number, fps = 24): number {
  const frame = framesAfterImpact(timeSec, impactSec, fps);
  if (frame < -1e-6 || frame >= ImpactFlashFrames - 1e-4) return 0;
  const u = frame / ImpactFlashFrames;
  return u <= 0.5 ? u * 2 : (1 - u) * 2;
}
