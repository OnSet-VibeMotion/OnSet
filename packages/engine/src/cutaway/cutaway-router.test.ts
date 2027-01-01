import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';
import { routeCutaway, searchBlenderSpecialists, specialistIndexPath, validateMechanismSpec } from './cutaway-router';

const base = {
  title: 'Gear pump',
  aspectRatio: '16:9',
  parts: [
    { id: 'housing', label: 'Housing', role: 'container', geometryType: 'box', cutawayPlane: { axis: 'x', offset: 0 } },
  ],
};

describe('mechanism spec validation and deterministic backend routing', () => {
  it('keeps primitive scenes in Three.js and routes hard requirements explicitly', () => {
    expect(routeCutaway(base, { blenderAvailable: true })).toMatchObject({ backend: 'threejs', fallbackReason: null });
    expect(routeCutaway({ ...base, requiresCycles: true }, { blenderAvailable: true }).backend).toBe('blender_render');
    expect(routeCutaway({ ...base, requiresCadPrecision: true }, { blenderAvailable: false })).toMatchObject({
      backend: 'procedural_cad',
      fallbackReason: null,
    });
    expect(routeCutaway({ ...base, hasExternalGlb: true }, { blenderAvailable: false }).backend).toBe('external_asset');
  });

  it('uses Blender for organic authoring and explains both unavailable-Blender fallbacks', () => {
    const organic = { ...base, parts: [{ ...base.parts[0]!, geometryType: 'organic' }] };
    expect(routeCutaway(organic, { blenderAvailable: true }).backend).toBe('blender_glb');
    const glbFallback = routeCutaway(organic, { blenderAvailable: false });
    expect(glbFallback.backend).toBe('threejs');
    expect(glbFallback.fallbackReason).toContain('Blender unavailable');
    const cyclesFallback = routeCutaway({ ...base, requiresCycles: true }, { blenderAvailable: false });
    expect(cyclesFallback.backend).toBe('threejs');
    expect(cyclesFallback.fallbackReason).toContain('Cycles rendering');
  });

  it('rejects duplicate ids, invalid planes, bad anchors, and non-boolean capabilities', () => {
    expect(() => validateMechanismSpec({ ...base, parts: [base.parts[0], base.parts[0]] })).toThrow('duplicate');
    expect(() => validateMechanismSpec({ ...base, aspectRatio: '0:9' })).toThrow('aspectRatio');
    expect(() =>
      validateMechanismSpec({
        ...base,
        parts: [{ ...base.parts[0]!, cutawayPlane: [0, 0, 0, 1] }],
      }),
    ).toThrow('non-zero');
    expect(() => validateMechanismSpec({ ...base, parts: [{ ...base.parts[0]!, anchorWorld: [0, 1] }] })).toThrow(
      '3 components',
    );
    expect(() => routeCutaway(base, { blenderAvailable: null as unknown as boolean })).toThrow('boolean');
  });

  it('rejects array lookalikes for axis, keep, and animationAxes enums', () => {
    const withPlane = (cutawayPlane: unknown) => ({
      ...base,
      parts: [{ ...base.parts[0]!, cutawayPlane }],
    });
    expect(() => validateMechanismSpec(withPlane({ axis: ['x'], offset: 0 }))).toThrow('axis');
    expect(() => validateMechanismSpec(withPlane({ axis: 'x', keep: ['positive'] }))).toThrow('keep');
    expect(() => validateMechanismSpec({ ...base, animationAxes: [['x']] })).toThrow('animationAxes');
    const valid = { ...base, animationAxes: ['x'] };
    expect(validateMechanismSpec(valid)).toBe(valid);
  });
});

