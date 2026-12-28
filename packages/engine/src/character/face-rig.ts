/**
 * Talking-head video -> 3D face rig blueprint (15 visemes + 52 ARKit Shape Keys),
 * explicit guess_manifest for occluded/unobserved regions, and offline Three.js preview descriptor.
 * Inspired by MIT face-3d-skill; no upstream code or assets are copied.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { generateFaceRigBlenderScript } from './face-rig-script';
import { buildFaceShapeKeys } from './shape-keys';
import {
  type FaceRigBlueprint,
  type FaceRigExportFormat,
  FaceRigExportFormats,
  type FaceRigInput,
  type FaceVideoClipRef,
  type GuessManifest,
  type GuessManifestEntry,
  type ShapeKeyControllerSpec,
  type ThreeJsFacePreviewDescriptor,
} from './types';

export { buildFaceShapeKeys, generateFaceRigBlenderScript };

const SupportedVideoExts = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi']);
const FormatSet = new Set<string>(FaceRigExportFormats);
const DefaultBlenderTarget = '5.0';

export function isFaceRigExportFormat(value: string): value is FaceRigExportFormat {
  return FormatSet.has(value);
}

function canonicalExistingPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** Validate a talking-head reference video input file without requiring FFmpeg or Blender. */
export function inspectFaceVideoClip(videoPath: string, role: 'front' | 'side'): FaceVideoClipRef {
  const trimmed = videoPath.trim();
  if (!trimmed) throw new Error(`${role} video path is required`);
  const resolved = path.resolve(trimmed);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`${role} video not found or not a file: ${resolved}`);
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!SupportedVideoExts.has(ext)) {
    throw new Error(
      `unsupported ${role} video format "${ext || '(none)'}" (expected ${[...SupportedVideoExts].join(', ')})`,
    );
  }
  const size = fs.statSync(resolved).size;
  if (size <= 0) throw new Error(`${role} video is empty: ${resolved}`);
  return { role, path: resolved, format: ext.slice(1), bytes: size };
}

