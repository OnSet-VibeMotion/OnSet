import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as launch from '@onset/engine/launch';
import * as scene from '@onset/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from './cli';
import { Buffer as OutBuffer } from './testutil';
import { describeToolCatalog, searchTools } from './toolsmcp';
import { ToolCallName, ToolSearchName } from './toolsmcp_policy';

const temps: string[] = [];
function tempDir(prefix = 'onset-launch-cli-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true });
});

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out = new OutBuffer();
  const err = new OutBuffer();
  const code = await execute(args, out, err);
  return { code, stdout: out.text, stderr: err.text };
}

async function runJson(args: string[]) {
  const res = await runCli(args);
  return { ...res, json: res.stdout.trim() ? JSON.parse(res.stdout) : null };
}

function payloadBytes(tools: Array<{ name: string; description: string; inputSchema: unknown }>): number {
  const wire = tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
  return globalThis.Buffer.byteLength(JSON.stringify(wire), 'utf8');
}

describe('launch CLI end-to-end scaffolding, brief audit, storyboard, cues, and gates', () => {
  it('runs init -> launch init -> brief set/validate -> storyboard set -> scene prepare -> launch cues -> status & gates', async () => {
    const proj = path.join(tempDir(), 'acme-launch');
    const initRes = await runJson([
      'init',
      proj,
      '--delivery',
      'launch',
      '--canvas',
      'landscape-16x9',
      '--skip-hyperframes',
      '--json',
    ]);
    expect(initRes.code, initRes.stderr || initRes.stdout).toBe(0);
    expect(initRes.json.data.delivery).toBe('launch');
    expect(fs.existsSync(path.join(proj, launch.LaunchConfigFile))).toBe(true);

    // Configure launch.yaml for 20s English pure-music + SFX launch film.
    const cfgRes = await runJson([
      'launch',
      'init',
      '--project-root',
      proj,
      '--audio-mode',
      'music_sfx',
      '--language',
      'en',
      '--duration-seconds',
      '20',
      '--source-url',
      'https://acme.example',
      '--json',
    ]);
    expect(cfgRes.code, cfgRes.stderr).toBe(0);
    expect(cfgRes.json.data.config).toMatchObject({
      audio_mode: 'music_sfx',
      language: 'en',
      duration_seconds: 20,
      source_url: 'https://acme.example',
    });

    // Place real local logo & screenshot files for Brand Audit Gate.
    fs.mkdirSync(path.join(proj, 'assets', 'brand'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'assets', 'brand', 'logo.png'), 'png-logo');
    fs.writeFileSync(path.join(proj, 'assets', 'brand', 'ui-main.png'), 'png-ui');

    const briefPayload = {
      schema: 1,
      product_name: 'Acme Studio',
      tagline: 'Design and ship motion in seconds',
      target_audience: 'Design engineers',
      duration_seconds: 20,
      aspect_ratio: '16:9',
      language: 'en',
      audio_mode: 'music_sfx',
      palette: { bg: '#0c0e14', text: '#f8fafc', accent: '#6366f1' },
      typography: { display_font: 'Inter, sans-serif', body_font: 'Inter, sans-serif' },
      assets: [
        {
          id: 'official-logo',
          kind: 'logo',
          path: 'assets/brand/logo.png',
          source: 'user_upload',
          label: 'Acme Official Logo',
          verified: true,
        },
        {
          id: 'main-ui',
          kind: 'screenshot',
          path: 'assets/brand/ui-main.png',
          source: 'captured',
          label: 'Acme Real Workspace',
          verified: true,
        },
      ],
      value_props: [
        { id: 'offline', text: 'Deterministic offline HTML rendering', source: 'Official README', verified: true },
      ],
      cta: { headline: 'Download Acme Studio', url: 'acme.example' },
    };
    const briefFile = path.join(tempDir(), 'brief.json');
    fs.writeFileSync(briefFile, JSON.stringify(briefPayload));

    const briefSet = await runJson([
      'launch',
      'brief',
      'set',
      '--project-root',
      proj,
      '--brief-json',
      `@${briefFile}`,
      '--check-files',
      '--json',
    ]);
    expect(briefSet.code, briefSet.stderr).toBe(0);
    expect(briefSet.json.data.brief.product_name).toBe('Acme Studio');

    const briefVal = await runJson(['launch', 'brief', 'validate', '--project-root', proj, '--check-files', '--json']);
    expect(briefVal.code, briefVal.stderr).toBe(0);
    expect(briefVal.json.data.ok).toBe(true);

    // Confirm gate-brief via CLI gate confirm.
    const gateBrief = await runJson([
      'gate',
      'confirm',
      'gate-brief',
      '--project-root',
      proj,
      '--said',
      '品牌简报核查通过',
      '--json',
    ]);
    expect(gateBrief.code, gateBrief.stderr).toBe(0);

    // Save 5-act storyboard.
    const sbPayload = {
      schema: 1,
      title: 'Acme Studio Launch',
      audio_mode: 'music_sfx',
      language: 'en',
      total_duration_seconds: 20,
      shots: [
        {
          id: 'scene-001',
          act: 'hook',
          duration_seconds: 2.5,
          headline: 'Motion at code speed.',
          visual_direction: 'Kinetic headline punch',
        },
        {
          id: 'scene-002',
          act: 'contrast',
          duration_seconds: 3.0,
          headline: 'Ditch messy keyframes.',
          visual_direction: 'Cluttered timeline dissolves',
        },
        {
          id: 'scene-003',
          act: 'reveal',
          duration_seconds: 3.5,
          headline: 'Meet Acme Studio.',
          visual_direction: 'Glass frame reveals real UI',
          ui_demo: 'Cursor clicks render',
          asset_ids: ['main-ui'],
        },
        {
          id: 'scene-004',
          act: 'reveal',
          duration_seconds: 3.5,
          headline: 'Live preview. Zero wait.',
          visual_direction: 'Command palette interaction',
          asset_ids: ['main-ui'],
        },
        {
          id: 'scene-005',
          act: 'proof',
          duration_seconds: 3.0,
          headline: '100% deterministic offline.',
          visual_direction: 'Frame-locked verification badges',
          asset_ids: ['main-ui'],
        },
        {
          id: 'scene-006',
          act: 'proof',
          duration_seconds: 2.0,
          headline: '16:9 and 9:16 ready.',
          visual_direction: 'Dual aspect ratio fan',
          asset_ids: ['main-ui'],
        },
        {
          id: 'scene-007',
          act: 'cta',
          duration_seconds: 2.5,
          headline: 'Download Acme Studio',
          visual_direction: 'Brand lockup & URL hold',
          asset_ids: ['official-logo'],
        },
      ],
    };
    const sbFile = path.join(tempDir(), 'storyboard.json');
    fs.writeFileSync(sbFile, JSON.stringify(sbPayload));

    const sbSet = await runJson([
      'launch',
      'storyboard',
      'set',
      '--project-root',
      proj,
      '--storyboard-json',
      `@${sbFile}`,
      '--json',
    ]);
    expect(sbSet.code, sbSet.stderr).toBe(0);
    expect(sbSet.json.data.storyboard.shots).toHaveLength(7);

    // Scaffold pure-visual scenes using empty transcription.srt + scene_prepare + launch cues.
    fs.writeFileSync(path.join(proj, 'transcription.srt'), '');
    fs.mkdirSync(path.join(proj, 'production'), { recursive: true });
    fs.writeFileSync(
      path.join(proj, 'production', 'scene-briefs.json'),
      JSON.stringify({
        scenes: sbPayload.shots.map((s) => ({
          id: s.id,
          text: s.headline,
          prompt: `Act: ${s.act}. ${s.visual_direction}`,
        })),
      }),
    );
    const prep = await runJson(['scene', 'prepare', '--project-root', proj, '--srt', 'transcription.srt', '--json']);
    expect(prep.code, prep.stderr).toBe(0);
    expect(prep.json.data.created).toBe(7);

    const cues = await runJson(['launch', 'cues', 'scenes/', '--project-root', proj, '--json']);
    expect(cues.code, cues.stderr).toBe(0);
    expect(cues.json.data.summary.total_frames).toBe(600);
    expect(scene.load(path.join(proj, 'scenes', 'scene-001')).duration_seconds).toBe(2.5);

    // Pure-music launch shots (without scene.json timing block) work seamlessly with sfx render-events via launch/cues.json!
    fs.writeFileSync(
      path.join(proj, 'scenes', 'scene-001', 'sfx-events.json'),
      JSON.stringify({
        schema: 1,
        events: [{ id: 'ev-hit', frame: 6, preset: 'ui-pop', gain_db: -6 }],
      }),
    );
    const foleyRes = await runJson(['sfx', 'render-events', '--project-root', proj, '--json']);
    expect(foleyRes.code, foleyRes.stderr || foleyRes.stdout).toBe(0);
    expect(foleyRes.json.data.total_frames).toBe(600);
    expect(foleyRes.json.data.rendered_event_count).toBe(1);
    expect(fs.existsSync(path.join(proj, 'production', 'audio', 'foley-bed.wav'))).toBe(true);

    const launchStatus = await runJson(['launch', 'status', '--project-root', proj, '--json']);
    expect(launchStatus.code, launchStatus.stderr).toBe(0);
    expect(launchStatus.json.data.brief.ok).toBe(true);
    expect(launchStatus.json.data.storyboard.ok).toBe(true);
    expect(launchStatus.json.data.cues.total_frames).toBe(600);

    const projStatus = await runJson(['status', '--project-root', proj, '--json']);
    expect(projStatus.code, projStatus.stderr).toBe(0);
    expect(projStatus.json.data.flow).toBe('launch');
    expect(projStatus.json.data.artifacts).toMatchObject({
      launch_brief: true,
      launch_storyboard: true,
      launch_cues: true,
    });
  });
});

