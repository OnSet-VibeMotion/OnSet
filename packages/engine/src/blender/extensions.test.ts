import { describe, expect, it, vi } from 'vitest';
import type { ExecFileFn } from './exec';
import {
  AddonProbeSentinel,
  CuratedBlenderExtensions,
  detectBlenderExtensions,
  findCuratedExtension,
  parseAddonUtilsOutput,
  parseExtensionListOutput,
} from './extensions';

describe('curated Blender extension catalog', () => {
  it('ships 7 curated entries with valid HTTPS URLs, license notices, and zero empty hints', () => {
    expect(CuratedBlenderExtensions.map((entry) => entry.id)).toEqual([
      'vrm',
      'camera_shakify',
      'commotion',
      'molecular_nodes',
      'blosm',
      'polyhaven',
      'malt',
    ]);
    for (const entry of CuratedBlenderExtensions) {
      expect(entry.officialUrl).toMatch(/^https:\/\//);
      expect(entry.installCommand.trim().length).toBeGreaterThan(10);
      expect(entry.capabilities.length).toBeGreaterThan(0);
      expect(entry.licenseNotice.toLowerCase()).toMatch(/mit|gpl/);
      if (entry.license.startsWith('GPL')) {
        expect(entry.licenseNotice).toContain('zero GPL code');
      }
    }
    expect(findCuratedExtension('bl_ext.blender_org.vrm_format')?.id).toBe('vrm');
    expect(findCuratedExtension('MolecularNodes')?.id).toBe('molecular_nodes');
    expect(findCuratedExtension('bl_ext.user_default.unknown_addon')).toBeUndefined();
  });
});

describe('extension list and addon_utils parsers', () => {
  it('parses Blender 4.2+ extension list formats and enriches curated metadata', () => {
    const stdout = [
      'Repository: "blender_org"',
      '  vrm_format (enabled): "VRM format", 2.20.80',
      '  camera_shakify (installed): "Camera Shakify", 0.5.0',
      '  bl_ext.blender_org.commotion [enabled]: "Commotion", 2.4.0',
      '  polyhavenassets 1.2.0 (enabled) - Poly Haven Assets',
      '  blosm (installed)',
      '  custom_tool (enabled): "Custom Tool", 1.0.0',
      'No extensions in repository "local"',
      'Read blend: ignore.blend',
    ].join('\n');

    const parsed = parseExtensionListOutput(stdout);
    expect(parsed.map((item) => item.catalogId ?? item.id)).toEqual([
      'blosm',
      'camera_shakify',
      'commotion',
      'custom_tool',
      'polyhaven',
      'vrm',
    ]);
    const vrm = parsed.find((item) => item.catalogId === 'vrm')!;
    expect(vrm).toMatchObject({
      version: '2.20.80',
      enabled: true,
      source: 'extension-cli',
      repository: 'blender_org',
      license: 'MIT',
    });
    expect(vrm.capabilities).toContain('spring-bone');
    const blosm = parsed.find((item) => item.catalogId === 'blosm')!;
    expect(blosm).toMatchObject({ enabled: false, version: null });
    const custom = parsed.find((item) => item.id === 'custom_tool')!;
    expect(custom).toMatchObject({ catalogId: null, capabilities: [] });
  });

  it('filters stock built-in addons in addon_utils output while keeping curated and bl_ext entries', () => {
    const stdout =
      `noise log\n${AddonProbeSentinel}` +
      JSON.stringify({
        addons: [
          { id: 'cycles', name: 'Cycles Render Engine', version: '1.0', enabled: true },
          { id: 'io_scene_gltf2', name: 'glTF 2.0', version: '4.2.0', enabled: true },
          { id: 'bl_ext.blender_org.molecular_nodes', name: 'Molecular Nodes', version: '4.2.1', enabled: true },
          { id: 'blender_malt', name: 'Malt', version: '1.5.0', enabled: false },
          { id: 'bl_ext.local.studio_helper', name: 'Studio Helper', version: '0.1.0', enabled: true },
        ],
      });
    const parsed = parseAddonUtilsOutput(stdout);
    expect(parsed.map((item) => item.id)).toEqual([
      'bl_ext.local.studio_helper',
      'blender_malt',
      'bl_ext.blender_org.molecular_nodes',
    ]);
    expect(parsed.find((item) => item.catalogId === 'malt')).toMatchObject({
      enabled: false,
      license: 'GPL-3.0-or-later',
    });
  });
});

describe('detectBlenderExtensions runtime bridge', () => {
  it('returns a graceful structured fallback when Blender is not installed', async () => {
    const report = await detectBlenderExtensions({
      env: {},
      platform: 'linux',
      existsSyncFn: () => false,
      execFileFn: vi.fn(),
    });
    expect(report).toMatchObject({
      installed: false,
      supported: false,
      executable: null,
      blenderVersion: null,
      probeMethod: 'none',
      detected: [],
      capabilities: [],
    });
    expect(report.missingRecommended).toHaveLength(6);
    expect(report.note).toContain('Blender');
  });

  it('uses `blender --command extension list` as primary read-only probe', async () => {
    const execFileFn = vi.fn<ExecFileFn>(async (_file, args) => {
      if (args[0] === '--version') return { stdout: 'Blender 4.4.0\n', stderr: '', code: 0 };
      if (args[0] === '--command') {
        return {
          stdout: [
            'Repository: "blender_org"',
            '  vrm_format (enabled): "VRM format", 2.20.80',
            '  bl_ext.blender_org.polyhavenassets [installed]: "Poly Haven Assets", 1.1.0',
          ].join('\n'),
          stderr: '',
          code: 0,
        };
      }
      throw new Error(`unexpected call: ${args.join(' ')}`);
    });

    const report = await detectBlenderExtensions({
      env: { BLENDER_EXE: '/opt/blender' },
      platform: 'linux',
      execFileFn,
    });
    expect(execFileFn).toHaveBeenCalledWith(
      '/opt/blender',
      ['--command', 'extension', 'list'],
      expect.objectContaining({ timeoutMs: 15_000 }),
    );
    expect(report.probeMethod).toBe('extension-cli');
    expect(report.detected.map((item) => item.catalogId)).toEqual(['polyhaven', 'vrm']);
    expect(report.capabilities).toContain('vrm-avatar');
    expect(report.capabilities).toContain('cc0-hdri');
    expect(report.missingRecommended.map((item) => item.id)).toEqual([
      'camera_shakify',
      'commotion',
      'molecular_nodes',
      'blosm',
    ]);
  });

  it('falls back to read-only --factory-startup --disable-autoexec addon_utils probe when extension CLI fails', async () => {
    const execFileFn = vi.fn<ExecFileFn>(async (_file, args) => {
      if (args[0] === '--version') return { stdout: 'Blender 4.2.1\n', stderr: '', code: 0 };
      if (args[0] === '--command') return { stdout: '', stderr: 'extension command unavailable', code: 1 };
      expect(args).toEqual(
        expect.arrayContaining([
          '--background',
          '--factory-startup',
          '--disable-autoexec',
          '--python-exit-code',
          '1',
          '--python-expr',
        ]),
      );
      return {
        stdout: `${AddonProbeSentinel}${JSON.stringify({
          addons: [{ id: 'camera_shakify', name: 'Camera Shakify', version: '0.5.0', enabled: true }],
        })}\n`,
        stderr: '',
        code: 0,
      };
    });

    const report = await detectBlenderExtensions({
      env: { BLENDER_EXE: '/opt/blender' },
      platform: 'linux',
      execFileFn,
    });
    expect(report.probeMethod).toBe('addon-utils');
    expect(report.detected).toHaveLength(1);
    expect(report.detected[0]?.catalogId).toBe('camera_shakify');
    expect(report.capabilities).toContain('handheld-camera');
  });

  it('returns an empty graceful report when both probes fail', async () => {
    const execFileFn = vi.fn<ExecFileFn>(async (_file, args) => {
      if (args[0] === '--version') return { stdout: 'Blender 4.3.0\n', stderr: '', code: 0 };
      return { stdout: '', stderr: 'failed', code: 1 };
    });

    const report = await detectBlenderExtensions({
      env: { BLENDER_EXE: '/opt/blender' },
      platform: 'linux',
      execFileFn,
    });
    expect(report.installed).toBe(true);
    expect(report.probeMethod).toBe('none');
    expect(report.detected).toEqual([]);
    expect(report.missingRecommended).toHaveLength(6);
    expect(report.note).toContain('official install instructions');
  });

  it('loads userpref.blend read-only and skips factory-startup scan when user prefs cannot be loaded', async () => {
    let seenPython = '';
    const execFileFn = vi.fn<ExecFileFn>(async (_file, args) => {
      if (args[0] === '--version') return { stdout: 'Blender 4.3.0\n', stderr: '', code: 0 };
      if (args[0] === '--command') return { stdout: '', stderr: 'extension command unavailable', code: 1 };
      seenPython = args[args.indexOf('--python-expr') + 1] ?? '';
      return {
        stdout: `${AddonProbeSentinel}${JSON.stringify({ prefsLoaded: false, addons: [] })}\n`,
        stderr: '',
        code: 0,
      };
    });

    const report = await detectBlenderExtensions({
      env: { BLENDER_EXE: '/opt/blender' },
      platform: 'linux',
      execFileFn,
    });
    expect(seenPython).toContain('wm.read_userpref()');
    expect(seenPython).toContain('use_scripts_auto_execute = False');
    expect(report.installed).toBe(true);
    expect(report.probeMethod).toBe('none');
    expect(report.detected).toEqual([]);
    expect(report.note).toContain('user preferences');
  });
});