/** Build explicit guess_manifest documenting observed vs unobserved/occluded head regions. */
export function buildFaceGuessManifest(subjectName: string, hasSideVideo: boolean): GuessManifest {
  const observed = [
    'frontal_face_skin',
    'eyes_and_eyelids',
    'eyebrows',
    'nose_bridge_and_tip',
    'lips_and_philtrum',
    'chin_and_anterior_jaw',
    'anterior_neck',
    ...(hasSideVideo ? ['side_profile_nose_depth', 'jawline_gonial_angle', 'ear_anterior_pinna'] : []),
  ];
  const guessed: GuessManifestEntry[] = [
    {
      region: 'back_of_head_cranium',
      observed: false,
      confidence: 'template_fallback',
      reason: 'Front/side phone clips never capture the posterior cranium or occiput.',
      fallback_strategy: 'Smooth parametric cranial dome matched to forehead width and crown height.',
      mitigation_hint: 'Cover with hair geometry or add a rear reference clip before extreme 180-degree turns.',
    },
    {
      region: 'rear_neck_nape',
      observed: false,
      confidence: 'template_fallback',
      reason: 'Nape and posterior trapezius junction are occluded in talking-head framing.',
      fallback_strategy: 'Cylindrical neck taper blended into anterior sternocleidomastoid contour.',
      mitigation_hint: 'Avoid prolonged back-view close-ups without a rear capture or collar mesh.',
    },
    {
      region: 'ear_back_helix',
      observed: false,
      confidence: 'inferred_low',
      reason: 'Posterior auricular crease and helix back are self-occluded even with a side video.',
      fallback_strategy: 'Mirrored parametric ear backing shell with soft ambient occlusion.',
      mitigation_hint: 'Provide a three-quarter rear still if filming tight ear-level orbits.',
    },
    {
      region: 'inner_oral_cavity_palate',
      observed: false,
      confidence: 'template_fallback',
      reason: 'Mouth interior and hard palate remain shadowed during ordinary speech capture.',
      fallback_strategy: 'Recessed dark oral cavity shell with muted roughness to avoid light leaks.',
      mitigation_hint: 'Adjust cavity depth manually only for wide yelling or singing close-ups.',
    },
    {
      region: 'tongue_interior',
      observed: false,
      confidence: 'inferred_low',
      reason: 'Only brief anterior tongue tip glimpses occur in TH/DD speech.',
      fallback_strategy: 'Standard parametric tongue mesh driven by tongueOut and jawOpen keys.',
      mitigation_hint: 'Review TH/RR viseme frames during lip-sync QA.',
    },
    {
      region: 'upper_lower_teeth_occlusion',
      observed: false,
      confidence: 'inferred_medium',
      reason: 'Full dental arch width and molar occlusion are mostly hidden behind lips.',
      fallback_strategy: 'Aligned parametric upper/lower dental strips anchored to skull and jaw bones.',
      mitigation_hint: 'Tune vertical tooth offset in Blender if smile shots reveal excessive gum.',
    },
    {
      region: 'eyeball_posterior_sclera',
      observed: false,
      confidence: 'template_fallback',
      reason: 'Only anterior cornea/iris/sclera sector is visible between eyelids.',
      fallback_strategy: 'Full 12mm-radius sphere sharing inferred cornea center for clean eye rotation.',
      mitigation_hint: 'Verify eyeLookIn/Out extremes do not expose sclera seam.',
    },
  ];
  if (!hasSideVideo) {
    guessed.push(
      {
        region: 'side_profile_nose_depth',
        observed: false,
        confidence: 'inferred_medium',
        reason: 'No side profile video was supplied; z-depth is estimated from shading cues only.',
        fallback_strategy: 'Canonical adult nose bridge projection scaled to interpupillary distance.',
        mitigation_hint: 'Pass --side-video with a 90-degree profile clip to lock nose depth.',
      },
      {
        region: 'jawline_gonial_angle',
        observed: false,
        confidence: 'inferred_low',
        reason: 'Lateral jaw curvature and ramus height are foreshortened in frontal framing.',
        fallback_strategy: 'Smooth symmetric jawline spline interpolated from chin width to ear plane.',
        mitigation_hint: 'Pass --side-video to refine cheek-to-jaw transition.',
      },
      {
        region: 'ear_anterior_pinna',
        observed: false,
        confidence: 'template_fallback',
        reason: 'Anterior ear relief is occluded or heavily foreshortened from dead-front camera.',
        fallback_strategy: 'Template low-poly auricle attached at eye-to-nose vertical band.',
        mitigation_hint: 'Pass --side-video to capture exact ear size and angle.',
      },
    );
  }
  return {
    schema: 1,
    subject_name: subjectName,
    has_side_video: hasSideVideo,
    observed_regions: observed,
    guessed_regions: guessed,
  };
}

/** Build an offline Three.js interactive preview descriptor (zero remote URLs). */
export function buildThreeJsFacePreviewDescriptor(
  subjectName: string,
  visemes: readonly ShapeKeyControllerSpec[],
  arkit: readonly ShapeKeyControllerSpec[],
): ThreeJsFacePreviewDescriptor {
  const morphDict: Record<string, number> = {};
  let index = 0;
  for (const key of [...arkit, ...visemes]) morphDict[key.name] = index++;
  const visemeMap: Record<string, Record<string, number>> = {};
  for (const v of visemes) visemeMap[v.name] = { ...(v.arkit_driver_weights ?? {}) };
  return {
    schema: 1,
    runtime: 'threejs-offline',
    asset_glb: `${subjectName}-face-rig.glb`,
    mesh_name: `${subjectName}_head_mesh`,
    morph_target_dictionary: morphDict,
    viseme_map: visemeMap,
    default_camera: { position: [0, 0.04, 0.62], target: [0, 0.02, 0], fov_deg: 32 },
    lighting_preset: 'three-point-portrait',
    controls: { orbit: true, viseme_tester: true, arkit_sliders: arkit.length > 0 },
  };
}

