/**
 * Agent-First CLI（P0 / P1 / P2）综合单元测试与集成测试。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as flow from '@onset/engine/flow';
import { PinnedVersion } from '@onset/engine/hyperframes';
import * as series from '@onset/engine/series';
import { describe, expect, it } from 'vitest';
import { execute, newRoot } from './cli';
import { ref } from './cobra';
import { installCliShim } from './install_cli_cmd';
import { opCommand, renderCliExample } from './ops/cli';
import { allOps, findOp, normalizeParams, normalizeToolParams } from './ops/op';
import { Buffer, initProject, run, setenv, tempDir } from './testutil';
import { describeToolCatalog, searchTools } from './toolsmcp';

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

describe('P0-1: install-cli shim and real version', () => {
  it('installs executable shim, checks PATH, protects non-onset files, and supports --dry-run / --force / --json', async () => {
    const dir = tempDir();
    const fakeBundle = path.join(tempDir(), 'onset.cjs');
    fs.writeFileSync(fakeBundle, '// fake bundle\n');

    // dry-run 不落盘
    const dry = await runSplit(['install-cli', '--dir', dir, '--target', fakeBundle, '--dry-run', '--json']);
    expect(dry.code, dry.stderr).toBe(0);
    const dryJson = JSON.parse(dry.stdout) as {
      ok: boolean;
      data: { shim: string; dry_run: boolean; in_path: boolean };
    };
    expect(dryJson.ok).toBe(true);
    expect(dryJson.data.dry_run).toBe(true);
    expect(fs.existsSync(dryJson.data.shim)).toBe(false);

    // 真实写入并检查可执行权限
    const installed = installCliShim({ dir, target: fakeBundle, env: { PATH: dir } });
    expect(installed.in_path).toBe(true);
    expect(fs.existsSync(installed.shim)).toBe(true);
    expect(fs.readFileSync(installed.shim, 'utf8')).toContain('onset-cli-shim');
    expect(fs.readFileSync(installed.shim, 'utf8')).toContain(fakeBundle);

    // 保护非 onset 同名文件，未传 --force 拒绝覆盖
    fs.writeFileSync(installed.shim, '#!/bin/sh\necho custom\n');
    expect(() => installCliShim({ dir, target: fakeBundle })).toThrow(/不是 onset 安装的 shim/);
    const forced = installCliShim({ dir, target: fakeBundle, force: true });
    expect(forced.overwritten).toBe(true);
    expect(fs.readFileSync(forced.shim, 'utf8')).toContain('onset-cli-shim');
  });
});

describe('P0-2: unknown subcommands exit non-zero on all command groups', () => {
  it('exits 1 with stderr error and suggestions on subgroup unknown commands', async () => {
    for (const argv of [
      ['scene', 'nonexistent'],
      ['scene', 'rn'],
      ['series', 'bogus'],
      ['gate', 'unknown'],
      ['ops', 'nope'],
    ]) {
      const res = await runSplit(argv);
      expect(res.code, argv.join(' ')).toBe(1);
      expect(res.stdout, `${argv.join(' ')} stdout should be empty`).toBe('');
      expect(res.stderr).toContain('unknown command');
    }
    const typo = await runSplit(['scene', 'rn']);
    expect(typo.stderr).toContain('Did you mean this?');
    expect(typo.stderr).toContain('run');
  });
});

describe('P0-3: real CLI --help examples, (required) markers, and context-aware errors', () => {
  it('renders MCP op.examples into real CLI commands without mutating op.examples', () => {
    const op = findOp('scene_run_all')!;
    expect(op.examples?.some((e) => e.startsWith('scene_run_all('))).toBe(true);
    const rendered = renderCliExample(
      op,
      'scene_run_all({"scenes": "scenes/", "only_scenes": ["scene-001", "scene-004"], "force": true})',
    );
    expect(rendered).toBe('onset scene run-all scenes/ --only-scenes scene-001 --only-scenes scene-004 --force');

    const hf = findOp('hyperframes')!;
    expect(renderCliExample(hf, 'hyperframes({"subcommand": "check", "args": ["--json"]})')).toBe(
      'onset hyperframes check --json',
    );
  });

  it('shows real CLI examples and (required) flags in --help for all ops', async () => {
    const help = await runSplit(['review-comments', 'add', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('onset review-comments add');
    expect(help.stdout).not.toContain('review_comments_add({');
    expect(help.stdout).toMatch(/--scope[\s\S]*\(required\)/);
    expect(help.stdout).toMatch(/--target[\s\S]*\(required\)/);
    expect(help.stdout).toMatch(/--text[\s\S]*\(required\)/);

    // 遍历全部操作，确认没有任何 CLI --help 残留 MCP 函数调用示例。
    const { root } = newRoot(new Buffer(), new Buffer());
    for (const op of allOps()) {
      if (op.cli.length === 0 || !op.examples?.length) continue;
      let cursor = root;
      for (const seg of op.cli) {
        const next = cursor.commands().find((c) => c.name() === seg);
        expect(next, `missing command ${op.cli.join(' ')}`).toBeDefined();
        cursor = next!;
      }
      expect(cursor.example, op.name).toContain(`onset ${op.cli.join(' ')}`);
      expect(cursor.example, op.name).not.toContain(`${op.name}({`);
    }
  });

  it('formats errors with --kebab-case and --help in CLI mode while preserving MCP messages', async () => {
    const cliErr = await runSplit(['review-comments', 'add']);
    expect(cliErr.code).toBe(1);
    expect(cliErr.stderr).toContain('onset review-comments add');
    expect(cliErr.stderr).toContain('--scope');
    expect(cliErr.stderr).toContain('onset review-comments add --help');
    expect(cliErr.stderr).not.toContain('tool_help(');

    // MCP 模式仍保留原有格式
    const op = findOp('review_comments_add')!;
    expect(() => normalizeToolParams(op, { bogus: 1 })).toThrow(/tool_help\(/);
    expect(() => normalizeParams(op, { bogus: 1 }, { mode: 'cli' })).toThrow(/onset review-comments add --help/);
  });
});

describe('P0-4: global --json output contract', () => {
  it('returns pure single JSON on stdout and routes human logs to stderr for ops and non-op commands', async () => {
    const root = path.join(tempDir(), 'proj');
    const initRes = await runSplit(['init', root, '--canvas', 'vertical-3x4', '--skip-hyperframes', '--json']);
    expect(initRes.code, initRes.stderr).toBe(0);
    const initJson = JSON.parse(initRes.stdout) as {
      ok: boolean;
      command: string;
      data: { canvas: string; target: string };
    };
    expect(initJson.ok).toBe(true);
    expect(initJson.command).toBe('init');
    expect(initJson.data.canvas).toBe('vertical-3x4');
    expect(initRes.stderr).toContain('警告：已跳过 HyperFrames 技能安装');

    fs.writeFileSync(path.join(root, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=claude\n');
    const cfgRes = await runSplit(['config', 'get', 'RENDERER', '--json'], root);
    expect(cfgRes.code, cfgRes.stderr).toBe(0);
    const cfgJson = JSON.parse(cfgRes.stdout) as {
      ok: boolean;
      command: string;
      op: string;
      data: { key: string; value: string };
    };
    expect(cfgJson).toEqual({
      ok: true,
      command: 'config get',
      op: 'config_get',
      data: { key: 'RENDERER', value: 'claude' },
    });

    // 失败时也输出规范 JSON 错误并保持非零退出码
    const badRes = await runSplit(['config', 'get', 'NO_SUCH_KEY', '--json'], root);
    expect(badRes.code).toBe(1);
    const badJson = JSON.parse(badRes.stdout) as { ok: boolean; error: string; code: number };
    expect(badJson.ok).toBe(false);
    expect(badJson.code).toBe(1);
    expect(badJson.error).toContain('ORCHESTRATOR');

    // setup --check --json 输出结构化结果（缺项时退出码 1 且 stdout 仍是合法 JSON）
    const emptyData = tempDir();
    setenv('XDG_DATA_HOME', emptyData);
    const checkRes = await runSplit(['setup', '--check', '--only', 'skills', '--json']);
    expect([0, 1]).toContain(checkRes.code);
    const checkJson = JSON.parse(checkRes.stdout) as {
      ok: boolean;
      command: string;
      data: { mode: string; items: unknown[] };
    };
    expect(checkJson.command).toBe('setup');
    expect(checkJson.data.mode).toBe('check');
    expect(checkJson.data.items.length).toBeGreaterThan(0);
  });
});

describe('P0-5: onset status & onset gate unlock pilot_gate without deadlock', () => {
  it('inspects project status, confirms/resets gate-pilot in pure CLI, and blocks bypass in studio session', async () => {
    const root = await initProject();
    fs.writeFileSync(path.join(root, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=claude\n');
    flow.recordFlow(root, { id: 'speech', canvas: 'vertical-3x4', pilot_gate: true, pilot_scene: 'scene-001' });

    // 建立两个镜头（scene-001 为代表镜，scene-002 为后续镜，用非整数帧检验解锁后是否能走到闸门之后）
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
      fs.writeFileSync(
        path.join(dir, 'frame.md'),
        '---\ncanvas:\n  width_px: 1080\n  height_px: 1440\n  fps: 30\n---\n',
      );
    }

    // 未确认前 scene run-all 被 pilot_gate 拦住，且纯 CLI 提示给出可执行 onset gate confirm 命令
    const blocked = await runSplit(['scene', 'run-all', 'scenes'], root);
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain('onset gate confirm gate-pilot');

    // onset status --json 返回完整状态与待确认关卡
    const st = await runSplit(['status', '--project-root', root, '--json']);
    expect(st.code, st.stderr).toBe(0);
    const stJson = JSON.parse(st.stdout) as {
      ok: boolean;
      data: { flow: string; canvas: string; pending_gates: string[] };
    };
    expect(stJson.ok).toBe(true);
    expect(stJson.data.flow).toBe('speech');
    expect(stJson.data.canvas).toBe('vertical-3x4');
    expect(stJson.data.pending_gates).toContain('gate-pilot');

    // 产出代表镜 MP4 后，通过 onset gate confirm 解锁
    fs.writeFileSync(path.join(root, 'scenes', 'scene-001', 'scene-001.mp4'), 'fake-mp4-bytes');
    const confirmed = await runSplit([
      'gate',
      'confirm',
      'pilot',
      '--said',
      '代表镜确认通过',
      '--project-root',
      root,
      '--json',
    ]);
    expect(confirmed.code, confirmed.stderr).toBe(0);
    const confirmJson = JSON.parse(confirmed.stdout) as {
      ok: boolean;
      data: { gate: string; record: { said: string } };
    };
    expect(confirmJson.data.gate).toBe('gate-pilot');
    expect(confirmJson.data.record.said).toBe('代表镜确认通过');

    // 解锁后 scene run-all 通过 pilot_gate 并到达后续整数帧校验
    const afterUnlock = await runSplit(['scene', 'run-all', 'scenes'], root);
    expect(afterUnlock.code).toBe(1);
    expect(afterUnlock.stderr).not.toContain('单镜打样闸门');
    expect(afterUnlock.stderr).toContain('整数帧');

    // gate list 显示已确认
    const listed = await runSplit(['gate', 'list', '--project-root', root, '--json']);
    const listJson = JSON.parse(listed.stdout) as { data: { gates: { id: string; status: string }[] } };
    expect(listJson.data.gates.find((g) => g.id === 'gate-pilot')?.status).toBe('confirmed');

    // 客户端会话内（ONSET_STUDIO_INBOX 存在）禁止用 CLI gate confirm/reset 绕过
    setenv('ONSET_STUDIO_INBOX', path.join(root, 'production', 'studio', 'inbox', 'turn-1'));
    const refused = await runSplit(['gate', 'confirm', 'gate-pilot', '--said', 'bypass', '--project-root', root]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('ONSET_STUDIO_INBOX');
    delete process.env.ONSET_STUDIO_INBOX;

    // gate reset 清除确认记录
    const resetRes = await runSplit(['gate', 'reset', 'gate-pilot', '--project-root', root, '--json']);
    expect(resetRes.code, resetRes.stderr).toBe(0);
    expect(JSON.parse(resetRes.stdout).data.removed).toEqual(['gate-pilot']);
  });
});

describe('P1-1: ops list and ops schema introspection', () => {
  it('lists filtered operations and returns machine-readable schema for CLI path or MCP name', async () => {
    const listed = await runSplit(['ops', 'list', '--domain', 'scene', '--json']);
    expect(listed.code, listed.stderr).toBe(0);
    const listJson = JSON.parse(listed.stdout) as { data: { total: number; ops: { op: string; cli: string }[] } };
    expect(listJson.data.total).toBeGreaterThan(5);
    expect(listJson.data.ops.some((o) => o.op === 'scene_run_all' && o.cli === 'onset scene run-all')).toBe(true);

    const byCli = await runSplit(['ops', 'schema', 'scene', 'run-all', '--json']);
    expect(byCli.code, byCli.stderr).toBe(0);
    const schemaA = JSON.parse(byCli.stdout).data;
    expect(schemaA.op).toBe('scene_run_all');
    expect(schemaA.cli).toBe('onset scene run-all');
    expect(schemaA.input_schema.required).toEqual(['scenes']);
    expect(schemaA.cli_examples.some((e: string) => e.startsWith('onset scene run-all '))).toBe(true);

    const byMcp = await runSplit(['ops', 'schema', 'review_comments_add', '--json']);
    expect(byMcp.code, byMcp.stderr).toBe(0);
    const schemaB = JSON.parse(byMcp.stdout).data;
    expect(schemaB.input_schema.properties.scope.enum).toEqual(['project', 'frame', 'element']);
    expect(schemaB.params.find((p: { name: string }) => p.name === 'annotation_json')?.file_ref).toBe(true);
  });
});

describe('P1-2: --input-json and @file parameter loading', () => {
  it('loads parameters from --input-json file/stdin and allows CLI flag override', async () => {
    const root = await initProject();
    const payloadFile = path.join(tempDir(), 'comment.json');
    fs.writeFileSync(
      payloadFile,
      JSON.stringify({
        project_root: root,
        scope: 'project',
        target: 'frame.md',
        text: '来自 JSON 文件',
      }),
    );
    // CLI flag 覆盖 JSON 中的 text
    const res = await runSplit([
      'review-comments',
      'add',
      '--input-json',
      payloadFile,
      '--text',
      '命令行覆盖后的正文',
      '--json',
    ]);
    expect(res.code, res.stderr).toBe(0);
    const parsed = JSON.parse(res.stdout) as { ok: boolean; data: { comment: { text: string } } };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.comment.text).toBe('命令行覆盖后的正文');

    // 通过可注入 stdin reader 验证 --input-json -
    const out = new Buffer();
    const err = new Buffer();
    const op = findOp('presenter_remap')!;
    const inputJson = ref('-');
    const jsonMode = ref(true);
    const cmd = opCommand(op, out, err, ref(false), {
      json: jsonMode,
      inputJson,
      readStdin: () =>
        JSON.stringify({
          segments_json: JSON.stringify([{ id: 's1', source_start: 0, source_end: 5, role: 'presenter' }]),
          cues_json: JSON.stringify([{ start: 1, end: 2, text: 'hello' }]),
          format: 'vtt',
        }),
    });
    await cmd.execute([]);
    const stdinParsed = JSON.parse(out.text) as { ok: boolean; data: { formatted: string } };
    expect(stdinParsed.ok).toBe(true);
    expect(stdinParsed.data.formatted).toContain('WEBVTT');
  });

  it('supports @<filepath> on complex JSON/text params while keeping inline values working', async () => {
    const dir = tempDir();
    const segFile = path.join(dir, 'segments.json');
    const cueFile = path.join(dir, 'cues.json');
    fs.writeFileSync(segFile, JSON.stringify([{ id: 's1', source_start: 10, source_end: 15, role: 'presenter' }]));
    fs.writeFileSync(cueFile, JSON.stringify([{ start: 11, end: 13, text: '文件读取测试' }]));

    const res = await runSplit([
      'presenter',
      'remap',
      '--segments-json',
      `@${segFile}`,
      '--cues-json',
      `@${cueFile}`,
      '--format',
      'srt',
      '--json',
    ]);
    expect(res.code, res.stderr).toBe(0);
    const data = JSON.parse(res.stdout).data as { cues: { text: string }[]; formatted: string };
    expect(data.cues[0]?.text).toBe('文件读取测试');
    expect(data.formatted).toContain('文件读取测试');
  });
});

describe('P1-3 & P1-4: enum validation, flag suggestions, film-style --limit, SKILL.md', () => {
  it('validates enums with clear choices, lists stage IDs in prompt guide --help, and suggests mistyped flags', async () => {
    const badCfg = await runSplit(['config', 'get', 'FOO_BAR']);
    expect(badCfg.code).toBe(1);
    expect(badCfg.stderr).toContain('ORCHESTRATOR');
    expect(badCfg.stderr).toContain('RENDERER');

    const badKind = await runSplit(['series', 'sync', '--kind', 'bogus']);
    expect(badKind.code).toBe(1);
    expect(badKind.stderr).toContain('shared');
    expect(badKind.stderr).toContain('publish_template');

    const guideHelp = await runSplit(['prompt', 'guide', '--help']);
    expect(guideHelp.code).toBe(0);
    expect(guideHelp.stdout).toContain('render');
    expect(guideHelp.stdout).toContain('review');

    const typoFlag = await runSplit(['scene', 'run', 'scenes/scene-001', '--fres']);
    expect(typoFlag.code).toBe(1);
    expect(typoFlag.stderr).toContain('Did you mean --fresh');
  });

  it('supports film-style list --compact --limit --json and provides a concise SKILL.md', async () => {
    const compact = await runSplit(['film-style', 'list', '--compact', '--limit', '3', '--json']);
    expect(compact.code, compact.stderr).toBe(0);
    const rows = JSON.parse(compact.stdout) as { key: string; cn: string }[];
    expect(rows).toHaveLength(3);
    expect(rows[0].key).toContain('/');

    const skillPath = path.join(repoRoot, 'skills', 'onset-cli', 'SKILL.md');
    expect(fs.existsSync(skillPath)).toBe(true);
    const lines = fs.readFileSync(skillPath, 'utf8').split('\n').length;
    expect(lines).toBeLessThan(200);
  });
});

describe('P1-5: series lifecycle commands and init --series', () => {
  it('creates, lists, binds, unbinds series and initializes episodes with --series', async () => {
    const sRoot = tempDir();
    setenv(series.DirEnv, sRoot);

    const created = await runSplit([
      'series',
      'create',
      '硬核科普周刊',
      '--id',
      'tech-weekly',
      '--canvas',
      'vertical-9x16',
      '--json',
    ]);
    expect(created.code, created.stderr).toBe(0);
    expect(JSON.parse(created.stdout).data.series.id).toBe('tech-weekly');

    const listed = await runSplit(['series', 'list', '--json']);
    expect(listed.code, listed.stderr).toBe(0);
    expect(JSON.parse(listed.stdout).data.count).toBe(1);

    // init --series 继承默认画幅（无需再传 --canvas）
    const ep1 = path.join(tempDir(), 'ep01');
    const inited = await runSplit(['init', ep1, '--series', 'tech-weekly', '--skip-hyperframes', '--json']);
    expect(inited.code, inited.stderr).toBe(0);
    const initData = JSON.parse(inited.stdout).data;
    expect(initData.canvas).toBe('vertical-9x16');
    expect(initData.series.series_id).toBe('tech-weekly');
    expect(initData.series.episode).toBe(1);

    // 独立项目 bind / unbind
    const standalone = await initProject();
    const bound = await runSplit([
      'series',
      'bind',
      'tech-weekly',
      '--project-root',
      standalone,
      '--episode',
      '2',
      '--json',
    ]);
    expect(bound.code, bound.stderr).toBe(0);
    expect(JSON.parse(bound.stdout).data.binding.episode).toBe(2);

    const unbound = await runSplit(['series', 'unbind', '--project-root', standalone, '--json']);
    expect(unbound.code, unbound.stderr).toBe(0);
    expect(JSON.parse(unbound.stdout).data.unbound).toBe(true);
    expect(series.readBinding(standalone)).toBeNull();
  });
});

describe('P2-1/2/3: hyperframesVersion fix, ghost onset run cleanup, stderr hygiene, asset/assets help', () => {
  it('fixes hyperframes undefined version in both CLI help and MCP tool_help', async () => {
    const cliHelp = await runSplit(['help', 'hyperframes']);
    expect(cliHelp.code).toBe(0);
    expect(cliHelp.stdout).toContain(PinnedVersion);
    expect(cliHelp.stdout).not.toContain('undefined');
    expect(cliHelp.stdout).toContain('透传边界');

    const catalog = describeToolCatalog('renderer');
    const mcpHelp = searchTools(catalog, { tool: 'hyperframes' }, { legacyHelp: true });
    expect(mcpHelp.isError).toBe(false);
    expect(mcpHelp.text).toContain(PinnedVersion);
    expect(mcpHelp.text).not.toContain('undefined');
  });

  it('keeps init skip warning on stderr, distinguishes asset vs assets, and cleans ghost onset run', async () => {
    const target = path.join(tempDir(), 'clean-init');
    const res = await runSplit(['init', target, '--canvas', 'vertical-3x4', '--skip-hyperframes']);
    expect(res.code).toBe(0);
    expect(res.stdout).not.toContain('警告：已跳过 HyperFrames 技能安装');
    expect(res.stderr).toContain('警告：已跳过 HyperFrames 技能安装');

    const rootHelp = await runSplit(['--help']);
    expect(rootHelp.stdout).not.toContain('run / studio');
    const initHelp = await runSplit(['init', '--help']);
    expect(initHelp.stdout).not.toContain('onset run');

    const assetHelp = await runSplit(['asset', '--help']);
    const assetsHelp = await runSplit(['assets', '--help']);
    expect(assetHelp.stdout).toContain('assets');
    expect(assetsHelp.stdout).toContain('asset');
  });

  it('builds onset.cjs with real package version instead of dev', () => {
    const outDir = tempDir();
    const cliDir = path.join(repoRoot, 'packages', 'cli');
    const build = spawnSync(process.execPath, ['build.mjs', outDir], {
      cwd: cliDir,
      env: { ...process.env, ONSET_VERSION: '' },
      encoding: 'utf8',
    });
    expect(build.status, build.stderr).toBe(0);
    const ver = spawnSync(process.execPath, [path.join(outDir, 'onset.cjs'), '--version'], { encoding: 'utf8' });
    expect(ver.status, ver.stderr).toBe(0);
    expect(ver.stdout.trim()).toMatch(/^onset version \d+\.\d+\.\d+/);
    expect(ver.stdout).not.toContain('dev');
  });
});

describe('legacy --json compatibility check', () => {
  it('preserves native JSON output on legacy --json ops while supporting global --json', async () => {
    const root = await initProject();
    const out = new Buffer();
    expect(await run(['film-style', 'show', '--project-root', root, '--json'], out)).toBe(0);
    const parsed = JSON.parse(out.text) as { installed: boolean };
    expect(parsed.installed).toBe(false);
  });
});
