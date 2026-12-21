import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as projectinit from '../projectinit';
import {
  computeDurationCV,
  LaunchOneTakeBeatSheetFile,
  LaunchOneTakeBeatSheetMdFile,
  launchPromptBrief,
  OneTakeMinDurationCV,
  oneTakeToStoryboard,
  readLaunchConfig,
  readOneTakeBeatSheet,
  saveLaunchBrief,
  saveOneTakeBeatSheet,
  validateOneTakeBeatSheet,
  writeLaunchConfig,
} from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-onetake-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

function validBeatSheet(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    mode: 'one_take',
    title: 'PulseCLI One-Take Launch',
    audio_mode: 'music_sfx',
    language: 'en',
    total_duration_seconds: 18,
    concepts: [
      {
        id: 'command-to-stage',
        one_liner: 'A single command palette expands into the live workspace as one camera dives into code execution.',
        visual_hook: 'Luminous command bar expanding into glass app chrome',
      },
      {
        id: 'cursor-ribbon',
        one_liner: 'A glowing vector cursor pulls every interface panel into focus along an unbroken horizontal track.',
      },
      {
        id: 'blueprint-zoom',
        one_liner:
          'An architectural grid zooms 12x straight into the live terminal output before pulling back to the logo.',
      },
    ],
    selected_concept_id: 'command-to-stage',
    beats: [
      {
        id: 'beat-01',
        act: 'hook',
        duration_seconds: 1.8,
        hold_ms: 250,
        headline: 'One command. Instant stage.',
        visual_direction: 'Command bar centered on dark stage types deploy command and pulses on submit',
        carry_anchor: 'command-bar',
        carry_to_anchor: 'app-window',
        camera: { x: 960, y: 540, zoom: 1.0 },
        ui_components: ['command-bar', 'carry-cursor'],
        sfx_cues: [{ at_seconds: 1.4, cue: 'Submit click', kind: 'click' }],
      },
      {
        id: 'beat-02',
        act: 'contrast',
        duration_seconds: 1.7,
        hold_ms: 0,
        headline: 'No blurry recordings.',
        visual_direction: 'Command bar morphs cleanly into macOS glass app window with crisp sidebar',
        carry_anchor: 'app-window-header',
        carry_to_anchor: 'code-pane',
        camera: { x: 960, y: 540, zoom: 1.45 },
        ui_components: ['app-window'],
      },
      {
        id: 'beat-03',
        act: 'reveal',
        duration_seconds: 5.5,
        hold_ms: 600,
        headline: 'Pixel-sharp at 12x zoom.',
        visual_direction: 'Continuous camera zooms 10x into highlighted syntax lines while cursor clicks deploy',
        carry_anchor: 'metric-card',
        carry_to_anchor: 'metric-panel',
        camera: { x: 1120, y: 580, zoom: 10.5, focus_selector: '#code-pane' },
        ui_components: ['code-pane', 'carry-cursor'],
        sfx_cues: [{ at_seconds: 2.2, cue: 'Deploy click', kind: 'click' }],
        recoil_at_seconds: [2.2],
      },
      {
        id: 'beat-04',
        act: 'proof',
        duration_seconds: 4.5,
        hold_ms: 350,
        headline: 'Zero drift across seeks.',
        visual_direction: 'Metric card morphs into full benchmark panel with verified numbers',
        carry_anchor: 'brand-badge',
        carry_to_anchor: 'cta-lockup',
        camera: { x: 760, y: 540, zoom: 2.2 },
        ui_components: ['card-morph'],
      },
      {
        id: 'beat-05',
        act: 'cta',
        duration_seconds: 4.5,
        hold_ms: 900,
        headline: 'Try PulseCLI today',
        visual_direction: 'Camera pulls back to full calm overview with dead-still rest on verified logo lockup',
        camera: { x: 960, y: 540, zoom: 0.92 },
      },
    ],
    ...overrides,
  };
}

