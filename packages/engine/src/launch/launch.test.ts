import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as brandkit from '../brandkit';
import * as projectinit from '../projectinit';
import * as scene from '../scene';
import {
  applyLaunchCues,
  LaunchBriefFile,
  LaunchConfigFile,
  LaunchCuesFile,
  LaunchStoryboardFile,
  LaunchStoryboardMdFile,
  launchPromptBrief,
  mergeLaunchBrief,
  prefillBriefFromBrandKit,
  readLaunchBrief,
  readLaunchConfig,
  readLaunchStoryboard,
  saveLaunchBrief,
  saveLaunchStoryboard,
  validateLaunchBrief,
  validateLaunchStoryboard,
  writeLaunchConfig,
} from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-launch-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

function sampleBrief(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    product_name: 'NovaFlow',
    tagline: 'Ship visual workflows in seconds',
    target_audience: 'Product engineers and design teams',
    duration_seconds: 21,
    aspect_ratio: '16:9',
    language: 'en',
    audio_mode: 'music_sfx',
    source_url: 'https://novaflow.example',
    palette: {
      bg: '#0b0d12',
      surface: '#151923',
      text: '#f5f7fb',
      muted: '#8c96ab',
      accent: '#3b82f6',
      accent_2: '#22d3ee',
    },
    typography: {
      display_font: 'Inter, sans-serif',
      body_font: 'Inter, sans-serif',
      mono_font: 'JetBrains Mono, monospace',
    },
    assets: [
      {
        id: 'official-logo',
        kind: 'logo',
        path: 'assets/brand/novaflow-logo.png',
        source: 'user_upload',
        label: 'NovaFlow Official Logo',
        verified: true,
      },
      {
        id: 'cmd-palette-ui',
        kind: 'screenshot',
        path: 'assets/screens/command-palette.png',
        source: 'captured',
        label: 'NovaFlow Command Palette Real UI',
        verified: true,
      },
    ],
    value_props: [
      {
        id: 'local-preview',
        text: 'Instant offline local preview at 60fps',
        source: 'Official homepage hero section',
        verified: true,
      },
      {
        id: 'zero-config',
        text: 'Single-command deployment with zero YAML boilerplate',
        source: 'Product docs quickstart',
        verified: true,
      },
    ],
    cta: {
      headline: 'Try NovaFlow free today',
      url: 'novaflow.example',
      action_label: 'Start Building',
    },
    brand_rules: ['Keep official logo clearspace >= 24px'],
    ...overrides,
  };
}

