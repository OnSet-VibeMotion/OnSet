import type { MotionPresetInfo } from './types';

export const MotionPresets: readonly MotionPresetInfo[] = [
  { name: 'walk', summary: 'Relaxed forward walk with opposite arm swing', defaultCadence: 1, locomotion: true },
  {
    name: 'brisk-walk',
    summary: 'Faster walk with a longer, energetic stride',
    defaultCadence: 1.45,
    locomotion: true,
  },
  { name: 'jog', summary: 'Airborne jogging cycle with bent knees and elbows', defaultCadence: 1.8, locomotion: true },
  {
    name: 'idle-breathing',
    summary: 'Quiet standing pose with chest breathing',
    defaultCadence: 0.25,
    locomotion: false,
  },
  { name: 'wave-hello', summary: 'Raised right hand waving beside the head', defaultCadence: 1.5, locomotion: false },
  {
    name: 'point-forward',
    summary: 'Right arm extended toward the forward axis',
    defaultCadence: 0.5,
    locomotion: false,
  },
  { name: 'present-left', summary: 'Open left hand presenting to the left', defaultCadence: 0.5, locomotion: false },
  { name: 'present-right', summary: 'Open right hand presenting to the right', defaultCadence: 0.5, locomotion: false },
  { name: 'nod-agree', summary: 'Two affirmative head nods', defaultCadence: 1, locomotion: false },
  { name: 'shake-head', summary: 'Side-to-side head shake', defaultCadence: 1, locomotion: false },
  { name: 'clap', summary: 'Both hands meet in front of the chest', defaultCadence: 1.5, locomotion: false },
  { name: 'think-chin', summary: 'Head tilted with right hand at the chin', defaultCadence: 0.25, locomotion: false },
  { name: 'sit-idle', summary: 'Seated neutral pose with bent knees', defaultCadence: 0.25, locomotion: false },
  { name: 'turn-left', summary: 'Smooth ninety-degree left turn', defaultCadence: 0.25, locomotion: false },
  { name: 'turn-right', summary: 'Smooth ninety-degree right turn', defaultCadence: 0.25, locomotion: false },
  { name: 'jump', summary: 'Anticipation, vertical jump, and landing', defaultCadence: 0.5, locomotion: false },
  { name: 'bow', summary: 'Forward torso bow with relaxed arms', defaultCadence: 0.25, locomotion: false },
  { name: 'triumph', summary: 'Both arms raised in celebration', defaultCadence: 0.5, locomotion: false },
] as const;

export const MotionPresetNames = MotionPresets.map((preset) => preset.name);

export function motionPreset(name: string): MotionPresetInfo {
  const normalized = name.trim().toLowerCase().replace(/_/g, '-');
  const found = MotionPresets.find((preset) => preset.name === normalized);
  if (!found) throw new Error(`未知动作预设 "${name}"。可选：${MotionPresetNames.join(' / ')}`);
  return found;
}

export function listMotionPresets(): MotionPresetInfo[] {
  return MotionPresets.map((preset) => ({ ...preset }));
}
