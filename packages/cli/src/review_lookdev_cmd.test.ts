import fs from 'node:fs';
import path from 'node:path';
import * as sceneqa from '@onset/engine/sceneqa';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findOp } from './ops/op';
import { Buffer, run, tempDir } from './testutil';
import { describeTools } from './toolsmcp';
import { CompactCoreOps } from './toolsmcp_policy';

afterEach(() => vi.restoreAllMocks());

function report(ok = true): sceneqa.LookdevReport {
  return {
    schema_version: sceneqa.LookdevProbeSchemaVersion,
    ok,
    scene: '/tmp/scene',
    entry: 'index.html',
    geometry: {
      ...sceneqa.emptyLookdevGeometry(),
      found: true,
      mesh_count: 1,
      vertex_count: 24,
      triangle_count: 12,
      draw_calls: 1,
      material_count: 1,
    },
    luminance: {
      width: 2,
      height: 2,
      histogram: Array.from({ length: 256 }, (_, i) => (i === 80 ? 4 : 0)),
      mean: 80,
      stddev: 0,
      p5: 80,
      median: 80,
      p95: 80,
      contrast_spread: 0,
      crushed_black_ratio: 0,
      blown_highlight_ratio: 0,
      dominant_colors: [{ rgb: [80, 80, 80], hex: '#505050', ratio: 1 }],
    },
    aaaLookdev: sceneqa.emptyLookdevAAA(),
    runtime: { errors: [], webgl_errors: [] },
    warnings: ok ? [] : ['mock failure'],
    attribution: sceneqa.LookdevAttribution,
  };
}

