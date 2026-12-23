/**
 * CLI 自主制片模式（SKILL.md 自主剧本、prompt show/guide --mode、scene run-all --skip-pilot-gate）单元测试。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as flow from '@onset/engine/flow';
import { parseWorkerOutput } from '@onset/engine/opworker';
import * as project from '@onset/engine/project';
import * as studio from '@onset/engine/studio';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { runOpWorker } from './ops/worker';
import { Buffer, initProject, setenv } from './testutil';
import { describeToolCatalog, prepareCall, serveToolsMCP } from './toolsmcp';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

async function runSplit(args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const prev = process.cwd();
  const stdout = new Buffer();
  const stderr = new Buffer();
  try {
    if (cwd) process.chdir(cwd);
    const code = await execute(args, stdout, stderr);
    return { code, stdout: stdout.text, stderr: stderr.text };
  } finally {
    process.chdir(prev);
  }
}

async function setupPilotProject(pilotGate: boolean): Promise<string> {
  const root = await initProject();
  fs.writeFileSync(path.join(root, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=claude\n');
  flow.recordFlow(root, { id: 'speech', canvas: 'vertical-3x4', pilot_gate: pilotGate, pilot_scene: 'scene-001' });
  fs.mkdirSync(path.join(root, 'production'), { recursive: true });
  fs.writeFileSync(path.join(root, 'production', 'scene-plan.json'), '{}');
  fs.writeFileSync(path.join(root, 'production', 'treatment.md'), '# 处理方案');
  for (const [id, dur] of [
    ['scene-001', 1],
    ['scene-002', 1.017],
  ] as const) {
    const dir = path.join(root, 'scenes', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:01,000\nhi\n');
    fs.writeFileSync(
      path.join(dir, 'scene.json'),
      JSON.stringify({ id, duration_seconds: dur, output: `${id}.mp4`, transcript: 'transcript.srt', text: 'hi' }),
    );
    fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas:\n  width_px: 1080\n  height_px: 1440\n  fps: 30\n---\n');
  }
  return root;
}

describe('Change 1: skills/onset-cli/SKILL.md autonomous runbook', () => {
  it('stays concise (<200 lines) and documents up-front alignment + end-to-end autonomous CLI workflow', () => {
    const skillPath = path.join(repoRoot, 'skills', 'onset-cli', 'SKILL.md');
    const content = fs.readFileSync(skillPath, 'utf8');
    expect(content.split('\n').length).toBeLessThan(200);
    for (const token of [
      '片场',
      'onset setup --json',
      'onset film-style list --compact --limit 20 --json',
      'onset voice catalog --json',
      'onset init',
      'onset film-style use',
      'production/script-final.md',
      'onset align text --script production/script-final.md --out production/audio/tts-text.txt --json',
      'onset voice synthesize',
      '--voice',
      'onset align run',
      'onset align build',
      'transcription-production.srt',
      'onset audio timing-report',
      'onset prompt guide assemble --json',
      'onset scene prepare --json',
      'onset scene cues',
      'onset scene run-all scenes --skip-pilot-gate --json',
      'onset scene seams scenes/ --json',
      'onset scene qa-probe',
      'onset media frame-qc',
      'onset scene run',
      'onset concat',
      '--strict-seams',
      'onset sfx render-events',
      'onset audio mix',
      'onset review',
      'onset review join-profile',
      'onset review deliver-gate',
      'Cinema-Grade Invisible-Edit Standard',
      'Match Cut / Graphic Match',
      'J-Cut / L-Cut audio bridges',
      'production/audio/candidate.mp4',
      'onset validate video final.mp4',
      'studio_show',
      'studio_confirm',
    ]) {
      expect(content).toContain(token);
    }
    // scene prepare 必须排在 scene cues 之前；scene seams 必须排在 scene run-all 之后、concat 之前
    expect(content.indexOf('onset scene prepare --json')).toBeLessThan(content.indexOf('onset scene cues scenes/'));
    expect(content.indexOf('onset scene run-all scenes --skip-pilot-gate --json')).toBeLessThan(
      content.indexOf('onset scene seams scenes/ --json'),
    );
    expect(content.indexOf('onset scene seams scenes/ --json')).toBeLessThan(
      content.indexOf('onset concat scenes/ --out production/silent-master.mp4 --json'),
    );
  });
});

describe('Change 2: prompt guide / prompt show --mode cli | studio', () => {
  it('defaults to cli mode with autonomous header in pure CLI and keeps stdout/JSON consistent', async () => {
    const root = await initProject();
    const rawGuide = project.composeProjectPrompt(root, 'render', true).text;
    const rawShow = project.runPrompt(root, '').prompt.toString('utf8');

    // prompt guide 默认 cli 模式
    const guidePlain = await runSplit(['prompt', 'guide', 'render', '--project-root', root]);
    expect(guidePlain.code, guidePlain.stderr).toBe(0);
    expect(guidePlain.stdout).toContain('纯 CLI 自主执行模式覆盖说明');
    expect(guidePlain.stdout).toContain('覆盖正文中的 MCP 执行约定');
    expect(guidePlain.stdout).toContain('onset ops schema');
    expect(guidePlain.stdout).toContain('studio_show');
    expect(guidePlain.stdout).toContain('studio_confirm');
    expect(guidePlain.stdout).toContain('--skip-pilot-gate');
    expect(guidePlain.stdout).toContain('onset gate confirm');
    expect(guidePlain.stdout).toContain('onset scene seams');
    expect(guidePlain.stdout).toContain('电影级隐形剪辑转场准则');
    expect(guidePlain.stdout.endsWith(rawGuide)).toBe(true);

    const guideJsonRes = await runSplit(['prompt', 'guide', 'render', '--project-root', root, '--json']);
    expect(guideJsonRes.code, guideJsonRes.stderr).toBe(0);
    const guideJson = JSON.parse(guideJsonRes.stdout) as {
      ok: boolean;
      data: { mode: string; stage: string; text: string; bytes: number };
    };
    expect(guideJson.ok).toBe(true);
    expect(guideJson.data.mode).toBe('cli');
    expect(guideJson.data.stage).toBe('render');
    expect(guideJson.data.text).toBe(guidePlain.stdout);
    expect(guideJson.data.bytes).toBe(globalThis.Buffer.byteLength(guidePlain.stdout, 'utf8'));

    // prompt show 默认 cli 模式
    const showPlain = await runSplit(['prompt', 'show', '--project-root', root]);
    expect(showPlain.code, showPlain.stderr).toBe(0);
    expect(showPlain.stdout).toContain('纯 CLI 自主执行模式覆盖说明');
    expect(showPlain.stdout.endsWith(rawShow)).toBe(true);

    const showJsonRes = await runSplit(['prompt', 'show', '--project-root', root, '--json']);
    expect(showJsonRes.code, showJsonRes.stderr).toBe(0);
    const showJson = JSON.parse(showJsonRes.stdout) as {
      ok: boolean;
      data: { mode: string; text: string; bytes: number };
    };
    expect(showJson.ok).toBe(true);
    expect(showJson.data.mode).toBe('cli');
    expect(showJson.data.text).toBe(showPlain.stdout);
    expect(showJson.data.bytes).toBe(globalThis.Buffer.byteLength(showPlain.stdout, 'utf8'));

    // --mode studio 原样输出
    const guideStudio = await runSplit(['prompt', 'guide', 'render', '--project-root', root, '--mode', 'studio']);
    expect(guideStudio.code, guideStudio.stderr).toBe(0);
    expect(guideStudio.stdout).toBe(rawGuide);
    expect(guideStudio.stdout).not.toContain('纯 CLI 自主执行模式覆盖说明');

    const guideStudioJson = await runSplit([
      'prompt',
      'guide',
      'render',
      '--project-root',
      root,
      '--mode',
      'studio',
      '--json',
    ]);
    expect(guideStudioJson.code, guideStudioJson.stderr).toBe(0);
    expect(JSON.parse(guideStudioJson.stdout).data).toMatchObject({ mode: 'studio', text: rawGuide });

    const showStudio = await runSplit(['prompt', 'show', '--project-root', root, '--mode', 'studio']);
    expect(showStudio.code, showStudio.stderr).toBe(0);
    expect(showStudio.stdout).toBe(rawShow);

    // 非法 --mode 报错并列出可选值
    const badMode = await runSplit(['prompt', 'guide', 'render', '--project-root', root, '--mode', 'bogus']);
    expect(badMode.code).toBe(1);
    expect(badMode.stderr).toContain('cli | studio');
  });

  it('defaults to studio raw output under ONSET_STUDIO_INBOX and preserves MCP flow_guide behavior', async () => {
    const root = await initProject();
    const rawGuide = project.composeProjectPrompt(root, 'render', true).text;
    const rawShow = project.runPrompt(root, '').prompt.toString('utf8');

    // MCP schema 不暴露 cliOnly 的 mode 参数
    const mcpGuide = describeToolCatalog('orchestrator').all.find((t) => t.name === 'flow_guide')!;
    expect(mcpGuide.inputSchema.properties).not.toHaveProperty('mode');

    // 即使未设置 ONSET_STUDIO_INBOX，经 __op worker（MCP / 客户端后端）调用 flow_guide 仍默认 studio 原样输出
    const workerOut = new Buffer();
    const workerCode = await runOpWorker(
      'flow_guide',
      JSON.stringify({ project_root: root, stage: 'render' }),
      workerOut,
      new AbortController().signal,
      false,
    );
    expect(workerCode).toBe(0);
    const parsed = parseWorkerOutput(workerOut.text);
    expect(parsed.text).toBe(rawGuide);
    expect(parsed.text).not.toContain('纯 CLI 自主执行模式覆盖说明');
    expect(parsed.result?.data).toMatchObject({ mode: 'studio', stage: 'render', text: rawGuide });

    // 客户端会话（ONSET_STUDIO_INBOX 存在）下 CLI 默认也退回 studio 原样输出
    setenv('ONSET_STUDIO_INBOX', path.join(root, 'production', 'studio', 'inbox', 'turn-1'));
    const studioGuide = await runSplit(['prompt', 'guide', 'render', '--project-root', root, '--json']);
    expect(studioGuide.code, studioGuide.stderr).toBe(0);
    expect(JSON.parse(studioGuide.stdout).data).toMatchObject({ mode: 'studio', text: rawGuide });

    const studioShow = await runSplit(['prompt', 'show', '--project-root', root, '--json']);
    expect(studioShow.code, studioShow.stderr).toBe(0);
    expect(JSON.parse(studioShow.stdout).data).toMatchObject({ mode: 'studio', text: rawShow });

    // 客户端会话下即便显式传 --mode cli，也不得建议托管会话必然拒绝的 --skip-pilot-gate 或 onset gate confirm
    const explicitCliInStudio = await runSplit([
      'prompt',
      'guide',
      'render',
      '--project-root',
      root,
      '--mode',
      'cli',
      '--json',
    ]);
    expect(explicitCliInStudio.code, explicitCliInStudio.stderr).toBe(0);
    const explicitData = JSON.parse(explicitCliInStudio.stdout).data as { mode: string; text: string };
    expect(explicitData.mode).toBe('cli');
    expect(explicitData.text).toContain('ONSET_STUDIO_INBOX');
    expect(explicitData.text).not.toContain('--skip-pilot-gate');
    expect(explicitData.text).not.toContain('onset gate confirm');
  });
});

describe('Change 3: scene run-all --skip-pilot-gate with strict Desktop/MCP isolation', () => {
  it('allows --skip-pilot-gate in pure CLI while preserving default pilot_gate behavior', async () => {
    const root = await setupPilotProject(true);

    // 默认不传 --skip-pilot-gate：仍被 pilot_gate 拦住，并给出 gate confirm 与 --skip-pilot-gate 提示
    const blocked = await runSplit(['scene', 'run-all', 'scenes'], root);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('单镜打样闸门');
    expect(blocked.stderr).toContain('onset gate confirm gate-pilot');
    expect(blocked.stderr).toContain('--skip-pilot-gate');

    // 纯 CLI 传 --skip-pilot-gate：跳过 pilot_gate，继续走到整数帧校验
    const skipped = await runSplit(['scene', 'run-all', 'scenes', '--skip-pilot-gate'], root);
    expect(skipped.code).toBe(1);
    expect(skipped.stderr).not.toContain('单镜打样闸门');
    expect(skipped.stderr).toContain('整数帧');
  });

  it('unconditionally refuses --skip-pilot-gate in Desktop Studio sessions (ONSET_STUDIO_INBOX)', async () => {
    const root = await setupPilotProject(true);
    setenv('ONSET_STUDIO_INBOX', path.join(root, 'production', 'studio', 'inbox', 'turn-1'));

    const refused = await runSplit(['scene', 'run-all', 'scenes', '--skip-pilot-gate'], root);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('ONSET_STUDIO_INBOX');
    expect(refused.stderr).toContain('--skip-pilot-gate');

    // 即使分镜已确认、项目未开 pilot_gate，客户端会话里传 --skip-pilot-gate 依然被拒
    const rootNoPilot = await setupPilotProject(false);
    studio.recordGate(rootNoPilot, 'gate-storyboard', new Date(), '确认分镜');
    const refusedNoPilot = await runSplit(['scene', 'run-all', 'scenes', '--skip-pilot-gate'], rootNoPilot);
    expect(refusedNoPilot.code).toBe(1);
    expect(refusedNoPilot.stderr).toContain('ONSET_STUDIO_INBOX');

    // 客户端会话不传 --skip-pilot-gate 时保持原行为（pilot_gate 错误不提示 --skip-pilot-gate）
    studio.recordGate(root, 'gate-storyboard', new Date(), '确认分镜');
    const studioBlocked = await runSplit(['scene', 'run-all', 'scenes'], root);
    expect(studioBlocked.code).toBe(1);
    expect(studioBlocked.stderr).toContain('studio_confirm');
    expect(studioBlocked.stderr).not.toContain('--skip-pilot-gate');
  });

  it('never exposes skip_pilot_gate in MCP schema and rejects it before spawning any worker', async () => {
    const tool = describeToolCatalog('orchestrator').all.find((t) => t.name === 'scene_run_all')!;
    expect(tool.inputSchema.properties).not.toHaveProperty('skip_pilot_gate');
    expect(tool.help).not.toContain('skip_pilot_gate');

    expect(() => prepareCall(tool, { scenes: 'scenes/', skip_pilot_gate: true })).toThrow(/skip_pilot_gate/);

    // 通过 MCP tools/call 传入 skip_pilot_gate 直接报错且不起任何执行进程
    let spawned = 0;
    const replies = new Map<unknown, { result?: { isError?: boolean; content?: { text?: string }[] } }>();
    async function* lines() {
      yield JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'scene_run_all', arguments: { scenes: 'scenes/', skip_pilot_gate: true } },
      });
    }
    await serveToolsMCP(
      lines(),
      (line) => {
        const msg = JSON.parse(line);
        replies.set(msg.id, msg);
      },
      'orchestrator',
      () => {
        spawned++;
        throw new Error('should not spawn');
      },
    );
    expect(spawned).toBe(0);
    expect(replies.get(1)?.result?.isError).toBe(true);
    expect(replies.get(1)?.result?.content?.[0]?.text).toContain('skip_pilot_gate');

    // 即便直接走 __op worker 传入 skip_pilot_gate，cliOnly 也会将其剥离，pilot_gate 仍然生效
    const root = await setupPilotProject(true);
    const workerOut = new Buffer();
    const prev = process.cwd();
    try {
      process.chdir(root);
      const code = await runOpWorker(
        'scene_run_all',
        JSON.stringify({ scenes: 'scenes', skip_pilot_gate: true }),
        workerOut,
        new AbortController().signal,
        false,
      );
      expect(code).toBe(1);
      const workerErr = parseWorkerOutput(workerOut.text).result?.error ?? '';
      expect(workerErr).toContain('单镜打样闸门');
      // 非直接 CLI（MCP / __op worker）调用不得显示不可用的 --skip-pilot-gate 跳过提示
      expect(workerErr).not.toContain('--skip-pilot-gate');
    } finally {
      process.chdir(prev);
    }
  });
});
