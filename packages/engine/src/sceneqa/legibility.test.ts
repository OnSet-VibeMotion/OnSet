import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeLegibility,
  type LegibilitySample,
  parseOverlaySafeZones,
  probeLegibility,
  type RawLegibleItem,
} from './legibility';
import type { CDPTransport } from './types';

function makeItem(
  id: string,
  text: string,
  left: number,
  top: number,
  width: number,
  height: number,
  extra: Partial<RawLegibleItem> = {},
): RawLegibleItem {
  return {
    id,
    text,
    rect: { left, top, right: left + width, bottom: top + height, width, height },
    em_height_px: extra.em_height_px ?? 48,
    aspect_squash: extra.aspect_squash ?? 1,
    opacity: extra.opacity ?? 1,
    ...extra,
  };
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('legibility evaluator', () => {
  it('passes crisp in-frame text outside overlay safe zones', () => {
    const samples: LegibilitySample[] = [0, 0.2, 0.4, 0.6, 0.8, 1.0].map((t, idx) => ({
      t,
      frame: idx * 6,
      items: [
        makeItem('#headline', 'Launch Day', 320, 220, 640, 84, { em_height_px: 56, aspect_squash: 0.92 }),
        makeItem('#caption', 'Subtitle copy', 360, 920, 1200, 60, {
          em_height_px: 36,
          aspect_squash: 1,
          role: 'subtitle',
        }),
      ],
    }));
    const report = analyzeLegibility(samples, { widthPx: 1920, heightPx: 1080 });
    expect(report.ok).toBe(true);
    expect(report.items_evaluated).toBe(2);
    expect(report.failed_count).toBe(0);
    expect(report.issues).toEqual([]);
  });

  it('flags tiny text (<24px at 1080p), squashed perspective (<0.6), out-of-frame, and safe-zone collision', () => {
    const samples: LegibilitySample[] = [0, 0.25, 0.5, 0.75, 1.0].map((t, idx) => ({
      t,
      frame: idx * 8,
      items: [
        makeItem('#tiny-3d', 'Distant Label', 400, 300, 180, 20, { em_height_px: 16, aspect_squash: 0.95 }),
        makeItem('#squashed-3d', 'Side Wall Text', 500, 420, 120, 64, {
          em_height_px: 42,
          scale_x: 0.28,
          scale_y: 1.0,
          aspect_squash: undefined,
        }),
        makeItem('#clipped', 'Edge Title', 1800, 200, 280, 72, { em_height_px: 44, aspect_squash: 1 }),
        makeItem('#in-sub-band', 'Body Over Subtitle', 300, 900, 600, 80, { em_height_px: 40, aspect_squash: 1 }),
      ],
    }));
    const report = analyzeLegibility(samples, { widthPx: 1920, heightPx: 1080 });
    expect(report.ok).toBe(false);
    expect(report.failed_count).toBe(4);
    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain('legibility.too_small');
    expect(codes).toContain('legibility.aspect_squash');
    expect(codes).toContain('legibility.out_of_frame');
    expect(codes).toContain('legibility.safe_zone_collision');
  });

  it('ignores transient entrance scale-in outside the trimmed read window', () => {
    const samples: LegibilitySample[] = [
      // t=0.0 entrance tiny scale-in; steady read window 0.2..0.8 is crisp; t=1.0 exit fade-out
      {
        t: 0.0,
        frame: 0,
        items: [makeItem('#title', 'Intro', 400, 300, 200, 14, { em_height_px: 10, aspect_squash: 0.3 })],
      },
      {
        t: 0.2,
        frame: 6,
        items: [makeItem('#title', 'Intro', 400, 300, 500, 64, { em_height_px: 52, aspect_squash: 0.95 })],
      },
      {
        t: 0.5,
        frame: 15,
        items: [makeItem('#title', 'Intro', 400, 300, 500, 64, { em_height_px: 52, aspect_squash: 0.95 })],
      },
      {
        t: 0.8,
        frame: 24,
        items: [makeItem('#title', 'Intro', 400, 300, 500, 64, { em_height_px: 52, aspect_squash: 0.95 })],
      },
      {
        t: 1.0,
        frame: 30,
        items: [makeItem('#title', 'Intro', 400, 300, 200, 14, { em_height_px: 10, aspect_squash: 0.3 })],
      },
    ];
    const report = analyzeLegibility(samples, { widthPx: 1920, heightPx: 1080 });
    expect(report.ok).toBe(true);
    expect(report.items[0]!.min_em_height_1080p).toBe(52);
  });

  it('parses custom overlay safe zones (object and tuple forms) and catches PiP collisions', () => {
    const zones = parseOverlaySafeZones(
      JSON.stringify([
        { name: 'subtitle', rect: [0, 0.82, 1, 1], exempt_roles: ['subtitle'] },
        { name: 'speaker_pip', rect: [0.72, 0.65, 0.98, 0.95] },
      ]),
    );
    expect(zones).toHaveLength(2);
    expect(parseOverlaySafeZones('[[0, 0.82, 1, 1]]')[0]!.name).toBe('zone-1');
    expect(() => parseOverlaySafeZones('[[0.9, 0.1, 0.2, 0.5]]')).toThrow(/x0 < x1/);

    const report = analyzeLegibility(
      [{ t: 0.5, frame: 15, items: [makeItem('#pip-clash', 'KPI +42%', 1420, 740, 360, 120, { em_height_px: 48 })] }],
      { widthPx: 1920, heightPx: 1080, safeZones: zones },
    );
    expect(report.ok).toBe(false);
    expect(report.issues[0]!.code).toBe('legibility.safe_zone_collision');
    expect(report.issues[0]!.metric.zone).toBe('speaker_pip');
  });

  it('runs probeLegibility through a mocked CDP transport', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-leg-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body><h1>Hello</h1></body></html>', 'utf8');

    const listeners = new Set<(m: string, p: Record<string, unknown>, s?: string) => void>();
    let calls = 0;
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
          const idx = calls++;
          return {
            result: {
              value: {
                t: idx * 0.2,
                frame: idx * 6,
                items: [makeItem('#webgl-title', '3D Title', 500, 300, 420, 60, { em_height_px: 42, source: 'hook' })],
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

    const res = await probeLegibility({
      sceneDir: dir,
      durationSeconds: 1,
      sampleHz: 5,
      connect: async () => fakeTransport,
    });
    expect(res.report.ok).toBe(true);
    expect(res.report.items[0]!.source).toBe('hook');
  });
});
