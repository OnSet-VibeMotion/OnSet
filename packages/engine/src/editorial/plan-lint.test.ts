import { describe, expect, it } from 'vitest';
import { lintEditorialPlan } from './plan-lint';

describe('editorial plan linter', () => {
  it('passes a paced, hooked, contiguous plan with readable captions', () => {
    const result = lintEditorialPlan({
      aspectRatio: '9:16',
      durationSec: 5,
      shots: [
        { id: 'hook', startSec: 0, endSec: 2, text: 'Stop scrolling', visualNotes: 'Fast push-in', transition: 'cut' },
        { id: 'proof', startSec: 2, endSec: 5, caption: 'Here is the proof', transition: 'dissolve' },
      ],
    });
    expect(result).toMatchObject({ pass: true, score: 100, fixCount: 0, considerCount: 0, shotCount: 2 });
  });

  it('reports concrete blocking and advisory findings with a deterministic score', () => {
    const input = {
      aspectRatio: '9:16',
      durationSec: 20,
      shots: [
        { id: 'cold', startSec: 0, endSec: 1 },
        { id: 'gap', startSec: 2, endSec: 11, transition: 'starburst-wipe' },
        { id: 'flash', startSec: 10.8, endSec: 11, aspectRatio: '16:9' },
        {
          id: 'fast',
          startSec: 11,
          endSec: 12,
          caption: 'one\ntwo\nthree\nThis caption has far too many characters to read comfortably',
        },
      ],
    };
    const first = lintEditorialPlan(input);
    const second = lintEditorialPlan(input);
    expect(second).toEqual(first);
    expect(first.pass).toBe(false);
    expect(first.findings.map((f) => f.rule)).toEqual(
      expect.arrayContaining([
        'opening-hook',
        'timeline-gap',
        'timeline-overlap',
        'static-hold',
        'micro-flash',
        'caption-lines',
        'reading-speed',
        'transition-hygiene',
        'aspect-ratio',
      ]),
    );
    expect(first.score).toBe(Math.max(0, 100 - first.fixCount * 20 - first.considerCount * 4));
  });

  it('accepts OnSet scenes with duration_seconds and nested storyboard shots', () => {
    const scenes = lintEditorialPlan({
      scenes: [
        { id: 'a', duration_seconds: 1.5, text: 'Opening hook' },
        { id: 'b', duration_seconds: 1.5, visual_notes: 'zoom change' },
      ],
    });
    expect(scenes.pass).toBe(true);
    expect(scenes.findings).toEqual([]);

    const storyboard = lintEditorialPlan({
      storyboard: {
        aspect_ratio: '9:16',
        shots: [{ id: 'a', start: 0, end: 2, hook: 'Bold promise', aspect_ratio: '9:16' }],
      },
    });
    expect(storyboard.pass).toBe(true);
    expect(storyboard.aspectRatio).toBe('9:16');
  });

  it('returns a structured failure instead of throwing for an empty plan', () => {
    const result = lintEditorialPlan(null);
    expect(result.pass).toBe(false);
    expect(result.score).toBe(80);
    expect(result.findings[0]).toMatchObject({ severity: 'FIX', rule: 'plan-shape' });
  });

  it('integrates cut-geometry and monotonic readings checks into plan-lint for Argus preflight', () => {
    const result = lintEditorialPlan({
      aspectRatio: '16:9',
      durationSec: 6,
      hero: 'desk',
      regions: [
        {
          id: 'desk',
          box: [
            [-5, 0, -0.5],
            [5, 1, 0.5],
          ],
        },
        {
          id: 'off',
          box: [
            [25, 0, 0],
            [26, 1, 1],
          ],
        },
      ],
      runs: [{ name: 'clock', order: 'up', unit: 's' }],
      shots: [
        {
          id: 's1',
          startSec: 0,
          endSec: 2,
          hook: true,
          camera: { position: [0, 2, 5], target: [0, 0.5, 0], fov: 45 },
          must_see: ['off'],
          readings: [{ run: 'clock', from: 10, to: 15 }],
        },
        {
          id: 's2',
          startSec: 2,
          endSec: 4,
          camera: { position: [0.2, 2, 5.1], target: [0, 0.5, 0], fov: 44 },
          readings: [{ run: 'clock', from: 12, to: 20 }],
        },
        {
          id: 's3',
          startSec: 4,
          endSec: 6,
          camera: { position: [0, 2, -5], target: [0, 0.5, 0], fov: 45 },
          readings: [{ run: 'clock', from: 20, to: 25 }],
        },
      ],
    });
    expect(result.pass).toBe(false);
    const rules = result.findings.map((f) => f.rule);
    expect(rules).toEqual(
      expect.arrayContaining(['must-see-out-of-frame', 'cut-close-framing', 'cut-axis-crossed', 'reading_back']),
    );
  });
});