function sanitizeSubject(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'face-subject'
  );
}

/** Build the complete talking-head 3D face rig blueprint from 1 or 2 phone videos. */
export function buildFaceRigBlueprint(input: FaceRigInput): FaceRigBlueprint {
  const frontClip = inspectFaceVideoClip(input.front_video, 'front');
  const clips: FaceVideoClipRef[] = [frontClip];
  if (input.side_video && input.side_video.trim() !== '') {
    const sideClip = inspectFaceVideoClip(input.side_video, 'side');
    if (canonicalExistingPath(sideClip.path) === canonicalExistingPath(frontClip.path)) {
      throw new Error('side_video must be a distinct file from front_video');
    }
    clips.push(sideClip);
  }
  const formats: FaceRigExportFormat[] =
    input.formats && input.formats.length > 0 ? [...input.formats] : [...FaceRigExportFormats];
  for (const fmt of formats) {
    if (!isFaceRigExportFormat(fmt)) {
      throw new Error(
        `unsupported face rig export format "${String(fmt)}" (expected: ${FaceRigExportFormats.join(', ')})`,
      );
    }
  }
  const rawName = input.subject_name?.trim() || path.basename(frontClip.path, path.extname(frontClip.path));
  const subjectName = sanitizeSubject(rawName);
  const { visemes, arkit_blendshapes } = buildFaceShapeKeys(input.include_arkit52 !== false);
  const guessManifest = buildFaceGuessManifest(subjectName, clips.length > 1);
  return {
    schema: 1,
    pipeline: 'video-to-face-rig',
    blender_target: input.blender_version?.trim() || DefaultBlenderTarget,
    subject_name: subjectName,
    clips,
    formats,
    visemes,
    arkit_blendshapes,
    total_shape_keys: visemes.length + arkit_blendshapes.length,
    guess_manifest: guessManifest,
    exports: {
      ...(formats.includes('threejs')
        ? { threejs: buildThreeJsFacePreviewDescriptor(subjectName, visemes, arkit_blendshapes) }
        : {}),
      ...(formats.includes('blend')
        ? {
            blend: {
              script_file: 'build_face_rig.py',
              output_blend: `${subjectName}-face-rig.blend`,
              output_glb: `${subjectName}-face-rig.glb`,
            },
          }
        : {}),
    },
  };
}

export interface FaceRigArtifactPaths {
  blueprint_path: string;
  guess_manifest_path: string;
  threejs_preview_path?: string;
  script_path?: string;
}

/** Write face rig blueprint, guess_manifest, optional Three.js descriptor, and Blender script atomically. */
export function writeFaceRigArtifacts(bp: FaceRigBlueprint, outDir: string): FaceRigArtifactPaths {
  const dir = path.resolve(outDir);
  const blueprint_path = path.join(dir, 'face-rig.blueprint.json');
  const guess_manifest_path = path.join(dir, 'guess_manifest.json');
  atomicWrite(blueprint_path, marshalIndent(bp) + '\n');
  atomicWrite(guess_manifest_path, marshalIndent(bp.guess_manifest) + '\n');
  let threejs_preview_path: string | undefined;
  let script_path: string | undefined;
  if (bp.exports.threejs) {
    threejs_preview_path = path.join(dir, 'threejs-preview.json');
    atomicWrite(threejs_preview_path, marshalIndent(bp.exports.threejs) + '\n');
  }
  if (bp.exports.blend) {
    script_path = path.join(dir, bp.exports.blend.script_file);
    atomicWrite(script_path, generateFaceRigBlenderScript(bp));
  }
  return {
    blueprint_path,
    guess_manifest_path,
    ...(threejs_preview_path ? { threejs_preview_path } : {}),
    ...(script_path ? { script_path } : {}),
  };
}
