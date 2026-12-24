import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { buildLegibilitySampleScript } from './film_browser_scripts';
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
                __onsetQaWrap: true,
                value: {
                  t: idx * 0.2,
                  frame: idx * 6,
                  items: [
                    makeItem('#webgl-title', '3D Title', 500, 300, 420, 60, { em_height_px: 42, source: 'hook' }),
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

    const res = await probeLegibility({
      sceneDir: dir,
      durationSeconds: 1,
      sampleHz: 5,
      connect: async () => fakeTransport,
    });
    expect(res.report.ok).toBe(true);
    expect(res.report.items[0]!.source).toBe('hook');
  });

  it('splits read windows per continuous appearance and on text change for reused DOM elements', () => {
    const mk = (t: number, text: string, em: number, sq = 0.95): LegibilitySample => ({
      t,
      frame: Math.round(t * 30),
      items: [makeItem('#title', text, 400, 300, 420, 60, { em_height_px: em, aspect_squash: sq })],
    });
    const samples: LegibilitySample[] = [
      mk(0.0, 'First', 10, 0.3),
      mk(0.2, 'First', 48),
      mk(0.5, 'First', 48),
      mk(0.8, 'First', 48),
      mk(1.0, 'First', 10, 0.3),
      { t: 2.0, frame: 60, items: [] },
      { t: 3.0, frame: 90, items: [] },
      mk(4.0, 'First', 10, 0.3),
      mk(4.2, 'First', 48),
      mk(4.5, 'First', 48),
      mk(4.8, 'First', 48),
      mk(5.0, 'First', 10, 0.3),
      // Immediate text swap on the same #title element without an empty gap
      mk(5.2, 'Second', 10, 0.3),
      mk(5.4, 'Second', 46),
      mk(5.7, 'Second', 46),
      mk(6.0, 'Second', 46),
      mk(6.2, 'Second', 10, 0.3),
    ];
    const report = analyzeLegibility(samples, { widthPx: 1920, heightPx: 1080 });
    expect(report.ok).toBe(true);
    expect(report.items_evaluated).toBe(3);
    expect(report.issues).toEqual([]);
  });

  it('samples long compositions at full requested sampleHz by default and reports explicit caps honestly', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-leg-long-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'index.html'), '<html><body></body></html>', 'utf8');

    const makeTransport = () => {
      const listeners = new Set<(m: string, p: Record<string, unknown>, s?: string) => void>();
      const sampledTimes: number[] = [];
      const transport: CDPTransport = {
        async send(method, params, sessionId) {
          if (method === 'Target.createTarget') return { targetId: 't1' };
          if (method === 'Target.attachToTarget') return { sessionId: 's1' };
          if (method === 'Page.navigate') {
            setTimeout(() => {
              for (const fn of listeners) fn('Page.loadEventFired', {}, sessionId);
            }, 2);
            return { frameId: 'f1' };
          }
          if (method === 'Runtime.evaluate') {
            const expr = String(params?.expression ?? '');
            if (expr.includes('buildReady')) return { result: { value: { ok: true, timedOut: false, errors: [] } } };
            const m = /const atSeconds = ([0-9.]+);/.exec(expr);
            const t = m ? Number(m[1]) : 0;
            sampledTimes.push(t);
            const items =
              t >= 0.05 && t <= 0.45
                ? [makeItem('#brief-tiny', 'Tiny Flash', 400, 300, 180, 20, { em_height_px: 16, aspect_squash: 1 })]
                : [];
            return {
              result: {
                value: { __onsetQaWrap: true, value: { t, frame: Math.round(t * 30), items }, errors: [] },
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
      return { transport, sampledTimes };
    };

    // Uncapped default: 60s @ 6Hz => 361 samples, catches brief 0.05-0.45s 16px text
    const full = makeTransport();
    const fullRes = await probeLegibility({
      sceneDir: dir,
      durationSeconds: 60,
      sampleHz: 6,
      connect: async () => full.transport,
    });
    expect(full.sampledTimes).toHaveLength(361);
    expect(fullRes.report.ok).toBe(false);
    expect(fullRes.report.sample_hz).toBe(6);
    expect(fullRes.report.sampling_capped).toBeUndefined();
    expect(fullRes.report.issues[0]!.code).toBe('legibility.too_small');

    // Explicit cap: maxSamples=120 => reports sampling_capped=true and actual effective Hz
    const capped = makeTransport();
    const cappedRes = await probeLegibility({
      sceneDir: dir,
      durationSeconds: 60,
      sampleHz: 6,
      maxSamples: 120,
      connect: async () => capped.transport,
    });
    expect(capped.sampledTimes).toHaveLength(120);
    expect(cappedRes.report.sampling_capped).toBe(true);
    expect(cappedRes.report.requested_sample_hz).toBe(6);
    expect(cappedRes.report.sample_hz).toBeLessThan(2.5);
    expect(cappedRes.report.summary).toContain('采样受限');
  });

  it('computes identical projection metrics for individual CSS scale and transform: scale() on self and ancestor', async () => {
    class FakePoint {
      constructor(
        public x = 0,
        public y = 0,
        public z = 0,
        public w = 1,
      ) {}
    }
    class FakeMatrix {
      m: number[];
      constructor(init?: string) {
        this.m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        if (init && init.startsWith('matrix(')) {
          const v = init.slice(7, -1).split(',').map(Number);
          this.m = [v[0]!, v[1]!, 0, 0, v[2]!, v[3]!, 0, 0, 0, 0, 1, 0, v[4]!, v[5]!, 0, 1];
        }
      }
      multiplySelf(o: FakeMatrix) {
        const a = this.m;
        const b = o.m;
        const out = new Array<number>(16).fill(0);
        for (let col = 0; col < 4; col++) {
          for (let row = 0; row < 4; row++) {
            out[col * 4 + row] =
              a[row]! * b[col * 4]! +
              a[4 + row]! * b[col * 4 + 1]! +
              a[8 + row]! * b[col * 4 + 2]! +
              a[12 + row]! * b[col * 4 + 3]!;
          }
        }
        this.m = out;
        return this;
      }
      translateSelf(tx: number, ty: number, tz = 0) {
        const t = new FakeMatrix();
        t.m[12] = tx;
        t.m[13] = ty;
        t.m[14] = tz;
        return this.multiplySelf(t);
      }
      scaleSelf(sx: number, sy: number, sz = 1) {
        const s = new FakeMatrix();
        s.m[0] = sx;
        s.m[5] = sy;
        s.m[10] = sz;
        return this.multiplySelf(s);
      }
      rotateAxisAngleSelf(ax: number, ay: number, az: number, deg: number) {
        const len = Math.hypot(ax, ay, az) || 1;
        const [x, y, z] = [ax / len, ay / len, az / len];
        const rad = (deg * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const t = 1 - c;
        const r = new FakeMatrix();
        r.m = [
          t * x * x + c,
          t * x * y + s * z,
          t * x * z - s * y,
          0,
          t * x * y - s * z,
          t * y * y + c,
          t * y * z + s * x,
          0,
          t * x * z + s * y,
          t * y * z - s * x,
          t * z * z + c,
          0,
          0,
          0,
          0,
          1,
        ];
        return this.multiplySelf(r);
      }
      transformPoint(p: FakePoint) {
        const m = this.m;
        return new FakePoint(
          m[0]! * p.x + m[4]! * p.y + m[8]! * p.z + m[12]! * p.w,
          m[1]! * p.x + m[5]! * p.y + m[9]! * p.z + m[13]! * p.w,
          m[2]! * p.x + m[6]! * p.y + m[10]! * p.z + m[14]! * p.w,
          m[3]! * p.x + m[7]! * p.y + m[11]! * p.z + m[15]! * p.w,
        );
      }
    }

    const evalDom = async (parentStyle: Record<string, string>, elStyle: Record<string, string>) => {
      const textNode = { nodeType: 3, nodeValue: 'Scaled Text', nextSibling: null };
      const body: Record<string, unknown> = {
        nodeType: 1,
        tagName: 'BODY',
        id: '',
        offsetWidth: 1920,
        offsetHeight: 1080,
        offsetLeft: 0,
        offsetTop: 0,
        offsetParent: null,
        parentElement: null,
        firstChild: null,
        firstElementChild: null,
        nextSibling: null,
        nextElementSibling: null,
        previousElementSibling: null,
        getAttribute: () => null,
        closest: () => null,
      };
      const parentEl: Record<string, unknown> = {
        ...body,
        tagName: 'DIV',
        id: 'wrap',
        offsetWidth: 400,
        offsetHeight: 100,
        parentElement: body,
        offsetParent: body,
      };
      const textEl: Record<string, unknown> = {
        ...body,
        tagName: 'DIV',
        id: 'label',
        offsetWidth: 400,
        offsetHeight: 60,
        parentElement: parentEl,
        offsetParent: parentEl,
        firstChild: textNode,
        getBoundingClientRect: () => ({ left: 200, top: 200, right: 300, bottom: 215, width: 100, height: 15 }),
      };
      parentEl.firstElementChild = textEl;
      body.firstElementChild = parentEl;
      const styles = new Map<unknown, Record<string, string>>([
        [
          body,
          {
            display: 'block',
            visibility: 'visible',
            opacity: '1',
            transform: 'none',
            translate: 'none',
            rotate: 'none',
            scale: 'none',
            perspective: 'none',
            transformStyle: 'flat',
            transformOrigin: '960px 540px 0px',
            perspectiveOrigin: '960px 540px',
          },
        ],
        [
          parentEl,
          {
            display: 'block',
            visibility: 'visible',
            opacity: '1',
            transform: 'none',
            translate: 'none',
            rotate: 'none',
            scale: 'none',
            perspective: 'none',
            transformStyle: 'flat',
            transformOrigin: '200px 50px 0px',
            perspectiveOrigin: '200px 50px',
            ...parentStyle,
          },
        ],
        [
          textEl,
          {
            display: 'block',
            visibility: 'visible',
            opacity: '1',
            fontSize: '48px',
            transform: 'none',
            translate: 'none',
            rotate: 'none',
            scale: 'none',
            perspective: 'none',
            transformStyle: 'flat',
            transformOrigin: '200px 30px 0px',
            perspectiveOrigin: '200px 30px',
            ...elStyle,
          },
        ],
      ]);
      const ctx = {
        window: { innerWidth: 1920, innerHeight: 1080, dispatchEvent: () => {} },
        document: {
          body,
          documentElement: {},
          createRange: () => ({
            selectNodeContents: () => {},
            getClientRects: () => [{ left: 200, top: 200, right: 300, bottom: 215, width: 100, height: 15 }],
          }),
        },
        CustomEvent: class {
          constructor(
            public type: string,
            public init?: unknown,
          ) {}
        },
        DOMMatrix: FakeMatrix,
        DOMPoint: FakePoint,
        getComputedStyle: (el: unknown) => styles.get(el) ?? styles.get(body)!,
        requestAnimationFrame: (cb: () => void) => cb(),
      };
      const sample = (await vm.runInNewContext(buildLegibilitySampleScript(0, 0), ctx)) as LegibilitySample;
      return sample.items[0]!;
    };

    const selfIndiv = await evalDom({}, { scale: '0.25' });
    const selfTf = await evalDom({}, { transform: 'matrix(0.25, 0, 0, 0.25, 0, 0)' });
    expect(selfIndiv.em_height_px).toBeCloseTo(12, 3);
    expect(selfIndiv.em_height_px).toBeCloseTo(selfTf.em_height_px!, 5);
    expect(selfIndiv.scale_x).toBeCloseTo(selfTf.scale_x!, 5);
    expect(selfIndiv.scale_y).toBeCloseTo(selfTf.scale_y!, 5);

    const ancIndiv = await evalDom({ scale: '0.25' }, {});
    const ancTf = await evalDom({ transform: 'matrix(0.25, 0, 0, 0.25, 0, 0)' }, {});
    expect(ancIndiv.em_height_px).toBeCloseTo(12, 3);
    expect(ancIndiv.em_height_px).toBeCloseTo(ancTf.em_height_px!, 5);
    expect(ancIndiv.scale_y).toBeCloseTo(ancTf.scale_y!, 5);

    // Verify 48px * 0.25 = 12px triggers legibility.too_small
    const report = analyzeLegibility([{ t: 0, frame: 0, items: [selfIndiv] }], { widthPx: 1920, heightPx: 1080 });
    expect(report.ok).toBe(false);
    expect(report.issues[0]!.code).toBe('legibility.too_small');
  });
});
