/**
 * Standard 15 visemes, 52 ARKit blendshape names, and viseme-to-ARKit driver weights.
 * Inspired by MIT face-3d-skill; no upstream code or assets are copied.
 */
import type { ShapeKeyCategory, ShapeKeyControllerSpec } from './types';

export const StandardVisemes = [
  'viseme_sil',
  'viseme_PP',
  'viseme_FF',
  'viseme_TH',
  'viseme_DD',
  'viseme_kk',
  'viseme_CH',
  'viseme_SS',
  'viseme_nn',
  'viseme_RR',
  'viseme_aa',
  'viseme_E',
  'viseme_I',
  'viseme_O',
  'viseme_U',
] as const;
export type StandardVisemeName = (typeof StandardVisemes)[number];

export const Arkit52Blendshapes = [
  'eyeBlinkLeft',
  'eyeBlinkRight',
  'eyeLookDownLeft',
  'eyeLookDownRight',
  'eyeLookInLeft',
  'eyeLookInRight',
  'eyeLookOutLeft',
  'eyeLookOutRight',
  'eyeLookUpLeft',
  'eyeLookUpRight',
  'eyeSquintLeft',
  'eyeSquintRight',
  'eyeWideLeft',
  'eyeWideRight',
  'jawForward',
  'jawLeft',
  'jawRight',
  'jawOpen',
  'mouthClose',
  'mouthFunnel',
  'mouthPucker',
  'mouthLeft',
  'mouthRight',
  'mouthSmileLeft',
  'mouthSmileRight',
  'mouthFrownLeft',
  'mouthFrownRight',
  'mouthDimpleLeft',
  'mouthDimpleRight',
  'mouthStretchLeft',
  'mouthStretchRight',
  'mouthRollLower',
  'mouthRollUpper',
  'mouthShrugLower',
  'mouthShrugUpper',
  'mouthPressLeft',
  'mouthPressRight',
  'mouthLowerDownLeft',
  'mouthLowerDownRight',
  'mouthUpperUpLeft',
  'mouthUpperUpRight',
  'browDownLeft',
  'browDownRight',
  'browInnerUp',
  'browOuterUpLeft',
  'browOuterUpRight',
  'cheekPuff',
  'cheekSquintLeft',
  'cheekSquintRight',
  'noseSneerLeft',
  'noseSneerRight',
  'tongueOut',
] as const;
export type ArkitBlendshapeName = (typeof Arkit52Blendshapes)[number];

const VisemeDriverMap: Readonly<Record<StandardVisemeName, Record<string, number>>> = {
  viseme_sil: { mouthClose: 0.25 },
  viseme_PP: { mouthClose: 0.9, mouthPressLeft: 0.7, mouthPressRight: 0.7 },
  viseme_FF: { mouthRollLower: 0.55, mouthUpperUpLeft: 0.3, mouthUpperUpRight: 0.3, jawOpen: 0.12 },
  viseme_TH: { jawOpen: 0.22, tongueOut: 0.45, mouthStretchLeft: 0.15, mouthStretchRight: 0.15 },
  viseme_DD: { jawOpen: 0.26, mouthUpperUpLeft: 0.2, mouthUpperUpRight: 0.2, tongueOut: 0.15 },
  viseme_kk: { jawOpen: 0.35, mouthLowerDownLeft: 0.25, mouthLowerDownRight: 0.25 },
  viseme_CH: { mouthFunnel: 0.65, jawOpen: 0.2, mouthShrugUpper: 0.3 },
  viseme_SS: { mouthStretchLeft: 0.45, mouthStretchRight: 0.45, jawOpen: 0.14 },
  viseme_nn: { jawOpen: 0.2, mouthClose: 0.2 },
  viseme_RR: { mouthFunnel: 0.45, mouthPucker: 0.35, jawOpen: 0.18 },
  viseme_aa: { jawOpen: 0.85, mouthLowerDownLeft: 0.45, mouthLowerDownRight: 0.45 },
  viseme_E: { jawOpen: 0.42, mouthStretchLeft: 0.55, mouthStretchRight: 0.55 },
  viseme_I: {
    mouthSmileLeft: 0.45,
    mouthSmileRight: 0.45,
    mouthStretchLeft: 0.4,
    mouthStretchRight: 0.4,
    jawOpen: 0.15,
  },
  viseme_O: { jawOpen: 0.55, mouthFunnel: 0.75, mouthPucker: 0.45 },
  viseme_U: { jawOpen: 0.25, mouthPucker: 0.85, mouthFunnel: 0.5 },
};

function categorizeArkit(name: string): ShapeKeyCategory {
  if (name.startsWith('eye')) return 'arkit_eye';
  if (name.startsWith('brow')) return 'arkit_brow';
  if (name.startsWith('jaw')) return 'arkit_jaw';
  if (name.startsWith('mouth') || name === 'tongueOut') return 'arkit_mouth';
  return 'arkit_cheek_nose';
}

function arkitSymmetryPair(name: string): string | undefined {
  if (name.endsWith('Left')) return `${name.slice(0, -4)}Right`;
  if (name.endsWith('Right')) return `${name.slice(0, -5)}Left`;
  return undefined;
}

/** Build the 15 standard viseme controllers and optional 52 ARKit blendshapes. */
export function buildFaceShapeKeys(includeArkit52 = true): {
  visemes: ShapeKeyControllerSpec[];
  arkit_blendshapes: ShapeKeyControllerSpec[];
} {
  const visemes: ShapeKeyControllerSpec[] = StandardVisemes.map((name) => ({
    name,
    category: 'viseme',
    range: [0, 1],
    default_value: 0,
    arkit_driver_weights: { ...VisemeDriverMap[name] },
  }));
  const arkit_blendshapes: ShapeKeyControllerSpec[] = includeArkit52
    ? Arkit52Blendshapes.map((name) => {
        const pair = arkitSymmetryPair(name);
        return {
          name,
          category: categorizeArkit(name),
          range: [0, 1],
          default_value: 0,
          ...(pair ? { symmetry_pair: pair } : {}),
        };
      })
    : [];
  return { visemes, arkit_blendshapes };
}
