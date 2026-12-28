import { describe, expect, it } from 'vitest';
import { analyzeCutGeometry } from './cut-geometry';

describe('editorial cut-geometry preflight', () => {
  it('passes clean cuts with angle separation, same axis side, and visible must_see', () => {
    const report = analyzeCutGeometry({
      aspectRatio: '16:9',
      hero: 'car',
      regions: [
        {
          id: 'car',
          box: [
            [-6, 0, -0.5],
            [6, 1.5, 0.5],
          ],
        },
      ],
      shots: [
        {
          id: 's1',
          startSec: 0,
          endSec: 3,
          size: 'wide',
          camera: { position: [0, 2, 8], target: [0, 0.8, 0], fov: 45 },
          must_see: ['car'],
        },
        {
          id: 's2',
          startSec: 3,
          endSec: 6,
          size: 'medium',
          camera: { position: [6, 2, 4], target: [0, 0.8, 0], fov: 35 },
          must_see: ['car'],
        },
      ],
    });
    expect(report.pass).toBe(true);
    expect(report.hasGeometry).toBe(true);
    expect(report.flags).toEqual([]);
    expect(report.cuts[0]).toMatchObject({ alike: false, axis: expect.objectContaining({ crossed: false }) });
    expect(report.shots[0]?.mustSeeFrame.car?.frameShare).toBeGreaterThan(0);
  });

  it('detects CLOSE FRAMINGS for both Three.js and Blender camera_zone formats', () => {
    const three = analyzeCutGeometry({
      aspectRatio: '16:9',
      shots: [
        { id: 'a', startSec: 0, endSec: 2, camera: { position: [0, 1, 5], target: [0, 1, 0], fov: 45 } },
        { id: 'b', startSec: 2, endSec: 4, camera: { position: [0.4, 1, 5.2], target: [0.1, 1, 0], fov: 43 } },
      ],
    });
    expect(three.pass).toBe(false);
    expect(three.cuts[0]?.alike).toBe(true);
    expect(three.cuts[0]?.distanceRatio).toBeGreaterThanOrEqual(1);
    expect(three.cuts[0]?.fovDeltaDeg).toBeCloseTo(2, 1);
    expect(three.flags.some((f) => f.kind === 'alike' && f.message.includes('CLOSE FRAMINGS'))).toBe(true);

    const blender = analyzeCutGeometry({
      upAxis: 'z-up',
      resolution: [1920, 1080],
      shots: [
        {
          id: 'b1',
          frames: 48,
          camera_zone: [
            [0, -6, 1.5],
            [0.2, -5.8, 1.6],
          ],
          subject: [0, 0, 1],
          lens_mm: 50,
        },
        {
          id: 'b2',
          frames: 48,
          camera_zone: [
            [0.5, -5.6, 1.5],
            [0.7, -5.4, 1.6],
          ],
          subject: [0.1, 0, 1],
          lens_mm: 52,
        },
      ],
    });
    expect(blender.cuts[0]?.alike).toBe(true);
    expect(blender.flags.some((f) => f.kind === 'alike' && f.where.join(',') === 'b1,b2')).toBe(true);
  });

  it('detects 180-degree axis crossing in Y-up and Z-up without false triggers inside margin', () => {
    const yup = analyzeCutGeometry({
      upAxis: 'y',
      hero: 'desk',
      regions: [
        {
          id: 'desk',
          box: [
            [-5, 0, -0.5],
            [5, 1, 0.5],
          ],
        },
      ],
      shots: [
        { id: 's1', startSec: 0, endSec: 2, camera: { position: [0, 2, 5], target: [0, 0.5, 0], fov: 50 } },
        { id: 's2', startSec: 2, endSec: 4, camera: { position: [0, 2, -5], target: [0, 0.5, 0], fov: 50 } },
      ],
    });
    expect(yup.cuts[0]?.axis?.crossed).toBe(true);
    expect(yup.flags.some((f) => f.kind === 'axis')).toBe(true);

    const zup = analyzeCutGeometry({
      coordinate_system: 'z-up',
      axis: { origin: [0, 0, 0], dir: [1, 0, 0], of: 'stage line' },
      shots: [
        {
          id: 'z1',
          frames: 48,
          camera_zone: [
            [0, -5, 2],
            [0.2, -4.8, 2],
          ],
          subject: [0, 0, 1],
          lens_mm: 35,
        },
        {
          id: 'z2',
          frames: 48,
          camera_zone: [
            [0, 5, 2],
            [0.2, 5.2, 2],
          ],
          subject: [0, 0, 1],
          lens_mm: 35,
        },
      ],
    });
    expect(zup.cuts[0]?.axis).toMatchObject({ of: 'stage line', crossed: true });

    const nearLine = analyzeCutGeometry({
      upAxis: 'y',
      axis: { origin: [0, 0, 0], dir: [1, 0, 0] },
      shots: [
        { id: 'n1', startSec: 0, endSec: 2, camera: { position: [10, 1, 1], target: [0, 1, 0], fov: 45 } },
        { id: 'n2', startSec: 2, endSec: 4, camera: { position: [10, 1, -1], target: [0, 1, 0], fov: 45 } },
      ],
    });
    expect(nearLine.cuts[0]?.axis?.crossed).toBe(false);

    const interSubject = analyzeCutGeometry({
      upAxis: 'y',
      shots: [
        { id: 'i1', startSec: 0, endSec: 2, camera: { position: [0, 2, 5], target: [-2, 1, 0], fov: 45 } },
        { id: 'i2', startSec: 2, endSec: 4, camera: { position: [0, 2, -5], target: [2, 1, 0], fov: 45 } },
      ],
    });
    expect(interSubject.cuts[0]?.axis?.crossed).toBe(true);
  });

  it('flags static hold duration when sweep is narrow and skips when held or wide-sweeping', () => {
    const narrow = analyzeCutGeometry({
      shots: [
        {
          id: 'st',
          startSec: 0,
          endSec: 8,
          camera_zone: [
            [0, 1, 5],
            [0.05, 1, 5],
          ],
          subject: [0, 1, 0],
          lens_mm: 35,
          moves: [],
        },
        {
          id: 'held',
          startSec: 8,
          endSec: 16,
          hold: true,
          camera_zone: [
            [0, 1, 5],
            [0.05, 1, 5],
          ],
          subject: [0, 1, 0],
          lens_mm: 35,
        },
        {
          id: 'wide',
          startSec: 16,
          endSec: 24,
          camera_zone: [
            [-2, 1, 5],
            [2, 1, 5],
          ],
          subject: [0, 1, 0],
          lens_mm: 35,
        },
      ],
    });
    expect(narrow.flags.filter((f) => f.kind === 'static').map((f) => f.shotId)).toEqual(['st']);
  });

  it('flags off-frame and behind-camera must_see subjects', () => {
    const report = analyzeCutGeometry({
      aspectRatio: '16:9',
      regions: [
        {
          id: 'behind',
          box: [
            [0, 0, 10],
            [1, 1, 11],
          ],
        },
        {
          id: 'far-right',
          box: [
            [20, 0, 0],
            [21, 1, 1],
          ],
        },
        {
          id: 'center',
          box: [
            [-0.5, 0, -0.5],
            [0.5, 1, 0.5],
          ],
        },
      ],
      shots: [
        {
          id: 's1',
          startSec: 0,
          endSec: 3,
          camera: { position: [0, 1, 5], target: [0, 0.5, 0], fov: 40 },
          must_see: ['behind', 'far-right', 'center'],
        },
      ],
    });
    const outFlags = report.flags.filter((f) => f.kind === 'out_of_frame');
    expect(outFlags).toHaveLength(2);
    expect(outFlags.map((f) => f.message).join(' ')).toContain('behind');
    expect(outFlags.map((f) => f.message).join(' ')).toContain('far-right');
    expect(report.shots[0]?.mustSeeFrame.behind).toBeNull();
    expect(report.shots[0]?.mustSeeFrame['far-right']?.frameShare).toBe(0);
    expect(report.shots[0]?.mustSeeFrame.center?.frameShare).toBeGreaterThan(0);
  });

  it('handles geometry-free plans gracefully and still detects same-size runs', () => {
    const empty = analyzeCutGeometry({
      shots: [
        { id: 'a', startSec: 0, endSec: 2, size: 'close' },
        { id: 'b', startSec: 2, endSec: 4, size: 'close' },
        { id: 'c', startSec: 4, endSec: 6, size: 'close' },
      ],
    });
    expect(empty.hasGeometry).toBe(false);
    expect(empty.flags.map((f) => f.kind)).toEqual(['same_size_run']);
  });
});
