import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMPACT_PBR_CHANNELS,
  classifyPbrByteBudget,
  compactPbrDigest,
  loadCompactPbrPack,
  ONSET_PBR_PRESETS,
  PBR_TIER_BUDGET_BYTES,
  serializeCompactPbrPack,
  toOnSetPbrBridgeDescriptor,
  validateCompactPbrPack,
} from './compact-pbr-pack';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-pbr-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeManifest(overrides: Record<string, unknown> = {}) {
  const channels: Record<string, Record<string, unknown>> = {};
  for (const ch of COMPACT_PBR_CHANNELS) {
    channels[ch] = {
      encoding: ch === 'albedo' || ch === 'normal' ? 'procedural' : 'constant',
      bytes: ch === 'albedo' ? 2048 : 0,
      color_space: ch === 'albedo' || ch === 'emissive' ? 'srgb' : 'linear',
      ...(ch === 'albedo' ? { value: '#aabbcc' } : {}),
      ...(ch === 'roughness' ? { value: 0.4 } : {}),
      ...(ch === 'metallic' ? { value: 0.85 } : {}),
      ...(ch === 'clearcoat' ? { value: 0.25 } : {}),
    };
  }
  return {
    schema_version: 1,
    id: 'anodized-panel',
    name: 'Anodized Panel',
    seed: 42,
    resolution: 128,
    budget_tier: 'micro',
    base_preset: 'anodized-aluminum',
    repeat: [2, 3],
    channels,
    ...overrides,
  };
}

describe('compact-pbr-pack', () => {
  it('enforces all 12 channels and exact 5 KiB / 126 KiB / 523 KiB budget tiers', () => {
    expect(COMPACT_PBR_CHANNELS).toHaveLength(12);
    expect(classifyPbrByteBudget(0)).toBe('micro');
    expect(classifyPbrByteBudget(PBR_TIER_BUDGET_BYTES.micro)).toBe('micro');
    expect(classifyPbrByteBudget(PBR_TIER_BUDGET_BYTES.micro + 1)).toBe('standard');
    expect(classifyPbrByteBudget(PBR_TIER_BUDGET_BYTES.standard)).toBe('standard');
    expect(classifyPbrByteBudget(PBR_TIER_BUDGET_BYTES.standard + 1)).toBe('hero');
    expect(classifyPbrByteBudget(PBR_TIER_BUDGET_BYTES.hero)).toBe('hero');
    expect(classifyPbrByteBudget(PBR_TIER_BUDGET_BYTES.hero + 1)).toBe('over_budget');

    const valid = validateCompactPbrPack(makeManifest());
    expect(valid.valid).toBe(true);
    expect(valid.classifiedTier).toBe('micro');
    expect(valid.totalBytes).toBe(2048);

    const missing = makeManifest();
    delete (missing.channels as Record<string, unknown>).subsurface;
    const missingRes = validateCompactPbrPack(missing);
    expect(missingRes.valid).toBe(false);
    expect(missingRes.errors.join(' ')).toContain('subsurface');

    const overTier = makeManifest({ budget_tier: 'micro' });
    (overTier.channels as Record<string, { bytes: number }>).normal.bytes = 4096;
    const overRes = validateCompactPbrPack(overTier);
    expect(overRes.valid).toBe(false);
    expect(overRes.classifiedTier).toBe('standard');
  });

  it('rejects remote URLs, traversal paths, invalid presets, and non-power-of-two resolution', () => {
    const remote = makeManifest();
    (remote.channels as Record<string, Record<string, unknown>>).albedo = {
      encoding: 'png',
      bytes: 100,
      color_space: 'srgb',
      file: 'https://example.com/albedo.png',
    };
    expect(validateCompactPbrPack(remote).valid).toBe(false);

    const traversal = makeManifest();
    (traversal.channels as Record<string, Record<string, unknown>>).normal = {
      encoding: 'png',
      bytes: 100,
      color_space: 'linear',
      file: '../escape.png',
    };
    expect(validateCompactPbrPack(traversal).valid).toBe(false);

    expect(validateCompactPbrPack(makeManifest({ base_preset: 'unknown-preset' })).valid).toBe(false);
    expect(validateCompactPbrPack(makeManifest({ resolution: 100 })).valid).toBe(false);
  });

  it('produces physically clamped OnSet pbr-materials.js bridge descriptors and deterministic digests', () => {
    expect(ONSET_PBR_PRESETS).toHaveLength(9);
    const m = makeManifest();
    (m.channels as Record<string, Record<string, unknown>>).albedo = {
      encoding: 'procedural',
      bytes: 512,
      color_space: 'srgb',
      value: '#ffffff',
    };
    (m.channels as Record<string, Record<string, unknown>>).roughness = {
      encoding: 'constant',
      bytes: 0,
      color_space: 'linear',
      value: 0.0,
    };
    const res = validateCompactPbrPack(m);
    expect(res.valid).toBe(true);
    expect(res.warnings.length).toBeGreaterThanOrEqual(2);
    const bridge = toOnSetPbrBridgeDescriptor(res.manifest!);
    expect(bridge.runtimeModule).toBe('assets/runtime/stage/pbr-materials.js');
    expect(bridge.preset).toBe('anodized-aluminum');
    expect(bridge.createPBRMaterialOverrides.roughness).toBe(0.04);
    expect(bridge.createPBRMaterialOverrides.color).toBe('#ebebeb');
    expect(bridge.channelBindings).toHaveLength(12);

    const { channels: reorderedCh, ...restManifest } = res.manifest!;
    const reordered = { channels: reorderedCh, ...restManifest };
    expect(compactPbrDigest(reordered)).toBe(res.digest);
    expect(serializeCompactPbrPack(reordered)).toBe(serializeCompactPbrPack(res.manifest!));
  });

  it('loads file-backed packs from disk and guards byte budgets and symlink escapes', () => {
    const dir = tempDir();
    const outsideDir = tempDir();
    fs.writeFileSync(path.join(dir, 'albedo.png'), Buffer.alloc(1024));
    const manifest = makeManifest({ budget_tier: 'micro' });
    (manifest.channels as Record<string, Record<string, unknown>>).albedo = {
      encoding: 'png',
      bytes: 1024,
      color_space: 'srgb',
      file: 'albedo.png',
    };
    const manifestPath = path.join(dir, 'pack.json');
    fs.writeFileSync(manifestPath, serializeCompactPbrPack(validateCompactPbrPack(manifest).manifest!));
    const loaded = loadCompactPbrPack(manifestPath);
    expect(loaded.diskBytes).toBe(1024);
    expect(loaded.bridge.channelBindings.find((b) => b.channel === 'albedo')?.file).toBe('albedo.png');

    // Oversized file on disk fails budget even if manifest lied
    fs.writeFileSync(path.join(dir, 'albedo.png'), Buffer.alloc(PBR_TIER_BUDGET_BYTES.micro + 10));
    expect(() => loadCompactPbrPack(manifestPath)).toThrow(/actual disk bytes/);

    // Symlink escape rejected
    if (process.platform !== 'win32') {
      const secret = path.join(outsideDir, 'secret.png');
      fs.writeFileSync(secret, Buffer.alloc(16));
      fs.rmSync(path.join(dir, 'albedo.png'));
      fs.symlinkSync(secret, path.join(dir, 'albedo.png'));
      expect(() => loadCompactPbrPack(manifestPath)).toThrow(/escapes pack directory/);
    }
  });
});
