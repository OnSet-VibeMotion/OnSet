import { describe, expect, it } from 'vitest';
import { classifyCadDomain, defaultMaterialSlots, planCadToStage } from './sculta-router';

const KNOWN_THREEJS_PBR_PRESETS = new Set([
  'brushed-metal',
  'anodized-aluminum',
  'matte-ceramic',
  'frosted-glass',
  'warm-wood',
  'concrete',
  'paper-grain',
  'fabric',
  'emissive-accent',
]);

describe('classifyCadDomain', () => {
  it('classifies English and Chinese engineering, cutaway, scientific, and organic subjects', () => {
    expect(classifyCadDomain({ subject: 'Planetary gear reducer assembly' })).toBe('mechanical');
    expect(classifyCadDomain({ subject: '涡轮发动机剖面爆炸图' })).toBe('cutaway');
    expect(classifyCadDomain({ subject: 'Laser interferometer optical lens bench' })).toBe('scientific');
    expect(classifyCadDomain({ subject: 'Expressive character face with cloth hair' })).toBe('organic');
    expect(classifyCadDomain({ subject: 'Generic prop', cutaway: true })).toBe('cutaway');
    expect(classifyCadDomain({ subject: 'Generic prop', precisionMechanical: true })).toBe('mechanical');
    expect(classifyCadDomain({ subject: 'Generic prop', domain: 'product' })).toBe('product');
  });
});

describe('defaultMaterialSlots', () => {
  it('maps every domain slot to an existing OnSet PBR_MATERIAL_PRESETS key', () => {
    for (const domain of [
      'mechanical',
      'cutaway',
      'scientific',
      'architectural',
      'product',
      'organic',
      'general',
    ] as const) {
      const slots = defaultMaterialSlots(domain);
      expect(slots.length).toBeGreaterThan(0);
      for (const slot of slots) {
        expect(KNOWN_THREEJS_PBR_PRESETS.has(slot.threejsPreset)).toBe(true);
      }
    }
  });
});

describe('planCadToStage', () => {
  it('routes precision mechanical cutaway to sculta_glb + threejs_cinema_pbr when sculta is available', () => {
    const plan = planCadToStage({
      subject: 'CNC valve cutaway cross-section',
      glbPath: 'assets/valve.glb',
      scultaAvailable: true,
      blenderAvailable: false,
    });
    expect(plan.kind).toBe('onset-cad-to-stage-plan');
    expect(plan.detectedDomain).toBe('cutaway');
    expect(plan.recommendedSource).toBe('sculta_glb');
    expect(plan.target).toBe('threejs_cinema_pbr');
    expect(plan.fallbackUsed).toBe(false);
    expect(plan.transform.scale).toBe(0.001);
    expect(plan.transform.upAxis).toBe('Y');
    expect(plan.stageModules).toEqual([
      'assets/runtime/stage/cinema-renderer.js',
      'assets/runtime/stage/pbr-materials.js',
    ]);
    expect(plan.snippet).toContain('cinema-renderer.js');
    expect(plan.snippet).toContain('pbr-materials.js');
    expect(plan.fallbackInstructions).toEqual([]);
  });

  it('routes hero product CAD GLB to blender_cycles when blender is available', () => {
    const plan = planCadToStage({
      subject: 'Machined watch case product shot',
      glbPath: 'out/watch.glb',
      units: 'cm',
      scultaAvailable: true,
      blenderAvailable: true,
    });
    expect(plan.detectedDomain).toBe('product');
    expect(plan.recommendedSource).toBe('sculta_glb');
    expect(plan.target).toBe('blender_cycles');
    expect(plan.transform.scale).toBe(0.01);
    expect(plan.transform.upAxis).toBe('Z');
    expect(plan.snippet).toContain('CYCLES');
    expect(plan.snippet).toContain('onset blender render');
  });

  it('honors preferredTarget override even when blenderAvailable is false', () => {
    const plan = planCadToStage({
      subject: 'Gearbox assembly',
      preferredTarget: 'blender_cycles',
      scultaAvailable: true,
      blenderAvailable: false,
    });
    expect(plan.target).toBe('blender_cycles');
    expect(plan.snippet).toContain('bpy.ops.import_scene.gltf');
  });

  it('emits actionable MIT fallback instructions when sculta is unavailable', () => {
    const planNoBlender = planCadToStage({
      subject: 'Hydraulic piston assembly',
      scultaAvailable: false,
      blenderAvailable: false,
    });
    expect(planNoBlender.fallbackUsed).toBe(true);
    expect(planNoBlender.recommendedSource).toBe('threejs_procedural');
    expect(planNoBlender.fallbackInstructions.join('\n')).toContain('wrong-nebula/sculta');

    const planWithBlender = planCadToStage({
      subject: 'Hydraulic piston assembly',
      scultaAvailable: false,
      blenderAvailable: true,
    });
    expect(planWithBlender.fallbackUsed).toBe(true);
    expect(planWithBlender.recommendedSource).toBe('blender_procedural');
    expect(planWithBlender.fallbackInstructions.join('\n')).toContain('onset blender export-glb');
  });

  it('avoids recommending B-rep CAD for organic character subjects', () => {
    const plan = planCadToStage({
      subject: 'Stylized human character with flowing cloth',
      scultaAvailable: true,
      blenderAvailable: true,
    });
    expect(plan.detectedDomain).toBe('organic');
    expect(plan.recommendedSource).toBe('blender_procedural');
    expect(plan.fallbackUsed).toBe(false);
    expect(plan.transform.sourceUnits).toBe('m');
    expect(plan.transform.scale).toBe(1);
  });
});
