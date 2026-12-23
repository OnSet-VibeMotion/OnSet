import { describe, expect, it } from 'vitest';
import {
  collectRestraintWarnings,
  computeHalfWindowFrames,
  MaxCinemaSoftDissolvePerFilm,
  MaxCinemaWhipPanPerFilm,
  resolveTransitionDecision,
  type TransitionBoundaryInput,
} from './transitions';

function boundary(overrides: Partial<TransitionBoundaryInput> = {}): TransitionBoundaryInput {
  return {
    from: 'scene-001',
    to: 'scene-002',
    device: 'pan',
    rawDifference: 64,
    fromFrames: 60,
    toFrames: 60,
    fps: 30,
    ...overrides,
  };
}

describe('cinema transition dispatcher', () => {
  it('dispatches all four cinema-grade invisible-edit primitives cleanly', () => {
    const whip = resolveTransitionDecision(boundary({ device: 'pan' }));
    expect(whip).toMatchObject({
      applyBridge: true,
      transition_engine: 'ffmpeg_moving_bridge',
      transition_primitive: 'whip_pan',
      cinema_compliant: true,
      degraded: false,
      fallback_mode: 'cinema_whip_pan',
    });
    expect(whip.duration_seconds).toBeGreaterThanOrEqual(0.2);
    expect(whip.duration_seconds).toBeLessThanOrEqual(0.35);

    const whipByEffect = resolveTransitionDecision(
      boundary({ device: 'settle', motionEffects: ['motion-prompt:137'] }),
    );
    expect(whipByEffect.transition_primitive).toBe('whip_pan');

    const dof = resolveTransitionDecision(boundary({ device: 'push_in' }));
    expect(dof).toMatchObject({
      applyBridge: true,
      transition_primitive: 'dof_push',
      cinema_compliant: true,
      degraded: false,
    });
    const dofByStyle = resolveTransitionDecision(boundary({ device: 'settle', styleShift: 'window' }));
    expect(dofByStyle.transition_primitive).toBe('dof_push');
    const dofByEffect = resolveTransitionDecision(boundary({ device: 'settle', motionEffects: ['020'] }));
    expect(dofByEffect.transition_primitive).toBe('dof_push');

    const sweep = resolveTransitionDecision(boundary({ device: 'flood' }));
    expect(sweep).toMatchObject({
      applyBridge: true,
      transition_primitive: 'occlusion_sweep',
      cinema_compliant: true,
      degraded: false,
    });
    const sweepByEffect = resolveTransitionDecision(boundary({ device: 'settle', motionEffects: ['045'] }));
    expect(sweepByEffect.transition_primitive).toBe('occlusion_sweep');

    const dissolve = resolveTransitionDecision(boundary({ device: 'settle' }));
    expect(dissolve).toMatchObject({
      applyBridge: true,
      transition_primitive: 'soft_dissolve',
      cinema_compliant: true,
      degraded: false,
    });
  });

  it('always preserves degraded: true for unresolved match / match_cut / carry boundaries', () => {
    for (const cfg of [
      { device: 'match' },
      { device: 'match_cut' },
      { device: 'carry' },
      { device: 'settle', styleShift: 'match_cut' },
      { device: 'settle', motionEffects: ['motion-prompt:042'] },
    ]) {
      const autoDec = resolveTransitionDecision(boundary(cfg));
      expect(autoDec.degraded).toBe(true);
      expect(autoDec.cinema_compliant).toBe(false);
      expect(autoDec.transition_primitive).toBe('match_cut_fallback');
      expect(autoDec.fallback_mode).toBe('moving_dissolve_fallback');

      const dissolveDec = resolveTransitionDecision(boundary(cfg), { mode: 'dissolve' });
      expect(dissolveDec.degraded).toBe(true);
      expect(dissolveDec.cinema_compliant).toBe(false);

      const noneDec = resolveTransitionDecision(boundary(cfg), { mode: 'none' });
      expect(noneDec.applyBridge).toBe(false);
      expect(noneDec.degraded).toBe(true);
    }
  });

  it('never uses cheesy stylized transitions by default and enables them only on explicit opt-in', () => {
    const stylizedCases: Array<[string, string]> = [
      ['140', 'stylized_page_turn'],
      ['139', 'stylized_cube'],
      ['141', 'stylized_pixelize'],
      ['019', 'stylized_ripple'],
      ['138', 'stylized_blinds'],
      ['017', 'stylized_iris'],
    ];

    for (const [id, expectedPrim] of stylizedCases) {
      // Without explicit opt-in: must NOT trigger stylized gimmick!
      const def = resolveTransitionDecision(boundary({ device: 'settle', motionEffects: [`motion-prompt:${id}`] }));
      expect(def.transition_primitive).toBe('soft_dissolve');
      expect(def.cinema_compliant).toBe(true);

      // With CLI --allow-stylized-transitions opt-in: dispatches explicit stylized primitive
      const optedFlag = resolveTransitionDecision(
        boundary({ device: 'settle', motionEffects: [`motion-prompt:${id}`] }),
        { allowStylizedTransitions: true },
      );
      expect(optedFlag.transition_primitive).toBe(expectedPrim);
      expect(optedFlag.cinema_compliant).toBe(false);
      expect(optedFlag.degraded).toBe(false);

      // With explicit stylized: prefix tag: dispatches explicit stylized primitive
      const optedTag = resolveTransitionDecision(boundary({ device: 'settle', motionEffects: [`stylized:${id}`] }));
      expect(optedTag.transition_primitive).toBe(expectedPrim);
      expect(optedTag.cinema_compliant).toBe(false);
    }
  });

  it('clamps half-window k strictly below min(a.frames, b.frames) / 3 and never exempts zero-window cuts', () => {
    expect(computeHalfWindowFrames(0.3, 30, 3, 30)).toBe(0);
    expect(computeHalfWindowFrames(0.3, 30, 4, 30)).toBe(1);
    expect(computeHalfWindowFrames(1.5, 30, 30, 30)).toBe(9);
    expect(9).toBeLessThan(30 / 3);
    expect(computeHalfWindowFrames(1.5, 30, 31, 90)).toBe(10);
    expect(10).toBeLessThan(31 / 3);
    expect(computeHalfWindowFrames(0.3, 30, 90, 90)).toBe(5);

    // Regression: 3-frame clip with device: pan and rawDifference: 64 cannot be bridged -> must NOT be cinema_compliant!
    const unbridged = resolveTransitionDecision(
      boundary({ device: 'pan', fromFrames: 3, toFrames: 30, rawDifference: 64 }),
    );
    expect(unbridged).toMatchObject({
      applyBridge: false,
      transition_engine: 'none',
      transition_primitive: 'clean_cut',
      cinema_compliant: false,
      degraded: true,
      half_window_frames: 0,
    });
  });

  it('emits non-blocking restraint warnings when whip_pan > 3 or soft_dissolve > 2', () => {
    const okList = [
      ...Array.from({ length: MaxCinemaWhipPanPerFilm }, () => ({
        applyBridge: true,
        transition_primitive: 'whip_pan' as const,
      })),
      ...Array.from({ length: MaxCinemaSoftDissolvePerFilm }, () => ({
        applyBridge: true,
        transition_primitive: 'soft_dissolve' as const,
      })),
    ];
    expect(collectRestraintWarnings(okList)).toEqual([]);

    const excessive = [
      ...okList,
      { applyBridge: true, transition_primitive: 'whip_pan' as const },
      { applyBridge: true, transition_primitive: 'soft_dissolve' as const },
    ];
    const warnings = collectRestraintWarnings(excessive);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('whip_pan');
    expect(warnings[1]).toContain('soft_dissolve');
  });
});
