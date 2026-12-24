import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetsBase } from '../assets';
import { encodePngRgb } from '../mediaprobe';
import { sceneKitPrompt } from '../scene/skills_prompts';
import { analyzeLookdevAAA } from './lookdev-aaa-rules';
import { probeLookdevSession } from './lookdev-probe';
import { lookdevBrowserAudit } from './lookdev-probe-browser';
import type { LookdevAAABrowserTelemetry } from './lookdev-probe-types';

const globals = globalThis as { __ONSET_STAGE__?: unknown; __ONSET_CINEMA_STAGE__?: unknown };
const previousStage = globals.__ONSET_STAGE__;
const previousCinema = globals.__ONSET_CINEMA_STAGE__;
const healthy = { contrast_spread: 140, crushed_black_ratio: 0.01, blown_highlight_ratio: 0.01 };

afterEach(() => {
  vi.restoreAllMocks();
  if (previousStage === undefined) delete globals.__ONSET_STAGE__;
  else globals.__ONSET_STAGE__ = previousStage;
  if (previousCinema === undefined) delete globals.__ONSET_CINEMA_STAGE__;
  else globals.__ONSET_CINEMA_STAGE__ = previousCinema;
});

async function loadThree() {
  // biome-ignore lint/suspicious/noExplicitAny: untyped vendored THREE
  return (await import(pathToFileURL(`${assetsBase()}/assets/runtime/three/three.module.js`).href)) as any;
}

function renderer(toneMapping: number, shadows: boolean) {
  return {
    toneMapping,
    toneMappingExposure: 1.1,
    shadowMap: { enabled: shadows },
    getContext: () => ({ finish: () => {}, getError: () => 0 }),
  };
}

describe('AAA lookdev browser telemetry and rules', () => {
  it('fails a bare plastic scene with exact actionable diagnostics', async () => {
    const THREE = await loadThree();
    const scene = new THREE.Scene();
    const geometry = new THREE.BoxGeometry(2, 2, 2);
    for (const name of ['hero', 'pedestal']) {
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: '#b0b0b0', roughness: 0.5 }));
      mesh.name = name;
      scene.add(mesh);
    }
    scene.add(
      new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: '#333333' })),
      new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color: '#333333' })),
      new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({ color: '#333333' })),
    );
    globals.__ONSET_CINEMA_STAGE__ = { preset: 'neon-noir', exposure: 1.1 };
    globals.__ONSET_STAGE__ = { scene, renderer: renderer(THREE.NoToneMapping, false) };

    const audit = lookdevBrowserAudit() as LookdevAAABrowserTelemetry;
    expect(audit.pbrMeshCount).toBe(2);
    expect(audit.pbrDetailCoverage).toBe(0);
    expect(audit.barePlasticMeshes).toEqual(['hero', 'pedestal']);
    expect(audit.hasEnvironmentIBL).toBe(false);
    expect(audit.cinemaStage).toEqual({ preset: 'neon-noir', exposure: 1.1 });
    const aaa = analyzeLookdevAAA(audit, healthy, true);
    expect(aaa.ok).toBe(false);
    expect(aaa.diagnostics.map((item) => item.code)).toEqual([
      'missing_ibl_environment',
      'flat_tone_mapping',
      'bare_plastic_materials',
      'missing_contact_shadow',
    ]);
    expect(aaa.diagnostics.every((item) => item.severity === 'error')).toBe(true);
    expect(aaa.diagnostics[2]?.meshes).toEqual(['hero', 'pedestal']);
    expect(aaa.diagnostics[2]?.repair).toContain('createPBRMaterial');
    expect(aaa.diagnostics[2]?.repair).toContain('enforceScenePBR(scene)');
  });

  it('passes an AAA scene and excludes intentional helper, wireframe, and emissive-only meshes', async () => {
    const THREE = await loadThree();
    const scene = new THREE.Scene();
    scene.environment = new THREE.Texture();
    scene.environmentIntensity = 0.85;
    scene.userData.onsetCinemaStage = { preset: 'studio-softbox', ibl: true };
    const geometry = new THREE.BoxGeometry(2, 2, 2);
    const hero = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ roughness: 0.4 }));
    hero.name = 'beveled-hero';
    hero.material.normalMap = new THREE.Texture();
    hero.material.roughnessMap = new THREE.Texture();
    const physical = new THREE.Mesh(geometry, new THREE.MeshPhysicalMaterial());
    physical.name = 'frosted-detail';
    physical.material.bumpMap = new THREE.Texture();
    const contact = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    contact.name = 'contact-shadow';
    contact.userData.onsetContactShadow = true;
    const wireframe = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ wireframe: true }));
    const emissive = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff }));
    const helper = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    helper.userData.onsetSkipPBR = true;
    scene.add(hero, physical, contact, wireframe, emissive, helper);
    globals.__ONSET_STAGE__ = { scene, renderer: renderer(THREE.AgXToneMapping, true) };

    const audit = lookdevBrowserAudit() as LookdevAAABrowserTelemetry;
    expect(audit.pbrMeshCount).toBe(2);
    expect(audit.pbrDetailCoverage).toBe(1);
    expect(audit.barePlasticMeshes).toEqual([]);
    expect(audit.environmentIntensity).toBe(0.85);
    expect(audit.toneMappingExposure).toBe(1.1);
    expect(audit.shadowMapEnabled).toBe(true);
    expect(audit.contactShadowDetected).toBe(true);
    expect(audit.cinemaStage).toEqual({ preset: 'studio-softbox', ibl: true });
    const aaa = analyzeLookdevAAA(audit, healthy, true);
    expect(aaa).toMatchObject({
      applicable: true,
      ok: true,
      hasEnvironmentIBL: true,
      toneMapping: 'AgXToneMapping',
      pbrDetailCoverage: 1,
      diagnostics: [],
    });
  });

  it('reports exposure as advisory outside enforcement and ignores non-3D scenes', () => {
    const raw = { found: true, meshCount: 1, toneMapping: 'AgXToneMapping', shadowMapEnabled: true };
    const aaa = analyzeLookdevAAA(
      raw,
      { contrast_spread: 35, crushed_black_ratio: 0.5, blown_highlight_ratio: 0.2 },
      false,
    );
    expect(aaa.diagnostics.map((item) => item.code)).toEqual(['washed_out_or_crushed_exposure']);
    expect(aaa.diagnostics[0]?.severity).toBe('warn');
    expect(analyzeLookdevAAA({ found: false }, { ...healthy, contrast_spread: 0 }, true).diagnostics).toEqual([]);
  });
});

