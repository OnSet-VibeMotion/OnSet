import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';
import {
  getWaterPreset,
  listWaterPresets,
  sampleUnderwater,
  sampleWaveDisplacement,
  validateWaterCatalog,
  validateWaterPreset,
  WATER_BODY_KINDS,
  WATER_PRESET_IDS,
  WATER_RUNTIME_MODULE,
  type WaterBodyKind,
  type WaterPresetId,
  waterCutawayUniforms,
} from './natural-water-presets';

describe('natural water presets', () => {
  it('validates five sky and water presets across ocean, coast, river, and pool', () => {
    expect(validateWaterCatalog()).toEqual({ valid: true, errors: [] });
    expect(listWaterPresets().map((item) => item.id)).toEqual([...WATER_PRESET_IDS]);
    for (const id of WATER_PRESET_IDS) {
      const preset = getWaterPreset(id);
      expect(Object.keys(preset.bodies).sort()).toEqual([...WATER_BODY_KINDS].sort());
      const cutaway = waterCutawayUniforms(id);
      expect(cutaway.belowRoughness).toBeGreaterThan(cutaway.aboveRoughness);
      expect(cutaway.waterlineSoftness).toBeGreaterThan(0);
      expect(cutaway.fresnelF0).toBeGreaterThan(0);
      for (const body of WATER_BODY_KINDS) {
        const a = sampleWaveDisplacement(id, body, 2.5, -1.25, 0.4);
        const b = sampleWaveDisplacement(id, body, 2.5, -1.25, 0.4);
        expect(a).toEqual(b);
        expect(Math.hypot(...a.normal)).toBeCloseTo(1, 8);
        expect(a.normal[1]).toBeGreaterThan(0);
        expect(a.foam).toBeGreaterThanOrEqual(0);
        expect(a.foam).toBeLessThanOrEqual(1);
        expect(a.displacement[1]).toBe(a.height);
      }
    }
    expect(getWaterPreset('storm').bodies.ocean.amplitude).toBeGreaterThan(
      getWaterPreset('lake').bodies.ocean.amplitude,
    );
    expect(getWaterPreset('atlantic').absorption[0]).toBeGreaterThan(getWaterPreset('tropical').absorption[0]);
    expect(getWaterPreset('sunset').sky.elevationDeg).toBeLessThan(15);
  });

  it('attenuates caustics, god rays, and transmittance with depth', () => {
    const shallow = sampleUnderwater('tropical', 0.5, 1, 2, 0.3);
    const deep = sampleUnderwater('tropical', 6, 1, 2, 0.3);
    expect(deep.transmittance[0]).toBeLessThan(shallow.transmittance[0]);
    expect(deep.transmittance[1]).toBeLessThan(shallow.transmittance[1]);
    expect(deep.transmittance[2]).toBeLessThan(shallow.transmittance[2]);
    expect(deep.causticIntensity).toBeLessThan(shallow.causticIntensity);
    expect(deep.godrayIntensity).toBeLessThan(shallow.godrayIntensity);
    for (const channel of deep.transmittance) {
      expect(channel).toBeGreaterThan(0);
      expect(channel).toBeLessThanOrEqual(1);
    }
    expect(sampleUnderwater('lake', -4).depth).toBe(0);
    expect(validateWaterPreset({ id: 'lake' }).valid).toBe(false);
    expect(() => getWaterPreset('pond' as WaterPresetId)).toThrow(/未知水体预设/);
    expect(() => sampleWaveDisplacement('lake', 'waterfall' as WaterBodyKind, 0, 0, 0)).toThrow(/未知水体/);
  });

  it('matches the cinema runtime helper', async () => {
    const browser = (await import(pathToFileURL(`${assetsBase()}/${WATER_RUNTIME_MODULE}`).href)) as {
      sampleWaveDisplacement: typeof sampleWaveDisplacement;
      sampleUnderwater: typeof sampleUnderwater;
      waterCutawayUniforms: typeof waterCutawayUniforms;
      validateWaterCatalog: () => { valid: boolean };
    };
    expect(browser.validateWaterCatalog().valid).toBe(true);
    for (const id of WATER_PRESET_IDS) {
      expect(browser.waterCutawayUniforms(id)).toEqual(waterCutawayUniforms(id));
      expect(browser.sampleUnderwater(id, 2.5, 0.4, -0.7, 1.2)).toEqual(sampleUnderwater(id, 2.5, 0.4, -0.7, 1.2));
      for (const body of WATER_BODY_KINDS) {
        expect(browser.sampleWaveDisplacement(id, body, 3.25, 1.1, 0.75)).toEqual(
          sampleWaveDisplacement(id, body, 3.25, 1.1, 0.75),
        );
      }
    }
  });
});