describe('on-demand specialist index and clean-room notices', () => {
  it('ships eleven complete, existing guides outside the original four-guide manifest', () => {
    const results = searchBlenderSpecialists();
    expect(results).toHaveLength(11);
    expect(new Set(results.map((entry) => entry.id)).size).toBe(11);
    const plugin = path.dirname(specialistIndexPath());
    for (const entry of results) {
      expect(entry.file).toMatch(/^specialists\/[a-z0-9-]+\.md$/);
      expect(fs.statSync(path.join(plugin, entry.file)).size).toBeGreaterThan(1000);
      for (const key of ['title', 'summary', 'whenToUse']) expect(entry[key as keyof typeof entry]).toBeTruthy();
    }
    expect(fs.readdirSync(path.join(plugin, 'guides')).filter((file) => file.endsWith('.md'))).toHaveLength(4);
  });

  it('retrieves only relevant metadata with deterministic ranked results', () => {
    expect(searchBlenderSpecialists('anisotropic').map((entry) => entry.id)).toEqual(['realistic-product-shaders']);
    expect(searchBlenderSpecialists('85mm')[0]?.id).toBe('camera-lens-blocking');
    expect(searchBlenderSpecialists('god-rays')[0]?.id).toBe('cinema-three-point-volumetric');
    expect(searchBlenderSpecialists('quad-mesh')[0]?.id).toBe('quad-mesh-character');
    expect(searchBlenderSpecialists('vrm')[0]?.id).toBe('vrm-avatar-pipeline');
    expect(searchBlenderSpecialists('no-such-recipe')).toEqual([]);
    expect(searchBlenderSpecialists('wrist')[0]).not.toHaveProperty('content');
  });

  it('credits every clean-room reference and retains the single-runtime promise', () => {
    const notices = fs.readFileSync(
      path.join(assetsBase(), 'assets', 'plugins', 'blender-3d-styles', 'THIRD_PARTY_NOTICES.md'),
      'utf8',
    );
    for (const name of [
      'arjun988/blender-skills',
      'mromidev/claude-blender-skills',
      'remi-kailli/blender-procedural-animation-skill',
      'cyfcyfff/3d-cutaway-explainer',
      'Sandflow-ai/sand3d',
      'viettranx/3dviz-pro-max',
    ])
      expect(notices).toContain(name);
    expect(notices).toContain('Apache License 2.0');
    expect(notices).toContain('no Three.js bundle');
  });
});

describe('Blender 5.x specialist recipe regressions', () => {
  function specialist(name: string): string {
    return fs.readFileSync(path.join(path.dirname(specialistIndexPath()), 'specialists', `${name}.md`), 'utf8');
  }

  it('uses Glare menu sockets and current display names throughout the compositor recipe', () => {
    const source = specialist('compositor-film-grade');
    expect(source).toContain("glare.inputs['Type'].default_value = 'Fog Glow'");
    expect(source).toContain("glare.inputs['Quality'].default_value = 'High'");
    expect(source).toContain("glare.inputs['Threshold'].default_value = 1.6");
    expect(source).toContain("glare.inputs['Strength'].default_value = 0.06");
    expect(source).not.toMatch(/glare\.(?:glare_type|quality)\b/);
    expect(source).not.toContain('FOG_GLOW');
  });

  it('keeps bar bases fixed, applies point-domain height to instance scale, and connects line edges', () => {
    const source = specialist('geometry-nodes-dataviz');
    expect(source).toContain('edges = [(i, i + 1) for i in range(len(values) - 1)]');
    expect(source).toContain('mesh.from_pydata(points, edges, [])');
    expect(source).toContain('Instance on Points → Scale');
    expect(source).toContain('Translation Z = 0.5');
    expect(source).toContain('do not offset the instance points by `h`');
    expect(source).not.toContain('Set Position → Offset');
  });

  it('uses the Blender 5.x Line Art modifier and stroke properties', () => {
    const source = specialist('grease-pencil-hybrid');
    expect(source).toContain("bpy.data.grease_pencils.new('EditorialInk')");
    expect(source).toContain("gp.modifiers.new('Hero contours', 'LINEART')");
    expect(source).toContain('line.radius = 0.0025');
    expect(source).toContain('line.use_contour = True');
    expect(source).not.toMatch(/GREASE_PENCIL_LINEART|grease_pencils_v3|line\.(?:thickness|use_silhouette)/);
  });

  it('saves the blend after baking the internal particle cache', () => {
    const source = specialist('particles-fluids-fx');
    expect(source.indexOf('bpy.ops.ptcache.bake(bake=True)')).toBeLessThan(
      source.lastIndexOf('bpy.ops.wm.save_mainfile()'),
    );
    expect(source).not.toContain('cache.filepath =');
    expect(source).toContain('save it again immediately after baking');
  });

  it('uses the Blender 5.x Anisotropic Principled socket in code and prose', () => {
    const source = specialist('realistic-product-shaders');
    expect(source).toContain("put('Anisotropic', 0.65)");
    expect(source).toContain('Anisotropic `0.65`');
    expect(source).not.toContain('Anisotropic IOR Level');
  });
});