describe('AAA probe opt-in and art-direction contract', () => {
  it('preserves the legacy pass result by default and combines the AAA gate only on opt-in', async () => {
    const rgb = new Uint8Array(2 * 2 * 3).fill(128);
    const png = encodePngRgb({ width: 2, height: 2, rgb });
    const raw = {
      found: true,
      meshes: [],
      meshCount: 1,
      hasEnvironmentIBL: false,
      toneMapping: 0,
      pbrMeshCount: 1,
      pbrDetailCoverage: 0,
      barePlasticMeshes: ['hero'],
    };
    const session = {
      entry: 'index.html',
      fps: 30,
      captureScreenshot: vi.fn(async () => png),
      evaluate: vi.fn(async (expression: string) => ({
        value: expression.includes('lookdevBrowserAudit') ? raw : true,
        errors: [],
      })),
    };
    const legacy = await probeLookdevSession({ sceneDir: '/tmp/scene' }, session as never);
    const gated = await probeLookdevSession({ sceneDir: '/tmp/scene', aaa: true }, session as never);
    expect(legacy.ok).toBe(true);
    expect(legacy.aaaLookdev.ok).toBe(false);
    expect(legacy.aaaLookdev.diagnostics.every((item) => item.severity === 'warn')).toBe(true);
    expect(legacy.warnings.join('\n')).not.toContain('missing_ibl_environment');
    expect(gated.ok).toBe(false);
    expect(gated.aaaLookdev.diagnostics.every((item) => item.severity === 'error')).toBe(true);
  });

  it('ships the complete Cinema Stage prompt contract without growing the CLI skill', () => {
    const root = assetsBase();
    const guide = fs.readFileSync(path.join(root, 'assets/shared/.agents/skills/scene-kit/3d-lookdev.md'), 'utf8');
    for (const preset of [
      'studio-softbox',
      'golden-hour',
      'blue-hour',
      'overcast-diffused',
      'dramatic-rim',
      'museum-gallery',
      'neon-noir',
      'brushed-metal',
      'anodized-aluminum',
      'matte-ceramic',
      'frosted-glass',
      'warm-wood',
      'concrete',
      'paper-grain',
      'fabric',
      'emissive-accent',
    ])
      expect(guide).toContain(preset);
    for (const contract of [
      'createCinemaStage',
      'applyIBLStudio',
      'createPBRMaterial',
      'enforceScenePBR',
      'Grounded Stage / Environment',
      'Beveled Hero Subject',
      'Midground Scale Props & Secondary Details',
      'Background Atmospheric Depth',
      'AgXToneMapping',
      'ACESFilmicToneMapping',
      'threshold >= 1.0',
      'strength <= 0.35',
      '180° shutter `--motion-blur`',
      '禁止实时 TAA',
      'onset review lookdev --aaa',
    ])
      expect(guide).toContain(contract);
    for (const dir of ['', '/tmp/skills']) {
      const prompt = sceneKitPrompt(dir, true, true, true);
      expect(prompt).toContain('3d-lookdev.md');
      expect(prompt).toContain('onset review lookdev --aaa');
    }
    const cliLines = fs.readFileSync(path.join(root, 'skills/onset-cli/SKILL.md'), 'utf8').split('\n').length;
    expect(cliLines).toBeLessThan(200);
  });
});
