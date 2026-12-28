import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFaceGuessManifest,
  buildFaceRigBlueprint,
  buildFaceShapeKeys,
  buildThreeJsFacePreviewDescriptor,
  generateFaceRigBlenderScript,
  inspectFaceVideoClip,
  writeFaceRigArtifacts,
} from './face-rig';
import { Arkit52Blendshapes, StandardVisemes } from './types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-face-rig-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('face-rig pipeline', () => {
  it('validates video clips and rejects missing, empty, unsupported, and duplicate front/side files', () => {
    const dir = makeTempDir();
    const front = path.join(dir, 'front.mp4');
    const side = path.join(dir, 'side.mov');
    fs.writeFileSync(front, 'fake-mp4-data');
    fs.writeFileSync(side, 'fake-mov-data');

    expect(inspectFaceVideoClip(front, 'front').format).toBe('mp4');
    expect(inspectFaceVideoClip(side, 'side').role).toBe('side');
    expect(() => inspectFaceVideoClip(path.join(dir, 'nope.mp4'), 'front')).toThrow(/not found/);
    const empty = path.join(dir, 'empty.mp4');
    fs.writeFileSync(empty, '');
    expect(() => inspectFaceVideoClip(empty, 'front')).toThrow(/empty/);
    const bad = path.join(dir, 'clip.gif');
    fs.writeFileSync(bad, 'gif89a');
    expect(() => inspectFaceVideoClip(bad, 'front')).toThrow(/unsupported/);
    expect(() => buildFaceRigBlueprint({ front_video: front, side_video: front })).toThrow(/distinct/);
  });

  it('produces 15 standard visemes and 52 ARKit blendshapes with valid driver weights and symmetry pairs', () => {
    expect(StandardVisemes).toHaveLength(15);
    expect(Arkit52Blendshapes).toHaveLength(52);
    const { visemes, arkit_blendshapes } = buildFaceShapeKeys(true);
    expect(visemes).toHaveLength(15);
    expect(arkit_blendshapes).toHaveLength(52);

    const arkitNames = new Set(arkit_blendshapes.map((k) => k.name));
    for (const v of visemes) {
      expect(v.arkit_driver_weights).toBeDefined();
      for (const [driver, weight] of Object.entries(v.arkit_driver_weights ?? {})) {
        expect(arkitNames.has(driver), `unknown ARKit driver ${driver} for ${v.name}`).toBe(true);
        expect(weight).toBeGreaterThanOrEqual(0);
        expect(weight).toBeLessThanOrEqual(1);
      }
    }
    const blinkL = arkit_blendshapes.find((k) => k.name === 'eyeBlinkLeft');
    const blinkR = arkit_blendshapes.find((k) => k.name === 'eyeBlinkRight');
    expect(blinkL?.symmetry_pair).toBe('eyeBlinkRight');
    expect(blinkR?.symmetry_pair).toBe('eyeBlinkLeft');
  });

  it('tracks unobserved regions explicitly in guess_manifest and narrows them when side_video is present', () => {
    const frontOnly = buildFaceGuessManifest('host', false);
    const dualView = buildFaceGuessManifest('host', true);
    expect(frontOnly.has_side_video).toBe(false);
    expect(frontOnly.guessed_regions).toHaveLength(10);
    expect(dualView.has_side_video).toBe(true);
    expect(dualView.guessed_regions).toHaveLength(7);
    expect(dualView.observed_regions).toContain('side_profile_nose_depth');
    expect(dualView.observed_regions).toContain('jawline_gonial_angle');
    expect(dualView.observed_regions).toContain('ear_anterior_pinna');
    expect(frontOnly.guessed_regions.every((g) => g.observed === false && g.fallback_strategy.length > 0)).toBe(true);
  });

  it('builds offline Three.js descriptor and deterministic Blender 5.x script and writes requested formats only', () => {
    const dir = makeTempDir();
    const front = path.join(dir, 'anchor.mp4');
    const side = path.join(dir, 'anchor-side.webm');
    fs.writeFileSync(front, 'front-clip');
    fs.writeFileSync(side, 'side-clip');

    const bp = buildFaceRigBlueprint({
      front_video: front,
      side_video: side,
      formats: ['threejs', 'blend'],
    });
    expect(bp.total_shape_keys).toBe(67);
    const preview = buildThreeJsFacePreviewDescriptor(bp.subject_name, bp.visemes, bp.arkit_blendshapes);
    expect(Object.keys(preview.morph_target_dictionary)).toHaveLength(67);
    expect(JSON.stringify(preview)).not.toMatch(/https?:\/\//);

    const scriptA = generateFaceRigBlenderScript(bp);
    const scriptB = generateFaceRigBlenderScript(bp);
    expect(scriptA).toBe(scriptB);
    expect(scriptA).toContain('shape_key_add');
    expect(scriptA).toContain('onset_guess_manifest');
    expect(scriptA).toContain('ONSET_FACE_RIG_JSON:');

    const dualOut = path.join(dir, 'dual');
    const dualPaths = writeFaceRigArtifacts(bp, dualOut);
    expect(fs.existsSync(dualPaths.blueprint_path)).toBe(true);
    expect(fs.existsSync(dualPaths.guess_manifest_path)).toBe(true);
    expect(dualPaths.threejs_preview_path && fs.existsSync(dualPaths.threejs_preview_path)).toBe(true);
    expect(dualPaths.script_path && fs.existsSync(dualPaths.script_path)).toBe(true);

    const threeOnly = buildFaceRigBlueprint({ front_video: front, formats: ['threejs'] });
    const threePaths = writeFaceRigArtifacts(threeOnly, path.join(dir, 'three-only'));
    expect(threePaths.threejs_preview_path && fs.existsSync(threePaths.threejs_preview_path)).toBe(true);
    expect(threePaths.script_path).toBeUndefined();
  });
});