function sampleStoryboard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    title: 'NovaFlow Product Hypercut',
    audio_mode: 'music_sfx',
    language: 'en',
    total_duration_seconds: 21,
    shots: [
      {
        id: 'scene-001',
        act: 'hook',
        duration_seconds: 2.5,
        headline: 'Deploy in one command.',
        visual_direction: 'High-contrast kinetic headline slam with accent light sweep',
        sfx_cues: [{ at_seconds: 0.2, cue: 'Sub impact hit', kind: 'impact' }],
      },
      {
        id: 'scene-002',
        act: 'contrast',
        duration_seconds: 3.0,
        headline: 'No more config maze.',
        visual_direction: 'Tangled legacy pipelines compress and collapse into a clean pulse line',
        sfx_cues: [{ at_seconds: 2.6, cue: 'Crisp whoosh transition', kind: 'whoosh' }],
      },
      {
        id: 'scene-003',
        act: 'reveal',
        duration_seconds: 3.5,
        headline: 'Meet NovaFlow.',
        visual_direction: 'Glass bezel window reveals real NovaFlow workspace with smooth zoom',
        ui_demo: 'Cursor glides to command palette, types deploy, live dropdown snaps open',
        asset_ids: ['cmd-palette-ui'],
        sfx_cues: [
          { at_seconds: 0.8, cue: 'Command palette keystroke burst', kind: 'type' },
          { at_seconds: 2.1, cue: 'Crisp UI click confirmation', kind: 'click' },
        ],
      },
      {
        id: 'scene-004',
        act: 'reveal',
        duration_seconds: 3.5,
        headline: 'Live state sync.',
        visual_direction: 'Split-panel live state transition with deterministic data flow nodes',
        ui_demo: 'Toggle switches active state; telemetry graph animates live preview',
        asset_ids: ['cmd-palette-ui'],
        sfx_cues: [{ at_seconds: 1.4, cue: 'Soft chime confirm', kind: 'chime' }],
      },
      {
        id: 'scene-005',
        act: 'proof',
        duration_seconds: 3.0,
        headline: 'Zero YAML. Instant preview.',
        visual_direction: 'Rapid dual-feature velocity cut anchored to verified docs claims',
        asset_ids: ['cmd-palette-ui'],
        sfx_cues: [{ at_seconds: 1.5, cue: 'Fast riser cut', kind: 'riser' }],
      },
      {
        id: 'scene-006',
        act: 'proof',
        duration_seconds: 2.5,
        headline: 'Built for shipping teams.',
        visual_direction: 'Multi-viewport 16:9 and mobile glass frames fan into clean grid',
        asset_ids: ['cmd-palette-ui'],
      },
      {
        id: 'scene-007',
        act: 'cta',
        duration_seconds: 3.0,
        headline: 'Try NovaFlow free today',
        visual_direction: 'Official logo lockup with crisp tagline and URL hold for final 1.2s',
        asset_ids: ['official-logo'],
        sfx_cues: [{ at_seconds: 0.3, cue: 'Brand lockup impact', kind: 'impact' }],
      },
    ],
    ...overrides,
  };
}