describe('launch compact MCP byte budget (+0 B) and on-demand discovery', () => {
  function withFlowDir(flowId: string | null, fn: (dir: string) => void): void {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-launch-mcp-'));
    try {
      if (flowId) {
        fs.writeFileSync(
          path.join(dir, 'onset.flow.json'),
          JSON.stringify({ version: 1, production: { id: flowId, canvas: 'landscape-16x9' } }),
        );
      }
      fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  it('adds 0 bytes to eager compact MCP schemas and discovers all launch_* ops via tool_search / tool_call', () => {
    for (const flowId of ['speech', 'beat', 'song', 'story', 'launch', null] as const) {
      withFlowDir(flowId, (dir) => {
        const compact = describeToolCatalog('orchestrator', dir);
        const exposedNames = compact.exposed.map((t) => t.name);
        // 所有 launch_* 绝不进入 eager CompactCoreOps，保证顶层紧凑声明字节增量严格为 +0 B。
        expect(
          exposedNames.some((n) => n.startsWith('launch_')),
          `flow=${flowId ?? 'none'}`,
        ).toBe(false);
        expect(exposedNames).toContain(ToolSearchName);
        expect(exposedNames).toContain(ToolCallName);
        const maxBytes = flowId === null ? 24_000 : 18_000;
        expect(payloadBytes(compact.exposed), `flow=${flowId ?? 'none'}`).toBeLessThan(maxBytes);

        if (flowId === 'launch') {
          const allNames = compact.all.map((t) => t.name);
          expect(allNames).toContain('launch_init');
          expect(allNames).toContain('launch_brief_set');
          expect(allNames).toContain('launch_brief_validate');
          expect(allNames).toContain('launch_storyboard_set');
          expect(allNames).toContain('launch_cues');
          expect(allNames).toContain('brand_kit_list');
          expect(allNames).not.toContain('beat_analyze');
          expect(allNames).not.toContain('song_generate');
          expect(allNames).not.toContain('story_bible_set');

          const byCn = searchTools(compact, { query: '产品发布' });
          expect(byCn.isError).toBe(false);
          expect(byCn.text).toContain('launch_brief_set');

          const byCat = searchTools(compact, { category: 'launch' });
          expect(byCat.isError).toBe(false);
          expect(byCat.text).toContain('launch_cues');
          expect(byCat.text).toContain('[经 tool_call]');
        }
      });
    }
  });
});
