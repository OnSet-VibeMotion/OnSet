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
});

describe('on-demand specialist index and clean-room notices', () => {
  it('ships exactly eight complete, existing guides outside the original four-guide manifest', () => {
    const results = searchBlenderSpecialists();
    expect(results).toHaveLength(8);
    expect(new Set(results.map((entry) => entry.id)).size).toBe(8);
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
