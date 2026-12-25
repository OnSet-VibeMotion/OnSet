import { describe, expect, it } from 'vitest';
import { analyzeCameraMath, analyzeFootSkate, type CameraMathSample, type FootSkateFrame } from './index';

function panSamples(anglesDeg: number[]): CameraMathSample[] {
  return anglesDeg.map((angle, frame) => {
    const radians = (angle * Math.PI) / 180;
    return { frame, timeSec: frame, position: [0, 0, 0], target: [Math.sin(radians), 0, Math.cos(radians)] };
  });
}

describe('zero-render camera math probe', () => {
  it('accepts a constant-speed pan within 10 deg/s and no angular jerk', () => {
    const report = analyzeCameraMath(panSamples([0, 5, 10, 15]), { mode: 'pan' });
    expect(report.pass).toBe(true);
    expect(report.summary.maxPanDegPerSec).toBeCloseTo(5, 8);
    expect(report.violations).toEqual([]);
  });

  it('rejects excess pan velocity and single-frame angular jerk outside cuts', () => {
    const fast = analyzeCameraMath(panSamples([0, 20]), { mode: 'pan' });
    expect(fast.pass).toBe(false);
    expect(fast.violations.map((v) => v.code)).toEqual(['pan_angular_velocity']);
    const jerky = analyzeCameraMath(panSamples([0, 0, 10]), { mode: 'pan' });
    expect(jerky.violations.map((v) => v.code)).toContain('angular_jerk');
    const declared = analyzeCameraMath({ samples: panSamples([0, 0, 10]), declaredCuts: [2], mode: 'pan' });
    expect(declared.pass).toBe(true);
  });

  it('enforces the orbit limit independently', () => {
    const samples: CameraMathSample[] = [0, 1].map((frame) => {
      const angle = (frame * 40 * Math.PI) / 180;
      return { frame, timeSec: frame, position: [Math.sin(angle), 0, Math.cos(angle)], target: [0, 0, 0] };
    });
    const report = analyzeCameraMath(samples, { mode: 'orbit' });
    expect(report.violations.some((v) => v.code === 'orbit_angular_velocity' && v.limit === 30)).toBe(true);
  });

  it('detects dolly velocity jumps and suppresses them only at declared cuts', () => {
    const samples: CameraMathSample[] = [0, 1, 3].map((z, frame) => ({
      frame,
      timeSec: frame,
      position: [0, 0, z],
      target: [0, 0, z - 1],
    }));
    const report = analyzeCameraMath(samples, { mode: 'dolly' });
    expect(report.violations.map((v) => v.code)).toEqual(['dolly_velocity_jump']);
    expect(report.summary.maxDollyVelocityJump).toBeCloseTo(1, 8);
    expect(analyzeCameraMath({ samples, mode: 'dolly', declaredCuts: [2] }).pass).toBe(true);
  });

  it('reports NaN, zero look vectors, and invalid fov without leaking non-finite metrics', () => {
    const bad = panSamples([0, 5]);
    bad[0]!.target = [Number.NaN, 0, 1];
    bad[1]!.position = [0, 0, 0];
    bad[1]!.target = [0, 0, 0];
    const report = analyzeCameraMath(bad);
    expect(report.pass).toBe(false);
    expect(report.violations.map((v) => v.code)).toEqual(expect.arrayContaining(['nan_transform', 'zero_look_vector']));
    expect(JSON.stringify(report)).not.toContain('null');
    const fov = analyzeCameraMath([{ frame: 0, timeSec: 0, position: [0, 0, 0], target: [0, 0, 1], fov: 180 }]);
    expect(fov.violations[0]!.code).toBe('invalid_fov');
  });
});

describe('zero-render support-foot skate probe', () => {
  const frame = (index: number, left: [number, number, number], right: [number, number, number]): FootSkateFrame => ({
    frame: index,
    timeSec: index / 30,
    left,
    right,
  });

  it('accepts planted feet with no horizontal movement', () => {
    const report = analyzeFootSkate([frame(0, [-0.2, 0, 0], [0.2, 0, 0]), frame(1, [-0.2, 0, 0], [0.2, 0, 0])]);
    expect(report.pass).toBe(true);
    expect(report.maxSlip).toBe(0);
    expect(report.slipFrameCount).toBe(0);
  });

  it('detects horizontal slip only while the same foot is planted on consecutive frames', () => {
    const report = analyzeFootSkate([
      frame(0, [-0.2, 0, 0], [0.2, 0.2, 0]),
      frame(1, [-0.19, 0, 0.002], [0.3, 0.2, 0]),
    ]);
    expect(report.pass).toBe(false);
    expect(report.violations).toHaveLength(1);
    expect(report.violations[0]).toMatchObject({ code: 'foot_skate', frame: 1, foot: 'left' });
    expect(report.maxSlip).toBeCloseTo(Math.hypot(0.01, 0.002), 10);
    expect(report.slipFrameCount).toBe(1);
    const landing = analyzeFootSkate([frame(0, [0, 0.2, 0], [0, 0, 0]), frame(1, [1, 0, 0], [0, 0, 0])]);
    expect(landing.pass).toBe(true);
  });

  it('counts a frame once when both support feet slide and honors custom thresholds', () => {
    const frames = [frame(0, [-1, 0, 0], [1, 0, 0]), frame(1, [-0.9, 0, 0], [1.1, 0, 0])];
    const report = analyzeFootSkate(frames, { maxSlip: 0.05 });
    expect(report.violations).toHaveLength(2);
    expect(report.slipFrameCount).toBe(1);
    expect(analyzeFootSkate(frames, { maxSlip: 0.2 }).pass).toBe(true);
    expect(() => analyzeFootSkate(frames, { contactThreshold: -1 })).toThrow(/contactThreshold/);
  });

  it('supports per-frame ground/contact settings and rejects non-finite samples', () => {
    const grounded = analyzeFootSkate([
      { ...frame(0, [0, 2, 0], [1, 2, 0]), yGround: 2 },
      { ...frame(1, [0.01, 2, 0], [1, 2, 0]), yGround: 2 },
    ]);
    expect(grounded.violations[0]!.foot).toBe('left');
    const bad = analyzeFootSkate([frame(0, [Number.NaN, 0, 0], [0, 0, 0])]);
    expect(bad.pass).toBe(false);
    expect(bad.violations[0]!.code).toBe('nan_transform');
  });
});
