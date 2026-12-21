import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeAntiSlideshow,
  analyzeAntiSlideshowPath,
  classifyTransition,
  normalizeColor,
  writeAntiSlideshowReportJSON,
} from './anti-slideshow';

const tempDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-anti-slideshow-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('anti-slideshow director gate', () => {
  it('classifies carried, basic slideshow, and bare cut transitions accurately', () => {
    expect(classifyTransition('carry')).toBe('carried');
    expect(classifyTransition('match-cut')).toBe('carried');
    expect(classifyTransition('push_in')).toBe('carried');
    expect(classifyTransition('mask-reveal')).toBe('carried');
    expect(classifyTransition('j-cut')).toBe('carried');
    expect(classifyTransition('fade')).toBe('basic');
    expect(classifyTransition('crossfade')).toBe('basic');
    expect(classifyTransition('dissolve')).toBe('basic');
    expect(classifyTransition('slide-left')).toBe('basic');
    expect(classifyTransition('page-turn')).toBe('basic');
    expect(classifyTransition('hard-cut')).toBe('cut');
    expect(classifyTransition('')).toBe('cut');
    expect(classifyTransition('cut', 'shared glowing ring stays centered')).toBe('carried');
    expect(normalizeColor('#000')).toBe('#000000');
    expect(normalizeColor('BLACK')).toBe('#000000');
  });

  it('fails a black-card fade slideshow plan with actionable violations', () => {
    const report = analyzeAntiSlideshow({
      shots: [
        { id: 's1', duration_seconds: 3.0, layout: 'typography-card', background: '#050505' },
        { id: 's2', duration_seconds: 3.0, transition_in: 'fade', layout: 'typography-card', background: '#050505' },
        {
          id: 's3',
          duration_seconds: 3.0,
          transition_in: 'crossfade',
          layout: 'typography-card',
          background: '#050505',
        },
        {
          id: 's4',
          duration_seconds: 3.0,
          transition_in: 'dissolve',
          layout: 'typography-card',
          background: '#050505',
        },
        {
          id: 's5',
          duration_seconds: 3.0,
          transition_in: 'fade-to-black',
          layout: 'typography-card',
          background: '#050505',
        },
      ],
    });

    expect(report.ok).toBe(false);
    expect(report.verdict).toBe('fail');
    expect(report.score).toBeLessThan(40);
    expect(report.carriedRatio).toBe(0);
    expect(report.layoutDiversity).toBe(0.2);
    expect(report.max_consecutive_layout).toBe(5);
    const codes = report.violations.map((v) => v.code);
    expect(codes).toContain('anti_slideshow.low_carried_ratio');
    expect(codes).toContain('anti_slideshow.consecutive_basic_transitions');
    expect(codes).toContain('anti_slideshow.repeated_layout');
    expect(codes).toContain('anti_slideshow.low_layout_diversity');
    expect(codes).toContain('anti_slideshow.card_deck_pattern');
    expect(codes).toContain('anti_slideshow.monotone_background');
    expect(codes).toContain('anti_slideshow.monotone_pacing');
    expect(report.suggestions.length).toBeGreaterThanOrEqual(4);
  });

  it('passes a well-directed dynamic film plan with carried handoffs and varied rhythm', () => {
    const report = analyzeAntiSlideshow({
      shots: [
        { id: 's1', duration_seconds: 2.0, layout: 'hero-callout', background: '#111827' },
        { id: 's2', duration_seconds: 4.2, transition_in: 'push_in', layout: 'ui-focus', background: '#f8fafc' },
        { id: 's3', duration_seconds: 1.8, transition_in: 'match_cut', layout: 'data-chart', background: '#0f172a' },
        { id: 's4', duration_seconds: 5.5, transition_in: 'carry', layout: 'process-flow', background: '#1e293b' },
        { id: 's5', duration_seconds: 2.5, transition_in: 'flood', layout: 'split-compare', background: '#fff7ed' },
      ],
    });

    expect(report.ok).toBe(true);
    expect(report.verdict).toBe('pass');
    expect(report.score).toBe(100);
    expect(report.carriedRatio).toBe(1);
    expect(report.layoutDiversity).toBe(1);
    expect(report.violations).toEqual([]);
  });

  it('loads OnSet TimingPlan JSON and merges scenes/ + shot-designs.json in a project directory', () => {
    const dir = mkTmp();
    fs.mkdirSync(path.join(dir, 'production'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scenes', 'scene-01'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scenes', 'scene-02'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scenes', 'scene-03'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scenes', 'scene-04'), { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'production', 'scene-plan.json'),
      JSON.stringify({
        schema: 1,
        look: { background: '#f5f2eb', ink: '#111111', accent: '#ff5500' },
        scenes: [
          { id: 'scene-01', dir: 'scenes/scene-01', visual_role: '语境', chapter: 'ch1', handoff: null },
          {
            id: 'scene-02',
            dir: 'scenes/scene-02',
            visual_role: '机制',
            chapter: 'ch1',
            handoff: { device: 'carry', bridge: 'icon slides into diagram', style_shift: '' },
          },
          {
            id: 'scene-03',
            dir: 'scenes/scene-03',
            visual_role: '证据',
            chapter: 'ch2',
            handoff: { device: 'match', bridge: 'ring matches donut chart', style_shift: '' },
          },
          {
            id: 'scene-04',
            dir: 'scenes/scene-04',
            visual_role: '节奏',
            chapter: 'ch2',
            handoff: { device: 'flood', bridge: 'accent ribbon fills screen', style_shift: '' },
          },
        ],
      }),
    );

    const durations = [2.4, 5.2, 3.1, 4.8];
    durations.forEach((d, idx) => {
      const id = `scene-0${idx + 1}`;
      fs.writeFileSync(
        path.join(dir, 'scenes', id, 'scene.json'),
        JSON.stringify({ id, duration_seconds: d, output: 'out.mp4' }),
      );
    });

    fs.writeFileSync(
      path.join(dir, 'production', 'shot-designs.json'),
      JSON.stringify({
        schema: 1,
        scenes: {
          'scene-01': { sceneId: 'scene-01', subject: 'hero-callout' },
          'scene-02': { sceneId: 'scene-02', subject: 'process-flow' },
          'scene-03': { sceneId: 'scene-03', subject: 'data-chart' },
          'scene-04': { sceneId: 'scene-04', subject: 'split-compare' },
        },
      }),
    );

    const report = analyzeAntiSlideshowPath(dir);
    expect(report.shot_count).toBe(4);
    expect(report.total_duration_seconds).toBe(15.5);
    expect(report.carriedRatio).toBe(1);
    expect(report.layoutDiversity).toBe(1);
    expect(report.ok).toBe(true);

    const outJson = path.join(dir, 'production', 'review', 'anti-slideshow.json');
    writeAntiSlideshowReportJSON(report, outJson);
    expect(JSON.parse(fs.readFileSync(outJson, 'utf8')).score).toBe(report.score);
  });

  it('loads LaunchStoryboard with launch-brief palette automatically', () => {
    const dir = mkTmp();
    fs.mkdirSync(path.join(dir, 'production', 'launch'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'production', 'launch', 'launch-brief.json'),
      JSON.stringify({ schema: 1, palette: { bg: '#080808', text: '#ffffff', accent: '#38bdf8' } }),
    );
    fs.writeFileSync(
      path.join(dir, 'production', 'launch', 'storyboard.json'),
      JSON.stringify({
        schema: 1,
        title: 'Demo',
        audio_mode: 'music_sfx',
        language: 'zh',
        total_duration_seconds: 16,
        shots: [
          { id: 'h1', act: 'hook', duration_seconds: 4, transition_in: 'none' },
          { id: 'c1', act: 'contrast', duration_seconds: 4, transition_in: 'fade' },
          { id: 'r1', act: 'reveal', duration_seconds: 4, transition_in: 'fade' },
          { id: 'p1', act: 'proof', duration_seconds: 4, transition_in: 'fade' },
        ],
      }),
    );

    const report = analyzeAntiSlideshowPath(dir);
    expect(report.dominant_background).toBe('#080808');
    expect(report.verdict).toBe('fail');
    expect(report.violations.some((v) => v.code === 'anti_slideshow.consecutive_basic_transitions')).toBe(true);
  });

  it('rejects empty/invalid shot lists, avoids treating act/visual_role as layout, and prefers explicit scene backgrounds', () => {
    expect(() => analyzeAntiSlideshow({ shots: [] })).toThrow(/至少 1 个有效镜头/);

    const dir = mkTmp();
    const badJson = path.join(dir, 'bad.json');
    fs.writeFileSync(badJson, JSON.stringify({ shots: [null, 1] }));
    expect(() => analyzeAntiSlideshowPath(badJson)).toThrow(/JSON 对象/);

    // 同一 proof 幕连续 3 镜未声明 layout 时不得误报 repeated_layout
    const launchJson = path.join(dir, 'launch.json');
    fs.writeFileSync(
      launchJson,
      JSON.stringify({
        shots: [
          { id: 'p1', act: 'proof', duration_seconds: 1.8 },
          { id: 'p2', act: 'proof', duration_seconds: 3.4, transition_in: 'carry' },
          { id: 'p3', act: 'proof', duration_seconds: 2.2, transition_in: 'match_cut' },
          { id: 'p4', act: 'cta', duration_seconds: 4.5, transition_in: 'push_in' },
        ],
      }),
    );
    const launchRep = analyzeAntiSlideshowPath(launchJson);
    expect(launchRep.ok).toBe(true);
    expect(launchRep.violations.some((v) => v.code === 'anti_slideshow.repeated_layout')).toBe(false);

    // scene.json 中显式 timing.look.background 应优先于 scene-plan.json 默认 look.background
    const proj = mkTmp();
    fs.mkdirSync(path.join(proj, 'production'), { recursive: true });
    fs.writeFileSync(
      path.join(proj, 'production', 'scene-plan.json'),
      JSON.stringify({
        schema: 1,
        look: { background: '#050505', ink: '#ffffff', accent: '#38bdf8' },
        scenes: [
          { id: 's1', dir: 'scenes/s1', handoff: null },
          { id: 's2', dir: 'scenes/s2', handoff: { device: 'carry', bridge: 'icon', style_shift: '' } },
          { id: 's3', dir: 'scenes/s3', handoff: { device: 'match', bridge: 'ring', style_shift: '' } },
          { id: 's4', dir: 'scenes/s4', handoff: { device: 'flood', bridge: 'bar', style_shift: '' } },
        ],
      }),
    );
    const bgs = ['#112233', '#f5f2eb', '#1e293b', '#fff7ed'];
    bgs.forEach((bg, idx) => {
      const id = `s${idx + 1}`;
      fs.mkdirSync(path.join(proj, 'scenes', id), { recursive: true });
      fs.writeFileSync(
        path.join(proj, 'scenes', id, 'scene.json'),
        JSON.stringify({ id, duration_seconds: 2 + idx * 1.1, timing: { look: { background: bg } } }),
      );
    });
    const merged = analyzeAntiSlideshowPath(proj);
    expect(merged.dominant_background_ratio).toBe(0.25);
    expect(merged.violations.some((v) => v.code === 'anti_slideshow.monotone_background')).toBe(false);
  });
});
