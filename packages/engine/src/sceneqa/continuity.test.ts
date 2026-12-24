import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeContinuity,
  type ContinuitySample,
  extractMotionTracks,
  probeContinuity,
  type TrackedElement,
} from './continuity';
import type { CDPTransport } from './types';

function box(
  id: string,
  left: number,
  top: number,
  width: number,
  height: number,
  extra: Partial<TrackedElement> = {},
): TrackedElement {
  return {
    id,
    kind: extra.kind ?? 'box',
    rect: { left, top, right: left + width, bottom: top + height, width, height },
    opacity: extra.opacity ?? 1,
    ...extra,
  };
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('analyzeContinuity', () => {
  it('flags slideshow hard cuts as bare with carry_score = 0', () => {
    const bg = box('#bg', 0, 0, 1920, 1080);
    const samples: ContinuitySample[] = [];
    for (let i = 0; i <= 15; i++) {
      const t = Number((i * 0.2).toFixed(2));
      const beat = t < 1.0 ? 1 : t < 2.0 ? 2 : 3;
      samples.push({
        t,
        frame: Math.round(t * 30),
        elements: [
          bg,
          box(`#slide-${beat}-title`, 200, 180, 700, 120, { kind: 'text' }),
          box(`#slide-${beat}-card`, 200, 360, 800, 420, { kind: 'box' }),
        ],
      });
    }
    const report = analyzeContinuity(samples, { widthPx: 1920, heightPx: 1080 });
    expect(report.considered_boundaries).toBe(2);
    expect(report.bare_count).toBe(2);
    expect(report.carried_count).toBe(0);
    expect(report.carry_score).toBe(0);
    expect(report.ok).toBe(false);
    expect(report.beat_durations_seconds).toHaveLength(3);
  });

  it('credits morphing and translating carry elements across beat boundaries', () => {
    const bg = box('#bg', 0, 0, 1920, 1080);
    const samples: ContinuitySample[] = [];
    for (let i = 0; i <= 15; i++) {
      const t = Number((i * 0.2).toFixed(2));
      const beat = t < 1.0 ? 1 : t < 2.0 ? 2 : 3;
      const heroX = beat === 1 ? 220 : beat === 2 ? 980 : 540;
      const heroW = beat === 1 ? 260 : beat === 2 ? 420 : 620;
      samples.push({
        t,
        frame: Math.round(t * 30),
        elements: [
          bg,
          box('#hero-orb', heroX, 340, heroW, 240, { kind: 'svg' }),
          box(`#beat-${beat}-heading`, 160, 120, 900, 140, { kind: 'text' }),
          box(`#beat-${beat}-panel`, 160, 620, 1200, 260, { kind: 'box' }),
        ],
      });
    }
    const report = analyzeContinuity(samples, { widthPx: 1920, heightPx: 1080 });
    expect(report.considered_boundaries).toBe(2);
    expect(report.carried_count).toBe(2);
    expect(report.bare_count).toBe(0);
    expect(report.carry_score).toBe(1);
    expect(report.ok).toBe(true);
    expect(report.boundaries[0]!.carried_ids).toContain('#hero-orb');
  });

  it('classifies static framing container swaps as anchored (0.5 credit)', () => {
    const frameShell = box('#window-chrome', 140, 80, 1640, 120, { kind: 'box' });
    const samples: ContinuitySample[] = [];
    for (let i = 0; i <= 10; i++) {
      const t = Number((i * 0.2).toFixed(2));
      const beat = t < 1.0 ? 1 : 2;
      samples.push({
        t,
        frame: Math.round(t * 30),
        elements: [frameShell, box(`#content-${beat}`, 200, 260, 1500, 660, { kind: 'box' })],
      });
    }
    const report = analyzeContinuity(samples);
    expect(report.considered_boundaries).toBe(1);
    expect(report.anchored_count).toBe(1);
    expect(report.carry_score).toBe(0.5);
    expect(report.ok).toBe(true);
    expect(report.boundaries[0]!.classification).toBe('anchored');
  });

  it('recognizes in-place shape morph via morph_signature as carried', () => {
    const samples: ContinuitySample[] = [];
    for (let i = 0; i <= 10; i++) {
      const t = Number((i * 0.2).toFixed(2));
      const beat = t < 1.0 ? 1 : 2;
      samples.push({
        t,
        frame: Math.round(t * 30),
        elements: [
          box('#badge', 760, 420, 320, 180, {
            morph_signature: beat === 1 ? '50%|1.8' : '12px|1.8',
          }),
          box(`#copy-${beat}`, 200, 150, 1400, 220, { kind: 'text' }),
        ],
      });
    }
    const report = analyzeContinuity(samples);
    expect(report.carried_count).toBe(1);
    expect(report.carry_score).toBe(1);
  });

  it('exempts end cards and intentional staccato hit bursts from penalty', () => {
    const samples: ContinuitySample[] = [];
    // 0.0-1.0 Beat A; 1.0->1.4->1.8->2.2 staccato burst (4 cuts spaced 0.4s); 2.2-4.4 Beat B; 4.4-5.0 End card
    for (let i = 0; i <= 50; i++) {
      const t = Number((i * 0.1).toFixed(2));
      let id = 'beat-a';
      if (t >= 1.0 && t < 1.4) id = 'hit-1';
      else if (t >= 1.4 && t < 1.8) id = 'hit-2';
      else if (t >= 1.8 && t < 2.2) id = 'hit-3';
      else if (t >= 2.2 && t < 4.5) id = 'beat-b';
      else if (t >= 4.5) id = 'logo-end-card';
      samples.push({
        t,
        frame: Math.round(t * 30),
        elements: [box(`#${id}`, 300, 240, 1200, 560)],
      });
    }
    const report = analyzeContinuity(samples);
    const staccato = report.boundaries.filter((b) => b.exempt === 'staccato_burst');
    const endCard = report.boundaries.filter((b) => b.exempt === 'end_card');
    expect(staccato.length).toBeGreaterThanOrEqual(3);
    expect(endCard.length).toBe(1);
    expect(report.considered_boundaries).toBe(0);
    expect(report.carry_score).toBe(1);
    expect(report.ok).toBe(true);
  });

  it('does not misclassify sequential full-screen images as background and detects bare hard cuts', () => {
    const samples: ContinuitySample[] = [];
    for (let i = 0; i <= 15; i++) {
      const t = Number((i * 0.2).toFixed(2));
      const idx = t < 1.0 ? 1 : t < 2.0 ? 2 : 3;
      samples.push({
        t,
        frame: Math.round(t * 30),
        elements: [box(`#fullscreen-photo-${idx}`, 0, 0, 1920, 1080, { kind: 'img' })],
      });
    }
    const report = analyzeContinuity(samples, { widthPx: 1920, heightPx: 1080 });
    expect(report.considered_boundaries).toBe(2);
    expect(report.bare_count).toBe(2);
    expect(report.carry_score).toBe(0);
    expect(report.ok).toBe(false);
  });

  it('still filters explicitly tagged partial-duration background elements', () => {
    const samples: ContinuitySample[] = [];
    for (let i = 0; i <= 10; i++) {
      const t = Number((i * 0.2).toFixed(2));
      const beat = t < 1.0 ? 1 : 2;
      samples.push({
        t,
        frame: Math.round(t * 30),
        elements: [
          box(`#bg-${beat}`, 0, 0, 1920, 1080, { is_background: true }),
          box('#hero', beat === 1 ? 200 : 900, 300, 300, 200, { kind: 'svg' }),
          box(`#copy-${beat}`, 200, 100, 900, 140, { kind: 'text' }),
        ],
      });
    }
    const report = analyzeContinuity(samples, { widthPx: 1920, heightPx: 1080 });
    expect(report.carried_count).toBe(1);
    expect(report.carry_score).toBe(1);
    expect(report.boundaries[0]!.exiting_ids).not.toContain('#bg-1');
    expect(report.boundaries[0]!.entering_ids).not.toContain('#bg-2');
  });

  it('extractMotionTracks filters stationary backgrounds and normalizes coordinates to 1080p', () => {
    const samples: ContinuitySample[] = [
      { t: 0, frame: 0, elements: [box('#bg', 0, 0, 960, 540), box('#pill', 100, 200, 100, 50)] },
      { t: 0.5, frame: 15, elements: [box('#bg', 0, 0, 960, 540), box('#pill', 400, 200, 100, 50)] },
    ];
    const tracks = extractMotionTracks(samples, 960, 540);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]!.id).toBe('#pill');
    // 540p -> 1080p 2x scale: center x=150 -> 300, x=450 -> 900
    expect(tracks[0]!.samples[0]!.x).toBe(300);
    expect(tracks[0]!.samples[1]!.x).toBe(900);
  });

  it('runs probeContinuity through a mocked CDP transport', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-cont-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body>ok</body></html>', 'utf8');

    const listeners = new Set<(m: string, p: Record<string, unknown>, s?: string) => void>();
    let sampleCall = 0;
    const fakeTransport: CDPTransport = {
      async send(method, params, sessionId) {
        if (method === 'Target.createTarget') return { targetId: 't1' };
        if (method === 'Target.attachToTarget') return { sessionId: 's1' };
        if (method === 'Page.navigate') {
          setTimeout(() => {
            for (const fn of listeners) fn('Page.loadEventFired', {}, sessionId);
          }, 5);
          return { frameId: 'f1' };
        }
        if (method === 'Runtime.evaluate') {
          const expr = String(params?.expression ?? '');
          if (expr.includes('buildReady')) return { result: { value: { ok: true, timedOut: false } } };
          const idx = sampleCall++;
          const t = Number((idx * 0.25).toFixed(2));
          const beat = t < 1.0 ? 1 : 2;
          return {
            result: {
              value: {
                __onsetQaWrap: true,
                value: {
                  t,
                  frame: Math.round(t * 30),
                  elements: [
                    box('#hero', beat === 1 ? 200 : 900, 300, 300, 200, { kind: 'svg' }),
                    box(`#text-${beat}`, 150, 100, 1100, 150, { kind: 'text' }),
                  ],
                },
                errors: [],
              },
            },
          };
        }
        return {};
      },
      onEvent(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async close() {},
    };

    const res = await probeContinuity({
      sceneDir: dir,
      durationSeconds: 2,
      sampleHz: 4,
      connect: async () => fakeTransport,
    });
    expect(res.report.ok).toBe(true);
    expect(res.report.carried_count).toBe(1);
    expect(res.tracks.some((tr) => tr.id === '#hero')).toBe(true);
  });
});