describe('launch brief & storyboard validation', () => {
  it('validates a complete verified launch-brief.json and enforces real disk files when checkFiles=true', () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, 'assets', 'brand'), { recursive: true });
    fs.mkdirSync(path.join(root, 'assets', 'screens'), { recursive: true });
    fs.writeFileSync(path.join(root, 'assets', 'brand', 'novaflow-logo.png'), 'png');
    fs.writeFileSync(path.join(root, 'assets', 'screens', 'command-palette.png'), 'png');

    const ok = validateLaunchBrief(sampleBrief(), { projectRoot: root, checkFiles: true });
    expect(ok.result.ok, ok.result.errors.join('; ')).toBe(true);
    expect(ok.brief?.product_name).toBe('NovaFlow');
    expect(ok.result.warnings).toEqual([]);

    // Missing disk file is caught by Brand Audit Gate when checkFiles=true.
    fs.rmSync(path.join(root, 'assets', 'screens', 'command-palette.png'));
    const missing = validateLaunchBrief(sampleBrief(), { projectRoot: root, checkFiles: true });
    expect(missing.result.ok).toBe(false);
    expect(missing.result.errors.join('\n')).toContain('真实素材文件不存在');
  });

  it('rejects placeholder logos, unverified claims, remote fonts, path traversal, and invalid durations', () => {
    const bad = validateLaunchBrief(
      sampleBrief({
        duration_seconds: 45,
        aspect_ratio: '4:3',
        language: 'fr',
        palette: { bg: 'not-a-hex', text: '#fff', accent: '#3b82f6' },
        typography: {
          display_font: 'url(https://fonts.googleapis.com/css2?family=Inter)',
          body_font: 'Inter, sans-serif',
        },
        assets: [
          {
            id: 'fake',
            kind: 'logo',
            path: 'assets/placeholder-logo.png',
            source: 'user_upload',
            label: 'Mock Logo',
            verified: false,
          },
          {
            id: 'escape',
            kind: 'screenshot',
            path: '../../etc/passwd',
            source: 'user_upload',
            label: 'Escape',
            verified: true,
          },
          {
            id: 'remote',
            kind: 'screenshot',
            path: 'https://example.com/screen.png',
            source: 'official_site',
            label: 'Remote URL',
            verified: true,
          },
        ],
        value_props: [{ id: 'unverified', text: '100x faster than everything', source: '', verified: false }],
      }),
    );
    expect(bad.result.ok).toBe(false);
    const joined = bad.result.errors.join('\n');
    expect(joined).toContain('15–30 秒');
    expect(joined).toContain('16:9 或 9:16');
    expect(joined).toContain('zh 或 en');
    expect(joined).toContain('十六进制色值');
    expect(joined).toContain('禁止在线字体');
    expect(joined).toContain('疑似占位素材或伪造 Logo');
    expect(joined).toContain('verified: true');
    expect(joined).toContain('不得包含 .. 越界');
    expect(joined).toContain('禁止远程 URL');
    expect(joined).toContain('禁止将未核实指标写入宣传片');
  });

  it('validates 5-act hypercut storyboard, cross-checks asset_ids, and warns on PPT bullets or slow shots', () => {
    const { brief } = validateLaunchBrief(sampleBrief());
    const valid = validateLaunchStoryboard(sampleStoryboard(), brief);
    expect(valid.result.ok, valid.result.errors.join('; ')).toBe(true);
    expect(valid.result.warnings).toEqual([]);

    // Unknown asset_id is rejected when brief is provided.
    const badAsset = validateLaunchStoryboard(
      sampleStoryboard({
        shots: [
          {
            id: 'scene-001',
            act: 'hook',
            duration_seconds: 16,
            headline: '- Bullet 1\n- Bullet 2\n- Bullet 3',
            visual_direction: 'Slow static slide',
            asset_ids: ['nonexistent-asset'],
            sfx_cues: [{ at_seconds: 99, cue: 'Out of bounds', kind: 'whoosh' }],
          },
        ],
        total_duration_seconds: 16,
      }),
      brief,
    );
    expect(badAsset.result.ok).toBe(false);
    expect(badAsset.result.errors.join('\n')).toContain('未登记的素材：nonexistent-asset');
    expect(badAsset.result.errors.join('\n')).toContain('at_seconds 必须落在');
    expect(badAsset.result.warnings.join('\n')).toContain('PPT 列表形态');
    expect(badAsset.result.warnings.join('\n')).toContain('超出快切推荐区间');
    expect(badAsset.result.warnings.join('\n')).toContain('五幕结构尚未覆盖');
  });
});

