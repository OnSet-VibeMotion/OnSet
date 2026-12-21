import '../../studio/testsupport';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as flow from '../../flow';
import * as launch from '../../launch';
import * as project from '../../project';
import * as projectinit from '../../projectinit';
import {
  assertStoryboardGateUnlocked,
  computeStations,
  gateFilesFor,
  recordGate,
  storyboardGateFor,
} from '../../studio/progress';
import { discoverScenes } from '../../studio/scenes';
import { readStoryboard } from '../../studio/storyboard';
import { LaunchFlow } from './index';

const temps: string[] = [];
function tempDir(prefix = 'onset-launch-plugin-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('launch builtin plugin', () => {
  it('registers manifest, flow, presets (16:9 and 9:16), and symmetric exclusions', () => {
    const manifest = flow.builtinPlugins().find((p) => p.manifest.id === 'launch');
    expect(manifest?.builtin).toBe(true);
    expect(manifest?.manifest.name).toBe('产品发布');

    expect(projectinit.deliveryFlows().some((f) => f.id === LaunchFlow)).toBe(true);
    const presets = projectinit.presets();
    expect(presets.find((p) => p.id === 'launch')).toMatchObject({
      delivery: 'launch',
      narration: 'solo',
      canvas: 'landscape-16x9',
    });
    expect(presets.find((p) => p.id === 'launch-onetake')).toMatchObject({
      delivery: 'launch',
      narration: 'solo',
      canvas: 'landscape-16x9',
    });
    expect(presets.find((p) => p.id === 'launch-vertical')).toMatchObject({
      delivery: 'launch',
      narration: 'solo',
      canvas: 'vertical-9x16',
    });

    // Rejects cast narration and mutual exclusion with beat / song / story.
    const dir = tempDir();
    expect(() =>
      projectinit.validate({ target: dir, canvas: 'landscape-16x9', delivery: 'launch', narration: 'cast' }),
    ).toThrow(/产品发布模式不能与卡点、歌曲讲解、讲故事或多角色对话同时启用/);

    const launchDir = tempDir();
    projectinit.create({ target: launchDir, canvas: 'landscape-16x9', delivery: 'launch', narration: 'solo' });
    expect(fs.existsSync(path.join(launchDir, launch.LaunchConfigFile))).toBe(true);
    expect(() =>
      projectinit.validate({ target: launchDir, canvas: 'landscape-16x9', delivery: 'story', narration: 'solo' }),
    ).toThrow(/产品发布模式不能与卡点、歌曲讲解、讲故事或多角色对话同时启用/);
  });

  it('tracks brand audit gate, optional voice station, storyboard gate, and dynamic prompt brief injection', () => {
    const root = tempDir();
    projectinit.create({ target: root, canvas: 'landscape-16x9', delivery: 'launch', narration: 'solo' });

    expect(gateFilesFor(root)['gate-brief']).toEqual([launch.LaunchBriefFile]);
    expect(gateFilesFor(root)['gate-launch-storyboard']).toEqual([launch.LaunchStoryboardFile]);
    expect(storyboardGateFor(root)).toEqual({ id: 'gate-launch-storyboard', label: '分镜审核' });
    expect(() => assertStoryboardGateUnlocked(root, true)).toThrow(/gate-launch-storyboard/);

    // Complete intake -> current station stops at brief (Brand & Product Fact Verification Gate).
    fs.mkdirSync(path.join(root, 'production'), { recursive: true });
    fs.writeFileSync(path.join(root, 'production', 'input-inventory.md'), '# Inputs\n');
    const atBrief = computeStations(root, discoverScenes(root));
    expect(atBrief.current).toBe('brief');
    expect(atBrief.stations.find((s) => s.id === 'launch-voice')?.optional).toBe(true);

    // Save verified launch-brief.json -> stops at gate-brief waiting on user.
    const savedBrief = launch.saveLaunchBrief(root, {
      schema: 1,
      product_name: 'OrbitDB',
      tagline: 'Zero-latency local-first sync',
      target_audience: 'Full-stack developers',
      duration_seconds: 20,
      aspect_ratio: '16:9',
      language: 'en',
      audio_mode: 'music_sfx',
      palette: { bg: '#090b10', text: '#f8fafc', accent: '#6366f1' },
      typography: { display_font: 'Inter, sans-serif', body_font: 'Inter, sans-serif' },
      assets: [
        {
          id: 'logo',
          kind: 'logo',
          path: 'assets/logo.png',
          source: 'user_upload',
          label: 'OrbitDB Official Logo',
          verified: true,
        },
      ],
      value_props: [{ id: 'sync', text: 'Sub-millisecond local reads', source: 'Official docs', verified: true }],
      cta: { headline: 'Start free at orbitdb.example', url: 'orbitdb.example' },
    });

    const atGateBrief = computeStations(root, discoverScenes(root));
    expect(atGateBrief.stations.find((s) => s.id === 'brief')?.status).toBe('done');
    expect(atGateBrief.stations.find((s) => s.id === 'brief')?.detail).toContain('OrbitDB');
    expect(atGateBrief.current).toBe('gate-brief');
    expect(atGateBrief.waiting_on).toBe('user');

    // Confirm gate-brief -> skips optional style & launch-voice cleanly and lands directly on launch-storyboard!
    recordGate(root, 'gate-brief', new Date(), '品牌简报确认通过');
    const atStoryboard = computeStations(root, discoverScenes(root));
    expect(atStoryboard.current).toBe('launch-storyboard');

    // Save 5-act storyboard -> stops at gate-launch-storyboard, then unlocks render after confirmation!
    launch.saveLaunchStoryboard(
      root,
      {
        schema: 1,
        title: 'OrbitDB Launch Film',
        audio_mode: 'music_sfx',
        language: 'en',
        total_duration_seconds: 18,
        shots: [
          {
            id: 'scene-001',
            act: 'hook',
            duration_seconds: 3,
            headline: 'Instant local reads.',
            visual_direction: 'Bold kinetic title',
          },
          {
            id: 'scene-002',
            act: 'contrast',
            duration_seconds: 3,
            headline: 'Stop waiting on spinners.',
            visual_direction: 'Spinner shatters',
          },
          {
            id: 'scene-003',
            act: 'reveal',
            duration_seconds: 4,
            headline: 'Meet OrbitDB.',
            visual_direction: 'Live UI demo window',
          },
          {
            id: 'scene-004',
            act: 'proof',
            duration_seconds: 4,
            headline: 'Offline first. Always synced.',
            visual_direction: 'Dual-device sync flow',
          },
          {
            id: 'scene-005',
            act: 'cta',
            duration_seconds: 4,
            headline: 'Start free today',
            visual_direction: 'Official logo lockup',
            asset_ids: ['logo'],
          },
        ],
      },
      savedBrief.brief,
    );
    expect(computeStations(root, discoverScenes(root)).current).toBe('gate-launch-storyboard');
    recordGate(root, 'gate-launch-storyboard', new Date(), '分镜确认，开始渲染');
    expect(() => assertStoryboardGateUnlocked(root, true)).not.toThrow();
    expect(computeStations(root, discoverScenes(root)).current).toBe('render');

    // Dynamic prompt brief is automatically appended to runPrompt().
    const composed = project.runPrompt(root, '').prompt.toString('utf8');
    expect(composed).toContain('Product Hypercut');
    expect(composed).toContain('OrbitDB');
    expect(composed).toContain('#6366f1');
    expect(composed).toContain('OrbitDB Launch Film');

    // Storyboard review page reads gate-bound Launch storyboard even after scenes are scaffolded & storyboard is edited.
    const s1Dir = path.join(root, 'scenes', 'scene-001');
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.writeFileSync(path.join(s1Dir, 'transcription.srt'), '');
    fs.writeFileSync(
      path.join(s1Dir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 1,
        output: 'out.mp4',
        transcript: 'transcription.srt',
        text: 'Stale Old Headline',
      }),
    );
    fs.writeFileSync(path.join(s1Dir, 'prompt.md'), 'Stale old prompt body');

    // Update storyboard.json after scene_prepare -> readStoryboard must show new headline, visual_direction & duration!
    launch.saveLaunchStoryboard(
      root,
      {
        schema: 1,
        title: 'OrbitDB Launch Film v2',
        audio_mode: 'music_sfx',
        language: 'en',
        total_duration_seconds: 18,
        shots: [
          {
            id: 'scene-001',
            act: 'hook',
            duration_seconds: 2.5,
            headline: 'Updated Hook Headline',
            visual_direction: 'Updated kinetic glass reveal',
            ui_demo: 'Cursor clicks sync toggle',
          },
          {
            id: 'scene-002',
            act: 'contrast',
            duration_seconds: 3.5,
            headline: 'Stop waiting.',
            visual_direction: 'Spinner shatters',
          },
          {
            id: 'scene-003',
            act: 'reveal',
            duration_seconds: 4,
            headline: 'Meet OrbitDB.',
            visual_direction: 'Live UI demo window',
          },
          {
            id: 'scene-004',
            act: 'proof',
            duration_seconds: 4,
            headline: 'Offline first.',
            visual_direction: 'Dual-device sync flow',
          },
          {
            id: 'scene-005',
            act: 'cta',
            duration_seconds: 4,
            headline: 'Start free today',
            visual_direction: 'Logo lockup',
            asset_ids: ['logo'],
          },
        ],
      },
      savedBrief.brief,
    );
    const board = readStoryboard(root);
    expect(board.source).toBe('launch');
    expect(board.plan_path).toBe(launch.LaunchStoryboardFile);
    expect(board.doc_path).toBe(launch.LaunchStoryboardMdFile);
    expect(board.look?.accent).toBe('#6366f1');
    expect(board.scenes[0]).toMatchObject({
      id: 'scene-001',
      summary: 'Updated Hook Headline',
      text: 'Updated Hook Headline',
      seconds: 2.5,
      created: true,
    });
    expect(board.scenes[0].prompt?.content).toContain('Updated kinetic glass reveal');
    expect(board.scenes[0].prompt?.content).toContain('Cursor clicks sync toggle');
  });
});
