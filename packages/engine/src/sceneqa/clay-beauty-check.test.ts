import { describe, expect, it } from 'vitest';
import { encodePngRgb } from '../mediaprobe';
import { auditOfflineRenderQualitySource, checkClayBeautyLookdev, checkLabelTiltAngles } from './clay-beauty-check';

function makeRectFrame(
  width: number,
  height: number,
  bg: [number, number, number],
  fg: [number, number, number],
  rect: { x0: number; y0: number; x1: number; y1: number },
): { width: number; height: number; rgb: Uint8Array } {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= rect.x0 && x < rect.x1 && y >= rect.y0 && y < rect.y1;
      const c = inside ? fg : bg;
      const p = (y * width + x) * 3;
      rgb[p] = c[0];
      rgb[p + 1] = c[1];
      rgb[p + 2] = c[2];
    }
  }
  return { width, height, rgb };
}

describe('clay-beauty-check', () => {
  it('passes strict monochrome Clay and 0px-aligned Beauty via both RGB arrays and PNG Buffers', () => {
    const clay = makeRectFrame(32, 32, [40, 40, 40], [180, 180, 180], { x0: 8, y0: 8, x1: 24, y1: 24 });
    // Tolerance allows |R-G| <= 1 && |G-B| <= 1
    clay.rgb[0] = 41;
    const beauty = makeRectFrame(32, 32, [20, 40, 70], [210, 160, 110], { x0: 8, y0: 8, x1: 24, y1: 24 });

    const r1 = checkClayBeautyLookdev(clay, beauty);
    expect(r1.pass).toBe(true);
    expect(r1.clayMonochrome.isMonochromeNeutral).toBe(true);
    expect(r1.clayMonochrome.maxChannelDelta).toBe(1);
    expect(r1.alignment.aligned0px).toBe(true);
    expect(r1.alignment.detectedShiftPx).toEqual([0, 0]);
    expect(r1.alignment.edgeIoU).toBeCloseTo(1, 3);

    const clayPng = encodePngRgb(clay);
    const beautyPng = encodePngRgb(beauty);
    const r2 = checkClayBeautyLookdev(clayPng, beautyPng);
    expect(r2.pass).toBe(true);
    expect(r2.alignment.edgeIoU).toBeCloseTo(1, 3);
  });

  it('rejects non-monochrome Clay tint and reports exact maxChannelDelta', () => {
    const clay = makeRectFrame(24, 24, [120, 120, 120], [140, 120, 120], { x0: 6, y0: 6, x1: 18, y1: 18 });
    const beauty = makeRectFrame(24, 24, [80, 90, 100], [160, 140, 120], { x0: 6, y0: 6, x1: 18, y1: 18 });
    const report = checkClayBeautyLookdev(clay, beauty);
    expect(report.pass).toBe(false);
    expect(report.clayMonochrome.isMonochromeNeutral).toBe(false);
    expect(report.clayMonochrome.maxChannelDelta).toBe(20);
    expect(report.issues.some((i) => i.code === 'clay_not_monochrome')).toBe(true);
  });

  it('detects 1px shifted pass misalignment and dimension mismatch', () => {
    const clay = makeRectFrame(32, 32, [30, 30, 30], [190, 190, 190], { x0: 8, y0: 8, x1: 20, y1: 20 });
    const shifted = makeRectFrame(32, 32, [30, 40, 60], [200, 170, 120], { x0: 9, y0: 8, x1: 21, y1: 20 });
    const report = checkClayBeautyLookdev(clay, shifted);
    expect(report.pass).toBe(false);
    expect(report.alignment.aligned0px).toBe(false);
    expect(report.alignment.detectedShiftPx).toEqual([1, 0]);
    expect(report.issues.some((i) => i.code === 'misaligned_pass')).toBe(true);

    const wrongSize = makeRectFrame(16, 16, [0, 0, 0], [100, 100, 100], { x0: 4, y0: 4, x1: 12, y1: 12 });
    const dimReport = checkClayBeautyLookdev(clay, wrongSize);
    expect(dimReport.pass).toBe(false);
    expect(dimReport.issues[0]?.code).toBe('dimension_mismatch');
  });

  it('flags highlight overexposure and clipped channels in Beauty frames', () => {
    const clay = makeRectFrame(32, 32, [40, 40, 40], [180, 180, 180], { x0: 6, y0: 6, x1: 26, y1: 26 });
    const blown = makeRectFrame(32, 32, [40, 40, 40], [255, 255, 255], { x0: 6, y0: 6, x1: 26, y1: 26 });
    const report = checkClayBeautyLookdev(clay, blown);
    expect(report.pass).toBe(false);
    expect(report.exposure.beauty.blownHighlightRatio).toBeGreaterThan(0.3);
    expect(report.issues.some((i) => i.code === 'beauty_overexposed')).toBe(true);
  });

  it('warns when 3D labels exceed 70 deg tilt and honors doubleSided folding', () => {
    const rad = (deg: number) => (deg * Math.PI) / 180;
    const report = checkLabelTiltAngles(
      [
        { id: 'front', position: [0, 0, 0], normal: [0, 0, 1] },
        { id: 'edge-ok', position: [0, 0, 0], normal: [Math.sin(rad(69.5)), 0, Math.cos(rad(69.5))] },
        { id: 'edge-warn', position: [0, 0, 0], normal: [Math.sin(rad(70.5)), 0, Math.cos(rad(70.5))] },
        { id: 'back', position: [0, 0, 0], normal: [0, 0, -1] },
        {
          id: 'double-ok',
          position: [0, 0, 0],
          normal: [Math.sin(rad(170)), 0, Math.cos(rad(170))],
          doubleSided: true,
        },
      ],
      { position: [0, 0, 5] },
      70,
    );
    expect(report.pass).toBe(false);
    expect(report.findings.map((f) => f.warning)).toEqual([false, false, true, true, false]);
    expect(report.findings[3]?.backFacing).toBe(true);
  });

  it('audits offline render quality against silent compute-belief self-downgrades', () => {
    const badSource = `
      const renderer = new THREE.WebGLRenderer({ antialias: false });
      renderer.setPixelRatio(0.5);
      renderer.shadowMap.enabled = false;
      keyLight.shadow.mapSize.set(256, 256);
      # assuming integrated GPU on laptop
      bpy.context.scene.cycles.samples = 16
      bpy.context.scene.render.resolution_percentage = 50
    `;
    const bad = auditOfflineRenderQualitySource(badSource, 'scene.js');
    expect(bad.pass).toBe(false);
    expect(bad.checkedFile).toBe('scene.js');
    const codes = new Set(bad.findings.map((f) => f.code));
    expect(codes).toContain('downgraded_antialias');
    expect(codes).toContain('downgraded_pixel_ratio');
    expect(codes).toContain('disabled_shadows');
    expect(codes).toContain('downgraded_cycles_samples');
    expect(codes).toContain('compute_belief_rationale');

    const goodSource = `
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(1);
      renderer.shadowMap.enabled = true;
      keyLight.shadow.mapSize.set(2048, 2048);
      bpy.context.scene.cycles.samples = 64
      bpy.context.scene.render.resolution_percentage = 100
    `;
    expect(auditOfflineRenderQualitySource(goodSource).pass).toBe(true);
  });
});