describe('launch one_take beat-sheet schema, validator, and store', () => {
  it('computes exact population duration CV and validates a compliant one-take beat sheet', () => {
    expect(computeDurationCV([3, 3, 3, 3])).toBe(0);
    expect(computeDurationCV([1.8, 1.7, 5.5, 4.5, 4.5])).toBeGreaterThan(OneTakeMinDurationCV);

    const res = validateOneTakeBeatSheet(validBeatSheet());
    expect(res.result.ok, JSON.stringify(res.result.errors)).toBe(true);
    expect(res.result.errors).toEqual([]);
    expect(res.result.warnings).toEqual([]);
    expect(res.beatSheet?.mode).toBe('one_take');
    expect(res.metrics.duration_cv).toBeGreaterThanOrEqual(0.25);
    expect(res.metrics.carried_boundaries).toBe(4);
    expect(res.metrics.boundary_count).toBe(4);
    expect(res.metrics.rest_beat_count).toBe(4);
  });

  it('enforces exactly 3 distinct single-sentence concepts and a valid selected_concept_id', () => {
    const base = validBeatSheet();
    const twoConcepts = validateOneTakeBeatSheet({
      ...base,
      concepts: (base.concepts as unknown[]).slice(0, 2),
    });
    expect(twoConcepts.result.ok).toBe(false);
    expect(twoConcepts.result.errors.some((e) => e.includes('恰好 3 条'))).toBe(true);

    const multiSentence = validateOneTakeBeatSheet({
      ...base,
      concepts: [
        { id: 'c1', one_liner: 'First sentence ends here. Second sentence violates single-sentence rule.' },
        { id: 'c2', one_liner: 'A glowing cursor glides across crisp vector glass windows.' },
        { id: 'c3', one_liner: 'An overview grid zooms directly into highlighted code.' },
      ],
      selected_concept_id: 'c1',
    });
    expect(multiSentence.result.ok).toBe(false);
    expect(multiSentence.result.errors.some((e) => e.includes('单句'))).toBe(true);

    const dupConcept = validateOneTakeBeatSheet({
      ...base,
      concepts: [
        { id: 'c1', one_liner: 'A glowing cursor glides across crisp vector glass windows.' },
        { id: 'c2', one_liner: 'A glowing cursor glides across crisp vector glass windows!' },
        { id: 'c3', one_liner: 'An overview grid zooms directly into highlighted code.' },
      ],
      selected_concept_id: 'c1',
    });
    expect(dupConcept.result.ok).toBe(false);
    expect(dupConcept.result.errors.some((e) => e.includes('高度雷同'))).toBe(true);

    const badSelection = validateOneTakeBeatSheet({ ...base, selected_concept_id: 'non-existent' });
    expect(badSelection.result.ok).toBe(false);
    expect(badSelection.result.errors.some((e) => e.includes('selected_concept_id'))).toBe(true);
  });

  it('rejects monotonous equal-length slides with CV < 0.25', () => {
    const base = validBeatSheet();
    const flatBeats = (base.beats as Array<Record<string, unknown>>).map((b) => ({
      ...b,
      duration_seconds: 3.6,
    }));
    const res = validateOneTakeBeatSheet({ ...base, total_duration_seconds: 18, beats: flatBeats });
    expect(res.result.ok).toBe(false);
    expect(res.metrics.duration_cv).toBe(0);
    expect(res.result.errors.some((e) => e.includes('CV='))).toBe(true);
  });

  it('enforces explicit non-placeholder carryAnchor on every beat boundary and accepts camelCase aliases', () => {
    const base = validBeatSheet();
    const beats = (base.beats as Array<Record<string, unknown>>).map((b) => ({ ...b }));
    delete beats[1].carry_anchor;
    const missingAnchor = validateOneTakeBeatSheet({ ...base, beats });
    expect(missingAnchor.result.ok).toBe(false);
    expect(missingAnchor.result.errors.some((e) => e.includes('beats[1]') && e.includes('carry_anchor'))).toBe(true);

    const placeholderBeats = (base.beats as Array<Record<string, unknown>>).map((b, i) =>
      i === 0 ? { ...b, carry_anchor: 'cut' } : { ...b },
    );
    const badPlaceholder = validateOneTakeBeatSheet({ ...base, beats: placeholderBeats });
    expect(badPlaceholder.result.ok).toBe(false);

    // camelCase carryAnchor & holdMs aliases normalize cleanly.
    const camelBeats = (base.beats as Array<Record<string, unknown>>).map((b) => {
      const { carry_anchor, hold_ms, ...rest } = b;
      return { ...rest, ...(carry_anchor ? { carryAnchor: carry_anchor } : {}), holdMs: hold_ms };
    });
    const camelRes = validateOneTakeBeatSheet({ ...base, beats: camelBeats });
    expect(camelRes.result.ok, JSON.stringify(camelRes.result.errors)).toBe(true);
    expect(camelRes.beatSheet?.beats[0].carry_anchor).toBe('command-bar');
    expect(camelRes.beatSheet?.beats[4].hold_ms).toBe(900);
  });

  it('enforces intentional holdMs rest beats and guards against excessive hold ratio', () => {
    const base = validBeatSheet();
    const zeroHoldBeats = (base.beats as Array<Record<string, unknown>>).map((b) => ({ ...b, hold_ms: 0 }));
    const noRest = validateOneTakeBeatSheet({ ...base, beats: zeroHoldBeats });
    expect(noRest.result.ok).toBe(false);
    expect(noRest.result.errors.some((e) => e.includes('静止停顿节拍'))).toBe(true);

    const hugeHoldBeats = (base.beats as Array<Record<string, unknown>>).map((b, i) =>
      i === 0 ? { ...b, hold_ms: 1700 } : { ...b },
    );
    const overHold = validateOneTakeBeatSheet({ ...base, beats: hugeHoldBeats });
    expect(overHold.result.ok).toBe(false);
    expect(overHold.result.errors.some((e) => e.includes('85%'))).toBe(true);
  });

  it('persists one_take mode in launch.yaml, saves/reads onetake-beats, projects storyboard, and injects prompt brief', () => {
    const root = tempDir();
    projectinit.create({ target: root, canvas: 'landscape-16x9', delivery: 'launch', narration: 'solo' });

    writeLaunchConfig(root, {
      schema: 1,
      production_mode: 'one_take',
      audio_mode: 'music_sfx',
      language: 'en',
      duration_seconds: 18,
    });
    expect(readLaunchConfig(root)?.production_mode).toBe('one_take');

    const brief = saveLaunchBrief(root, {
      schema: 1,
      product_name: 'PulseCLI',
      tagline: 'Crisp terminal workflows',
      target_audience: 'Developers',
      duration_seconds: 18,
      aspect_ratio: '16:9',
      language: 'en',
      audio_mode: 'music_sfx',
      palette: { bg: '#0b0e14', text: '#f3f6fc', accent: '#4f8cff' },
      typography: { display_font: 'Inter, sans-serif', body_font: 'Inter, sans-serif' },
      assets: [
        {
          id: 'logo',
          kind: 'logo',
          path: 'assets/logo.png',
          source: 'user_upload',
          label: 'PulseCLI Logo',
          verified: true,
        },
      ],
      value_props: [{ id: 'sharp', text: '12x crisp vector UI zoom', source: 'Official docs', verified: true }],
      cta: { headline: 'Try PulseCLI today', url: 'pulsecli.example' },
    }).brief;

    const saved = saveOneTakeBeatSheet(root, validBeatSheet(), brief);
    expect(fs.existsSync(path.join(root, LaunchOneTakeBeatSheetFile))).toBe(true);
    expect(fs.existsSync(path.join(root, LaunchOneTakeBeatSheetMdFile))).toBe(true);
    expect(fs.readFileSync(saved.md_path, 'utf8')).toContain('Carry Anchor');

    const reloaded = readOneTakeBeatSheet(root, brief);
    expect(reloaded.result.ok).toBe(true);
    expect(reloaded.beatSheet?.beats.length).toBe(5);

    const projected = oneTakeToStoryboard(saved.beatSheet);
    expect(projected.production_mode).toBe('one_take');
    expect(projected.shots).toHaveLength(1);
    expect(projected.shots[0].duration_seconds).toBe(18);
    expect(projected.shots[0].sfx_cues?.length).toBe(2);

    const injected = launchPromptBrief(root);
    expect(injected.active).toBe(true);
    expect(injected.text).toContain('one_take');
    expect(injected.text).toContain('command-bar');
  });
});
