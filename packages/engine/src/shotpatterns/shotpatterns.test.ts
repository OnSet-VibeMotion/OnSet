import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as assets from '../assets';
import * as determinism from '../determinism';
import {
  DISNEY_PRINCIPLES,
  DISNEY_TIMING_BUDGET_MS,
  getDisneyPrinciple,
  getShotPattern,
  listDisneyPrinciples,
  listShotPatternCategories,
  listShotPatterns,
  normalizeRatio,
  SHOT_PATTERN_CATEGORIES,
  SHOT_PATTERNS,
  searchShotPatterns,
} from './index';

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('shotpatterns catalog integrity', () => {
  it('contains >= 64 unique valid patterns across all 7 required categories', () => {
    expect(SHOT_PATTERNS.length).toBeGreaterThanOrEqual(64);

    const ids = new Set<string>();
    for (const p of SHOT_PATTERNS) {
      expect(p.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)+$/);
      expect(ids.has(p.id), `duplicate pattern id: ${p.id}`).toBe(false);
      ids.add(p.id);

      expect(p.title.zh.trim()).not.toBe('');
      expect(p.title.en.trim()).not.toBe('');
      expect(p.summary.zh.trim()).not.toBe('');
      expect(p.summary.en.trim()).not.toBe('');
      expect(p.intents.length, `${p.id} intents`).toBeGreaterThanOrEqual(4);
      expect(p.supportedRatios.length, `${p.id} ratios`).toBeGreaterThan(0);
      expect(p.recommendedDurationSec[0]).toBeGreaterThan(0);
      expect(p.recommendedDurationSec[1]).toBeGreaterThan(p.recommendedDurationSec[0]);
      expect(p.disneyPrinciples.length, `${p.id} disneyPrinciples`).toBeGreaterThanOrEqual(2);
      for (const dp of p.disneyPrinciples) {
        expect(getDisneyPrinciple(dp), `${p.id} invalid disneyPrinciple ${dp}`).toBeDefined();
      }
      expect(p.motionTokens.easing.trim()).not.toBe('');
      expect(p.motionTokens.staggerMs).toBeGreaterThanOrEqual(0);
      expect(p.motionTokens.anticipationMs).toBeGreaterThanOrEqual(0);
      expect(p.motionTokens.settleMs).toBeGreaterThan(0);
      expect(p.layoutSpec.safeZones).toContain('main_content');
      expect(p.layoutSpec.focalAnchor.trim()).not.toBe('');
      expect(p.layoutSpec.maxTextDensity.trim()).not.toBe('');
    }

    const categories = listShotPatternCategories();
    expect(categories).toHaveLength(7);
    const byCat = new Map(categories.map((c) => [c.id, c.count]));
    expect(byCat.get('ai-agents')).toBeGreaterThanOrEqual(8);
    expect(byCat.get('ui-product')).toBeGreaterThanOrEqual(8);
    expect(byCat.get('data-finance')).toBeGreaterThanOrEqual(8);
    expect(byCat.get('algorithms-systems')).toBeGreaterThanOrEqual(10);
    expect(byCat.get('science-math')).toBeGreaterThanOrEqual(8);
    expect(byCat.get('narrative-editorial')).toBeGreaterThanOrEqual(10);
    expect(byCat.get('storytelling-transitions')).toBeGreaterThanOrEqual(12);
    expect(categories.reduce((sum, c) => sum + c.count, 0)).toBe(SHOT_PATTERNS.length);
  });

  it('guarantees every scaffoldSnippet is 100% offline deterministic and passes OnSet determinism scanner', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-shotpatterns-det-'));
    temps.push(dir);
    // Provide placeholder local helper files referenced by offline snippets.
    for (const helper of ['onset-scene.js', 'scene-kit.js', 'game-feel.js', 'camera-rig.js', 'proc-layout.js']) {
      fs.writeFileSync(path.join(dir, helper), '// offline helper\n');
    }

    for (const p of SHOT_PATTERNS) {
      const code = p.scaffoldSnippet;
      expect(code, `${p.id} must use window.SceneKit / onset-scene.js`).toContain('onset-scene.js');
      expect(code, `${p.id} must reference scene-kit.js`).toContain('scene-kit.js');
      expect(code, `${p.id} must wire host seek paths`).toContain('window.__timelines');
      expect(code, `${p.id} must listen to hf-seek`).toContain("addEventListener('hf-seek'");
      expect(code, `${p.id} must attach GSAP timeline when present`).toContain('K.attach(tl, render)');
      expect(code, `${p.id} must use width_px/height_px instead of S.width/S.height`).not.toMatch(
        /\bS\.(?:width|height)\b/,
      );
      expect(code, `${p.id} must not use Math.random()`).not.toMatch(/Math\.random\s*\(/);
      expect(code, `${p.id} must not use wall clock`).not.toMatch(/\b(?:Date\.now|performance\.now|new\s+Date)\s*\(/);
      expect(code, `${p.id} must not use rAF or setInterval`).not.toMatch(
        /\b(?:requestAnimationFrame|setInterval)\s*\(/,
      );
      expect(code, `${p.id} must not use infinite repeat`).not.toMatch(/\brepeat\s*:\s*-\s*1\b/);
      // Strip the standard W3C SVG DOM namespace literal before asserting zero remote URLs.
      const withoutSvgNs = code.replaceAll('http://www.w3.org/2000/svg', '');
      expect(withoutSvgNs, `${p.id} must not contain remote @import or remote URLs`).not.toMatch(
        /@import|https?:\/\/|fonts\.googleapis\.com/i,
      );

      fs.writeFileSync(path.join(dir, `${p.id}.html`), `<!doctype html><html><body>\n${code}\n</body></html>\n`);
    }

    const report = determinism.scan(dir);
    expect(report.findings, 'determinism scanner findings across all snippets').toEqual([]);
  });
});

describe('Disney 12 animation principles specification', () => {
  it('encodes all 12 principles numbered 1..12 with quantitative rules and timing budgets', () => {
    const all = listDisneyPrinciples();
    expect(all).toHaveLength(12);
    expect(DISNEY_PRINCIPLES).toHaveLength(12);
    expect(all.map((p) => p.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

    for (const p of all) {
      expect(p.title.zh.trim()).not.toBe('');
      expect(p.title.en.trim()).not.toBe('');
      expect(p.summary.zh.trim()).not.toBe('');
      expect(p.summary.en.trim()).not.toBe('');
      expect(p.quantitativeRules.length).toBeGreaterThanOrEqual(3);
      expect(p.onsetImplementation.trim()).not.toBe('');
      expect(p.motionKitApis.length).toBeGreaterThanOrEqual(1);
      expect(p.antiPatterns.length).toBeGreaterThanOrEqual(1);
    }

    expect(DISNEY_TIMING_BUDGET_MS.micro.minMs).toBe(150);
    expect(DISNEY_TIMING_BUDGET_MS.micro.maxMs).toBe(250);
    expect(DISNEY_TIMING_BUDGET_MS.reveal.minMs).toBe(350);
    expect(DISNEY_TIMING_BUDGET_MS.reveal.maxMs).toBe(550);
    expect(DISNEY_TIMING_BUDGET_MS.hero.minMs).toBe(600);
    expect(DISNEY_TIMING_BUDGET_MS.hero.maxMs).toBe(900);
    expect(DISNEY_TIMING_BUDGET_MS.hold.minMs).toBe(800);
  });
});

describe('bilingual intent search & filtering', () => {
  it('ranks relevant patterns first for English intent queries', () => {
    const cases: Array<[string, string]> = [
      ['tool call loop', 'ai-tool-call-loop'],
      ['command palette', 'ui-command-palette-search'],
      ['before after slider', 'ui-before-after-slider'],
      ['kpi counter', 'data-kpi-counter-hero'],
      ['binary search', 'sys-binary-search-partition'],
      ['wave interference', 'sci-wave-interference'],
      ['myth vs fact', 'edit-myth-fact-flip'],
      ['whip pan wipe', 'story-whip-pan-wipe'],
    ];

    for (const [query, expectedTopId] of cases) {
      const hits = searchShotPatterns(query, { limit: 5 });
      expect(hits.length, `query="${query}"`).toBeGreaterThan(0);
      expect(hits[0].pattern.id, `query="${query}" top hit`).toBe(expectedTopId);
    }
  });

  it('ranks relevant patterns first for Chinese intent queries', () => {
    const cases: Array<[string, string]> = [
      ['工具调用循环', 'ai-tool-call-loop'],
      ['前后对比滑块', 'ui-before-after-slider'],
      ['漏斗转化', 'data-funnel-dropoff'],
      ['缓存命中', 'sys-cache-hit-miss'],
      ['公式推导', 'sci-formula-derivation'],
      ['利弊天平', 'edit-pro-con-balance'],
      ['光圈揭示', 'story-iris-aperture-reveal'],
    ];

    for (const [query, expectedTopId] of cases) {
      const hits = searchShotPatterns(query, { limit: 5 });
      expect(hits.length, `query="${query}"`).toBeGreaterThan(0);
      expect(hits[0].pattern.id, `query="${query}" top hit`).toBe(expectedTopId);
    }
  });

  it('supports ratio filtering (including canvas preset aliases), category filtering, exact lookup, and limit', () => {
    expect(normalizeRatio('landscape-16x9')).toBe('16:9');
    expect(normalizeRatio('vertical-9x16')).toBe('9:16');
    expect(normalizeRatio('vertical-3x4')).toBe('3:4');
    expect(normalizeRatio('square-1x1')).toBe('1:1');
    expect(normalizeRatio('\u008516:9\u0085')).toBe('16:9');
    expect(normalizeRatio('invalid')).toBeNull();
    expect(normalizeRatio('constructor')).toBeNull();
    expect(normalizeRatio('__proto__')).toBeNull();
    expect(normalizeRatio('toString')).toBeNull();

    const verticalHits = searchShotPatterns('对比', { ratio: '9:16', limit: 12 });
    expect(verticalHits.length).toBeGreaterThan(0);
    for (const hit of verticalHits) {
      expect(hit.pattern.supportedRatios).toContain('9:16');
    }

    const catFiltered = listShotPatterns({ category: 'science-math', ratio: '16:9' });
    expect(catFiltered.length).toBe(8);
    expect(catFiltered.every((p) => p.category === 'science-math')).toBe(true);

    const zhCatFiltered = listShotPatterns({ category: '算法' });
    expect(zhCatFiltered.length).toBeGreaterThanOrEqual(10);
    expect(zhCatFiltered.every((p) => p.category === 'algorithms-systems')).toBe(true);

    expect(getShotPattern('AI-TOOL-CALL-LOOP')?.id).toBe('ai-tool-call-loop');
    expect(getShotPattern('\u0085ai-tool-call-loop\u0085')?.id).toBe('ai-tool-call-loop');
    expect(getShotPattern('does-not-exist')).toBeUndefined();
    expect(SHOT_PATTERN_CATEGORIES).toHaveLength(7);
  });

  it('routes hf-seek through window.__timelines so saved text/opacity edits survive seeks while normal seeks still render', () => {
    const pattern = getShotPattern('data-kpi-counter-hero')!;
    const scriptMatch = pattern.scaffoldSnippet.match(/<script type="module">([\s\S]*?)<\/script>/);
    expect(scriptMatch).not.toBeNull();
    const moduleCode = scriptMatch![1];

    const elements: Record<string, { style: Record<string, string>; textContent: string }> = {
      kpi: { style: {}, textContent: '' },
      val: { style: {}, textContent: '' },
      lbl: { style: {}, textContent: 'Active Users' },
    };
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const win: Record<string, unknown> = {
      SceneKit: {
        scene: () => ({ width_px: 1920, height_px: 1080, fps: 30, frames: 90 }),
        safeRect: () => ({ left: 80, top: 80, right: 1840, bottom: 1000, width: 1760, height: 920 }),
        clamp: (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v)),
        progress: (f: number, a: number, b: number) => (b <= a ? 1 : Math.min(1, Math.max(0, (f - a) / (b - a)))),
        ease: (_name: string, t: number) => t,
        frameOf: (sec: number) => Math.round(sec * 30),
      },
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        const list = listeners.get(ev) ?? [];
        list.push(fn);
        listeners.set(ev, list);
      },
    };
    const doc = { getElementById: (id: string) => elements[id] };

    new Function('window', 'document', moduleCode)(win, doc);
    const dispatchSeek = (detail: { frame?: number; time?: number }) => {
      for (const fn of listeners.get('hf-seek') ?? []) fn({ detail });
    };

    // Normal seek updates computed counter text cleanly.
    dispatchSeek({ frame: 34 });
    expect(elements.val.textContent).toBe('128,400');

    // Wrap window.__timelines[id].seek just like scene/edits.ts replays saved text & opacity edits.
    const timelines = win.__timelines as Record<string, { seek: (sec: number, sup?: boolean) => void }>;
    const tl = timelines['data-kpi-counter-hero'];
    const origSeek = tl.seek.bind(tl);
    tl.seek = (sec: number, sup?: boolean) => {
      origSeek(sec, sup);
      elements.val.textContent = '42';
      elements.val.style.opacity = '0.5';
    };

    // Subsequent hf-seek must keep saved text and opacity edits intact.
    dispatchSeek({ time: 0.6 });
    expect(elements.val.textContent).toBe('42');
    expect(elements.val.style.opacity).toBe('0.5');
  });

  it('ships Disney 12 rules, shot-patterns guide, and MIT attribution in embedded motion-kit skill', () => {
    const shared = assets.shared();
    expect(shared.exists('.agents/skills/motion-kit/references/disney-12-principles.md')).toBe(true);
    expect(shared.exists('.agents/skills/motion-kit/references/shot-patterns-guide.md')).toBe(true);
    expect(shared.exists('.agents/skills/motion-kit/ATTRIBUTION.md')).toBe(true);

    const attribution = shared.readText('.agents/skills/motion-kit/ATTRIBUTION.md');
    expect(attribution).toContain('vibe-motion/remotion-code-motion-explainer');
    expect(attribution).toContain('vibe-motion/remotion-starter');
    expect(attribution).toContain('MIT');
  });
});
