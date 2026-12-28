import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HumanoidBoneNames } from '../motion';
import {
  buildCharacterQaManifest,
  buildCharacterRigBlueprint,
  buildHumanoidRigBones,
  DefaultStyleProportions,
  generateCharacterRigBlenderScript,
  inspectConceptImage,
  resolveProportions,
  validateHumanoidRig,
  writeCharacterRigArtifacts,
} from './image-to-rig';
import { CharacterExportTargets, CharacterQaViews, CharacterStyles } from './types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-char-rig-'));
  tempDirs.push(dir);
  return dir;
}

function makeMinimalPng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33);
  buf.writeUInt32BE(0x89504e47, 0);
  buf.writeUInt32BE(0x0d0a1a0a, 4);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 4, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('image-to-rig pipeline', () => {
  it('probes PNG header dimensions and rejects missing, empty, or unsupported inputs', () => {
    const dir = makeTempDir();
    const pngPath = path.join(dir, 'hero.png');
    fs.writeFileSync(pngPath, makeMinimalPng(1024, 1536));
    const info = inspectConceptImage(pngPath);
    expect(info.format).toBe('png');
    expect(info.width_px).toBe(1024);
    expect(info.height_px).toBe(1536);
    expect(info.bytes).toBe(33);

    expect(() => inspectConceptImage(path.join(dir, 'missing.png'))).toThrow(/not found/);
    const emptyPath = path.join(dir, 'empty.png');
    fs.writeFileSync(emptyPath, '');
    expect(() => inspectConceptImage(emptyPath)).toThrow(/empty/);
    const badPath = path.join(dir, 'notes.txt');
    fs.writeFileSync(badPath, 'not an image');
    expect(() => inspectConceptImage(badPath)).toThrow(/unsupported/);
    expect(() => resolveProportions('stylized', { height_m: 9.0 })).toThrow(/proportion/);
  });

  it('builds symmetric 21-bone blueprints, cloth anchors, and 4-view/5-pose QA manifests for all styles', () => {
    const dir = makeTempDir();
    const pngPath = path.join(dir, 'Mascot Concept.png');
    fs.writeFileSync(pngPath, makeMinimalPng(800, 1200));

    for (const style of CharacterStyles) {
      const bp = buildCharacterRigBlueprint({ image_path: pngPath, style });
      expect(bp.schema).toBe(1);
      expect(bp.style).toBe(style);
      expect(bp.character_name).toBe('mascot-concept');
      expect(bp.bones.map((b) => b.name)).toEqual([...HumanoidBoneNames]);
      expect(bp.cloth_anchors.map((c) => c.group_name)).toEqual(['cloth_pin_cape', 'cloth_pin_skirt']);
      expect(bp.cloth_anchors.every((c) => c.pin_threshold === 0.75)).toBe(true);
      expect(bp.qa_views).toEqual([...CharacterQaViews]);
      expect(bp.exports.map((e) => e.target)).toEqual([...CharacterExportTargets]);

      const report = validateHumanoidRig({ bones: bp.bones });
      expect(report.ok, report.issues.join('; ')).toBe(true);
      expect(report.missing_bones).toEqual([]);
      expect(report.zero_length_bones).toEqual([]);
      expect(report.asymmetry_issues).toEqual([]);

      const qa = buildCharacterQaManifest(bp);
      expect(qa.four_views.map((v) => v.view)).toEqual(['front', 'back', 'left', 'right']);
      expect(qa.action_poses).toHaveLength(5);
      expect(qa.action_poses.map((p) => p.id)).toContain('arm-raise-135');
      expect(qa.action_poses.map((p) => p.id)).toContain('deep-squat');
    }
  });

  it('validates Mixamo/VRM/Rigify aliases and flags missing, zero-length, unweighted, unnormalized, >4 influence, and asymmetry errors', () => {
    const baseBones = buildHumanoidRigBones(DefaultStyleProportions.stylized);
    const aliasedBones = baseBones.map((b) => ({
      name: b.name === 'Hips' ? 'pelvis' : b.name === 'LeftUpperArm' ? 'mixamorig:LeftUpperArm' : b.name,
      parent: b.parent,
      head: b.head,
      tail: b.tail,
    }));
    const okAlias = validateHumanoidRig({
      bones: aliasedBones,
      vertex_weights: [
        [
          { bone: 'pelvis', weight: 0.6 },
          { bone: 'spine', weight: 0.4 },
        ],
      ],
    });
    expect(okAlias.ok, okAlias.issues.join('; ')).toBe(true);
    expect(okAlias.canonical_mapped.pelvis).toBe('Hips');
    expect(okAlias.canonical_mapped['mixamorig:LeftUpperArm']).toBe('LeftUpperArm');

    const brokenBones = baseBones
      .filter((b) => b.name !== 'RightToe')
      .map((b) =>
        b.name === 'Neck'
          ? { ...b, tail: [...b.head] as [number, number, number] }
          : b.name === 'LeftHand'
            ? { ...b, tail: [b.tail[0] + 0.05, b.tail[1], b.tail[2]] as [number, number, number] }
            : b,
      );
    const bad = validateHumanoidRig({
      bones: brokenBones,
      vertex_weights: [
        [],
        [{ bone: 'Spine', weight: 0.5 }],
        [
          { bone: 'Hips', weight: 0.2 },
          { bone: 'Spine', weight: 0.2 },
          { bone: 'Chest', weight: 0.2 },
          { bone: 'Neck', weight: 0.2 },
          { bone: 'Head', weight: 0.2 },
        ],
        [{ bone: 'TailExtra', weight: 1 }],
      ],
    });
    expect(bad.ok).toBe(false);
    expect(bad.missing_bones).toContain('RightToe');
    expect(bad.zero_length_bones).toContain('Neck');
    expect(bad.asymmetry_issues.some((s) => s.includes('LeftHand/RightHand'))).toBe(true);
    expect(bad.unweighted_vertices).toBe(1);
    expect(bad.unnormalized_vertices).toBe(1);
    expect(bad.over_influenced_vertices).toBe(1);
    expect(bad.unknown_weight_bones).toEqual(['TailExtra']);
  });

  it('generates deterministic Blender 5.x scripts and writes all rig artifacts cleanly', () => {
    const dir = makeTempDir();
    const outDir = path.join(dir, 'rig-out');
    const pngPath = path.join(dir, 'runner.png');
    fs.writeFileSync(pngPath, makeMinimalPng(512, 768));

    const bp = buildCharacterRigBlueprint({ image_path: pngPath, style: 'anime', export_targets: ['glb', 'blend'] });
    const scriptA = generateCharacterRigBlenderScript(bp);
    const scriptB = generateCharacterRigBlenderScript(bp);
    expect(scriptA).toBe(scriptB);
    expect(scriptA).toContain('bpy.ops.export_scene.gltf');
    expect(scriptA).toContain('cloth_pin_cape');
    expect(scriptA).toContain('ONSET_CHARACTER_RIG_JSON:');

    const written = writeCharacterRigArtifacts(bp, outDir);
    expect(fs.existsSync(written.blueprint_path)).toBe(true);
    expect(fs.existsSync(written.qa_manifest_path)).toBe(true);
    expect(fs.existsSync(written.validation_path)).toBe(true);
    expect(fs.existsSync(written.script_path)).toBe(true);
    expect(written.validation.ok).toBe(true);
  });
});