describe('launch store, BrandKit prefill, silent-narration cues, and prompt brief', () => {
  it('round-trips launch.yaml, merges launch-brief.json, prefills from BrandKit, and injects prompt brief', () => {
    const root = tempDir();
    projectinit.create({ target: root, canvas: 'landscape-16x9', delivery: 'launch', narration: 'solo' });
    expect(fs.existsSync(path.join(root, LaunchConfigFile))).toBe(true);
    expect(readLaunchConfig(root)).toMatchObject({
      schema: 1,
      audio_mode: 'music_sfx',
      language: 'zh',
      duration_seconds: 24,
    });

    writeLaunchConfig(root, {
      schema: 1,
      audio_mode: 'voiceover',
      language: 'en',
      duration_seconds: 20,
      source_url: 'https://novaflow.example',
    });
    expect(readLaunchConfig(root)).toMatchObject({ audio_mode: 'voiceover', language: 'en', duration_seconds: 20 });

    // BrandKit prefill picks up applied project brand-kit palette, typography, and real logo.
    const logoDir = path.join(root, 'assets', 'brand');
    fs.mkdirSync(logoDir, { recursive: true });
    fs.writeFileSync(path.join(logoDir, 'logo.png'), 'png');
    fs.mkdirSync(path.join(root, 'production'), { recursive: true });
    fs.writeFileSync(
      path.join(root, brandkit.ProjectBrandKitRelPath),
      JSON.stringify({
        style_only: true,
        kit_id: 'novaflow',
        name: 'NovaFlow',
        source_url: 'https://novaflow.example',
        applied_at: '2026-12-01T00:00:00Z',
        style: {
          bg: '#0b0d12',
          surface: '#151923',
          text: '#f5f7fb',
          muted: '#8c96ab',
          accent: '#3b82f6',
          display_font: 'Inter, sans-serif',
          body_font: 'Inter, sans-serif',
          radius: '12px',
        },
        logos: ['assets/brand/logo.png'],
        rules: ['Keep logo crisp'],
      }),
    );
    const prefill = prefillBriefFromBrandKit(root, '16:9');
    expect(prefill?.product_name).toBe('NovaFlow');
    expect(prefill?.palette?.accent).toBe('#3b82f6');
    expect(prefill?.assets?.[0]?.path).toBe('assets/brand/logo.png');

    // Save brief + merge + storyboard -> readable MD + prompt brief injection.
    const saved = saveLaunchBrief(root, sampleBrief());
    expect(fs.existsSync(path.join(root, LaunchBriefFile))).toBe(true);
    const merged = mergeLaunchBrief(saved.brief, {
      tagline: 'Zero-latency workflows',
      cta: { headline: 'Get started' },
    });
    saveLaunchBrief(root, merged);
    expect(readLaunchBrief(root).brief?.tagline).toBe('Zero-latency workflows');
    expect(readLaunchBrief(root).brief?.cta.url).toBe('novaflow.example');

    const sbSaved = saveLaunchStoryboard(root, sampleStoryboard(), readLaunchBrief(root).brief);
    expect(fs.existsSync(path.join(root, LaunchStoryboardFile))).toBe(true);
    expect(fs.existsSync(path.join(root, LaunchStoryboardMdFile))).toBe(true);
    expect(readLaunchStoryboard(root).storyboard?.shots).toHaveLength(7);
    expect(sbSaved.storyboard.total_duration_seconds).toBe(21);

    const dynamicBrief = launchPromptBrief(root);
    expect(dynamicBrief.active).toBe(true);
    expect(dynamicBrief.text).toContain('NovaFlow');
    expect(dynamicBrief.text).toContain('#3b82f6');
    expect(dynamicBrief.text).toContain('assets/brand/novaflow-logo.png');
    expect(dynamicBrief.text).toContain('NovaFlow Product Hypercut');

    // Non-launch project returns empty prompt brief (zero byte drift).
    const speechRoot = tempDir('onset-speech-');
    projectinit.create({ target: speechRoot, canvas: 'vertical-3x4', delivery: 'speech', narration: 'solo' });
    expect(launchPromptBrief(speechRoot)).toEqual({ active: false, text: '', digest: '' });
  });

  it('applies exact integer-frame cues for silent-narration pure-visual launch shots without forcing spoken paragraphs', () => {
    const root = tempDir();
    projectinit.create({ target: root, canvas: 'landscape-16x9', delivery: 'launch', narration: 'solo' });
    const brief = saveLaunchBrief(root, sampleBrief()).brief;
    const sb = saveLaunchStoryboard(root, sampleStoryboard(), brief).storyboard;

    // Scaffold minimal pure-visual scenes WITHOUT transcription.srt yet and with placeholder duration_seconds=1.
    for (const shot of sb.shots) {
      const dir = path.join(root, 'scenes', shot.id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'scene.json'),
        JSON.stringify({
          id: shot.id,
          duration_seconds: 1,
          output: 'out.mp4',
          transcript: 'transcription.srt',
          text: shot.headline,
        }),
      );
    }

    const applied = applyLaunchCues(root, 'scenes/');
    expect(applied.summary.fps).toBe(30);
    expect(applied.summary.total_frames).toBe(630);
    expect(applied.summary.total_duration_seconds).toBe(21);
    expect(applied.updated_scenes).toBe(7);
    expect(applied.created_empty_srt).toBe(7);
    expect(fs.existsSync(path.join(root, LaunchCuesFile))).toBe(true);

    // Every pure-visual scene loads cleanly via engine scene.load() with empty SRT and concise headline text.
    for (const shot of sb.shots) {
      const loaded = scene.load(path.join(root, 'scenes', shot.id));
      expect(loaded.duration_seconds).toBeCloseTo(shot.duration_seconds, 5);
      expect(loaded.text).toBe(shot.headline);
    }

    // Drift check passes immediately, then fails if someone hand-edits duration_seconds.
    expect(() => applyLaunchCues(root, 'scenes/', { check: true })).not.toThrow();
    const s1File = path.join(root, 'scenes', 'scene-001', 'scene.json');
    const s1 = JSON.parse(fs.readFileSync(s1File, 'utf8'));
    s1.duration_seconds = 5;
    fs.writeFileSync(s1File, JSON.stringify(s1, null, 2));
    expect(() => applyLaunchCues(root, 'scenes/', { check: true })).toThrow(/duration_seconds/);
  });

  it('rejects non-lexicographical shot ordering and path-escaping transcript before writing files', () => {
    const root = tempDir('onset-launch-sec-');
    projectinit.create({ target: root, canvas: 'landscape-16x9', delivery: 'launch', narration: 'solo' });
    const brief = saveLaunchBrief(root, sampleBrief()).brief;

    // 1. Non-lexicographical shot IDs (z-hook before a-cta) must be rejected so cues.json matches concat order.
    saveLaunchStoryboard(
      root,
      {
        schema: 1,
        title: 'Out of Order',
        audio_mode: 'music_sfx',
        language: 'en',
        total_duration_seconds: 18,
        shots: [
          { id: 'z-hook', act: 'hook', duration_seconds: 9, headline: 'Hook', visual_direction: 'Hook shot' },
          { id: 'a-cta', act: 'cta', duration_seconds: 9, headline: 'CTA', visual_direction: 'CTA shot' },
        ],
      },
      brief,
    );
    for (const id of ['z-hook', 'a-cta']) {
      const dir = path.join(root, 'scenes', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'scene.json'),
        JSON.stringify({ id, duration_seconds: 1, output: 'out.mp4', transcript: 'transcription.srt', text: id }),
      );
    }
    expect(() => applyLaunchCues(root, 'scenes/')).toThrow(/严格按字典序排列/);
    expect(fs.existsSync(path.join(root, LaunchCuesFile))).toBe(false);

    // 2. Escaping transcript path must be rejected before creating any empty file or parent dir outside sceneDir.
    fs.rmSync(path.join(root, 'scenes'), { recursive: true, force: true });
    saveLaunchStoryboard(
      root,
      {
        schema: 1,
        title: 'Escape Check',
        audio_mode: 'music_sfx',
        language: 'en',
        total_duration_seconds: 18,
        shots: [
          { id: 'scene-001', act: 'hook', duration_seconds: 9, headline: 'Hook', visual_direction: 'Hook shot' },
          { id: 'scene-002', act: 'cta', duration_seconds: 9, headline: 'CTA', visual_direction: 'CTA shot' },
        ],
      },
      brief,
    );
    const outsideDir = path.join(root, 'outside-escape-dir');
    const outsideFile = path.join(outsideDir, 'new.srt');
    for (const id of ['scene-001', 'scene-002']) {
      const dir = path.join(root, 'scenes', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'scene.json'),
        JSON.stringify({
          id,
          duration_seconds: 1,
          output: 'out.mp4',
          transcript: id === 'scene-001' ? '../../outside-escape-dir/new.srt' : 'transcription.srt',
          text: id,
        }),
      );
    }
    expect(() => applyLaunchCues(root, 'scenes/')).toThrow(/不得逃出镜头目录/);
    expect(fs.existsSync(outsideFile)).toBe(false);
    expect(fs.existsSync(outsideDir)).toBe(false);
  });
});