describe('review_lookdev CLI registration and execution', () => {
  it('is CLI-only and adds zero compact MCP core schema', () => {
    const op = findOp('review_lookdev');
    expect(op?.cli).toEqual(['review', 'lookdev']);
    expect(op?.scopes).toEqual(['cli']);
    expect(CompactCoreOps.has('review_lookdev')).toBe(false);
    expect(describeTools('orchestrator').some((tool) => tool.name === 'review_lookdev')).toBe(false);
    expect(describeTools('renderer').some((tool) => tool.name === 'review_lookdev')).toBe(false);
  });

  it('dispatches onset review lookdev, writes JSON and enforces --strict', async () => {
    const root = tempDir();
    const output = path.join(root, 'nested', 'lookdev.json');
    const spy = vi.spyOn(sceneqa, 'probeLookdev').mockResolvedValue(report());
    const out = new Buffer();
    const err = new Buffer();
    const code = await run(
      [
        'review',
        'lookdev',
        root,
        '--entry',
        'stage.html',
        '--before',
        'before.png',
        '--sheet-out',
        path.join(root, 'sheet.png'),
        '--orbit-angles',
        '0,90,180',
        '--width',
        '640',
        '--height',
        '360',
        '--duration',
        '0.25',
        '--out',
        output,
      ],
      out,
      err,
    );
    expect(code, err.text).toBe(0);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        sceneDir: root,
        entry: 'stage.html',
        before: 'before.png',
        contactSheetPath: path.join(root, 'sheet.png'),
        orbitAngles: [0, 90, 180],
        widthPx: 640,
        heightPx: 360,
        sampleTimeSeconds: 0.25,
      }),
    );
    expect(JSON.parse(fs.readFileSync(output, 'utf8'))).toMatchObject({ ok: true, entry: 'index.html' });
    expect(out.text).toContain('Lookdev：网格 1');
    expect(out.text).toContain(`报告：${output}`);
    expect(out.text).toContain('质检：通过');

    spy.mockResolvedValue({
      ...report(false),
      runtime: { errors: ['seek failed'], webgl_errors: ['WebGL error 0x502'] },
    });
    const failedOut = new Buffer();
    expect(await run(['review', 'lookdev', root, '--strict', '--duration', '0'], failedOut, err)).toBe(1);
    expect(failedOut.text).toContain('运行时错误：seek failed');
    expect(failedOut.text).toContain('WebGL 错误：WebGL error 0x502');
    expect(failedOut.text).toContain('质检：未通过');
    expect(spy.mock.calls[1]?.[0].sampleTimeSeconds).toBe(0);
    const nonStrictOut = new Buffer();
    expect(await run(['review', 'lookdev', root], nonStrictOut, err)).toBe(0);
    expect(nonStrictOut.text).toContain('运行时错误：seek failed');
    expect(nonStrictOut.text).toContain('WebGL 错误：WebGL error 0x502');
    expect(nonStrictOut.text).toContain('质检：未通过');
    expect(await run(['review', 'lookdev', root, '--orbit-angles', '0'], new Buffer(), err)).toBe(1);
  });

  it('keeps AAA diagnostics advisory by default and enforces them with --aaa', async () => {
    const root = tempDir();
    const aaaLookdev = sceneqa.analyzeLookdevAAA(
      {
        found: true,
        meshCount: 1,
        hasEnvironmentIBL: false,
        toneMapping: 0,
        pbrMeshCount: 1,
        pbrDetailCoverage: 0,
        barePlasticMeshes: ['hero'],
      },
      { contrast_spread: 120, crushed_black_ratio: 0, blown_highlight_ratio: 0 },
      true,
    );
    const spy = vi.spyOn(sceneqa, 'probeLookdev').mockImplementation(async (options) => ({
      ...report(true),
      ok: options.aaa ? false : true,
      aaaLookdev,
    }));
    const err = new Buffer();
    const advisoryOut = new Buffer();
    expect(await run(['review', 'lookdev', root], advisoryOut, err)).toBe(0);
    expect(advisoryOut.text).not.toContain('AAA missing_ibl_environment');
    expect(spy.mock.calls[0]?.[0].aaa).toBe(false);

    const gateOut = new Buffer();
    expect(await run(['review', 'lookdev', root, '--aaa'], gateOut, err)).toBe(1);
    expect(spy.mock.calls[1]?.[0].aaa).toBe(true);
    expect(gateOut.text).toContain('AAA missing_ibl_environment');
    expect(gateOut.text).toContain('AAA flat_tone_mapping');
    expect(gateOut.text).toContain('AAA bare_plastic_materials');
    expect(gateOut.text).toContain('createPBRMaterial');
    expect(err.text).toContain('AAA 3D Lookdev 质检未通过');
    expect(await run(['review', 'lookdev', root, '--aaa', '--strict'], new Buffer(), err)).toBe(1);
  });

  it('passes tilesDir when --tiles or --tiles-out is provided', async () => {
    const root = tempDir();
    const tilesOut = path.join(root, 'custom-tiles');
    const spy = vi.spyOn(sceneqa, 'probeLookdev').mockResolvedValue({
      ...report(true),
      tiles: {
        source_sha256: 'abc',
        out_dir: tilesOut,
        grid: { width: 1920, height: 1080, max_edge: 960, cols: 2, rows: 2, total_pixels: 1920 * 1080, boxes: [] },
        tiles: [],
        coverage: {
          total_pixels: 1920 * 1080,
          seen_pixels: 0,
          coverage_ratio: 0,
          total_tiles: 4,
          seen_tiles: 0,
          skipped_tiles: 0,
          unseen_places: [],
        },
      },
    });
    const out = new Buffer();
    const err = new Buffer();
    expect(await run(['review', 'lookdev', root, '--tiles', '--tiles-out', tilesOut], out, err)).toBe(0);
    expect(spy.mock.calls[0]?.[0].tilesDir).toBe(tilesOut);
    expect(out.text).toContain('无缩放瓦片：');
    expect(out.text).toContain('max<=960px');

    const defaultOut = new Buffer();
    expect(
      await run(['review', 'lookdev', root, '--tiles', '--out', path.join(root, 'rep', 'l.json')], defaultOut, err),
    ).toBe(0);
    expect(spy.mock.calls[1]?.[0].tilesDir).toBe(path.join(root, 'rep', 'lookdev-tiles'));
  });
});
