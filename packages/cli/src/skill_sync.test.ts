import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { SkillSyncMarkerFile, syncOnsetSkill } from './skill_sync';
import { Buffer, tempDir } from './testutil';
import { describeTools } from './toolsmcp';

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

function makeFakeSkillSource(dir: string, content = '# onset-cli v1\n'): string {
  const skillDir = path.join(dir, 'skills', 'onset-cli');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), content, 'utf8');
  return skillDir;
}

describe('cross-agent onset-cli skill sync', () => {
  it('syncs via symlink only to existing agent homes, detects drift, and protects unmanaged/unrelated skills', () => {
    const root = tempDir();
    const home = path.join(root, 'home');
    const srcV1 = makeFakeSkillSource(path.join(root, 'v1'), '# onset-cli v1\n');
    const srcV2 = makeFakeSkillSource(path.join(root, 'v2'), '# onset-cli v2\n');

    // Only .codex and .claude exist; .gemini and .agents do not exist and must NOT be created.
    fs.mkdirSync(path.join(home, '.codex', 'skills', 'unrelated-skill'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex', 'skills', 'unrelated-skill', 'SKILL.md'), '# keep me\n', 'utf8');
    fs.mkdirSync(path.join(home, '.claude', 'skills', 'onset-cli'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'skills', 'onset-cli', 'SKILL.md'), '# custom local\n', 'utf8');

    // 1. Check reports missing for .codex and unmanaged for .claude
    const check1 = syncOnsetSkill({ sourceDir: srcV1, homeDir: home, checkOnly: true, cliVersion: '2.19.2' });
    expect(check1.summary).toMatchObject({ total: 2, missing: 1, unmanaged: 1, updated: 0, in_sync: 0 });
    expect(fs.existsSync(path.join(home, '.gemini'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.grok'))).toBe(false);

    // 2. Sync installs symlink for .codex, leaves unmanaged .claude untouched, preserves unrelated skill
    const synced1 = syncOnsetSkill({ sourceDir: srcV1, homeDir: home, cliVersion: '2.19.2' });
    expect(synced1.summary).toMatchObject({ total: 2, updated: 1, unmanaged: 1 });
    const codexTarget = path.join(home, '.codex', 'skills', 'onset-cli');
    expect(fs.lstatSync(codexTarget).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(codexTarget)).toBe(fs.realpathSync(srcV1));
    expect(fs.readFileSync(path.join(home, '.codex', 'skills', 'unrelated-skill', 'SKILL.md'), 'utf8')).toBe(
      '# keep me\n',
    );
    expect(fs.readFileSync(path.join(home, '.claude', 'skills', 'onset-cli', 'SKILL.md'), 'utf8')).toBe(
      '# custom local\n',
    );

    // 3. Re-running check reports in_sync for .codex
    const check2 = syncOnsetSkill({ sourceDir: srcV1, homeDir: home, checkOnly: true, cliVersion: '2.19.2' });
    expect(check2.targets.find((t) => t.agent === '.codex')?.status).toBe('in_sync');

    // 4. Upgrading CLI source reports drifted, then re-sync updates symlink target
    const checkDrift = syncOnsetSkill({ sourceDir: srcV2, homeDir: home, checkOnly: true, cliVersion: '2.20.0' });
    expect(checkDrift.targets.find((t) => t.agent === '.codex')).toMatchObject({
      status: 'drifted',
      reason: 'symlink_target_changed',
    });

    const synced2 = syncOnsetSkill({ sourceDir: srcV2, homeDir: home, cliVersion: '2.20.0' });
    expect(synced2.targets.find((t) => t.agent === '.codex')?.status).toBe('updated');
    expect(fs.realpathSync(codexTarget)).toBe(fs.realpathSync(srcV2));

    // 5. Broken symlink is detected as drifted and repaired
    fs.rmSync(srcV2, { recursive: true, force: true });
    const checkBroken = syncOnsetSkill({ sourceDir: srcV1, homeDir: home, checkOnly: true });
    expect(checkBroken.targets.find((t) => t.agent === '.codex')).toMatchObject({
      status: 'drifted',
      reason: 'broken_symlink',
    });
    const repaired = syncOnsetSkill({ sourceDir: srcV1, homeDir: home, force: true });
    expect(repaired.targets.find((t) => t.agent === '.codex')?.status).toBe('updated');
    expect(repaired.targets.find((t) => t.agent === '.claude')?.status).toBe('updated');
    expect(fs.realpathSync(path.join(home, '.claude', 'skills', 'onset-cli'))).toBe(fs.realpathSync(srcV1));
  });

  it('supports managed copy fallback with marker file and content drift detection', () => {
    const root = tempDir();
    const home = path.join(root, 'home');
    const src = makeFakeSkillSource(path.join(root, 'pkg'), '# onset-cli copy v1\n');
    fs.mkdirSync(path.join(home, '.agents'), { recursive: true });

    const synced = syncOnsetSkill({
      sourceDir: src,
      homeDir: home,
      mode: 'auto',
      allowSymlink: false,
      cliVersion: '2.19.2',
    });
    expect(synced.summary).toMatchObject({ total: 1, updated: 1 });
    const target = path.join(home, '.agents', 'skills', 'onset-cli');
    expect(fs.lstatSync(target).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(target, SkillSyncMarkerFile))).toBe(true);

    // Same content -> in_sync
    expect(syncOnsetSkill({ sourceDir: src, homeDir: home, checkOnly: true }).summary.in_sync).toBe(1);

    // Mutate source SKILL.md -> drifted -> updated
    fs.writeFileSync(path.join(src, 'SKILL.md'), '# onset-cli copy v2\n', 'utf8');
    expect(syncOnsetSkill({ sourceDir: src, homeDir: home, checkOnly: true }).targets[0]).toMatchObject({
      status: 'drifted',
      reason: 'content_changed',
    });
    syncOnsetSkill({ sourceDir: src, homeDir: home, mode: 'copy' });
    expect(fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8')).toBe('# onset-cli copy v2\n');
  });

  it('wires CLI `onset skill sync`, `install-cli --no-skill-sync`, and keeps MCP schema +0 B', async () => {
    const root = tempDir();
    const home = path.join(root, 'home');
    const src = makeFakeSkillSource(path.join(root, 'pkg'), '# onset-cli cli test\n');
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });

    const previousHome = process.env.GROK_HOME;
    process.env.GROK_HOME = path.join(root, 'missing-grok-home');
    let checkRes: { code: number; stdout: string; stderr: string };
    try {
      checkRes = await runCli(['skill', 'sync', '--check', '--source', src, '--home', home, '--json']);
      expect(checkRes.code, checkRes.stderr).toBe(0);
      const checkJson = JSON.parse(checkRes.stdout);
      expect(checkJson.ok).toBe(true);
      expect(checkJson.data.summary.missing).toBe(1);

      const syncRes = await runCli(['skill', 'sync', '--source', src, '--home', home, '--json']);
      expect(syncRes.code, syncRes.stderr).toBe(0);
      expect(JSON.parse(syncRes.stdout).data.summary.updated).toBe(1);

      const binDir = path.join(root, 'bin');
      const fakeBundle = path.join(root, 'pkg', 'dist', 'onset.cjs');
      fs.mkdirSync(path.dirname(fakeBundle), { recursive: true });
      fs.writeFileSync(fakeBundle, '// fake\n');
      const noSync = await runCli([
        'install-cli',
        '--dir',
        binDir,
        '--target',
        fakeBundle,
        '--dry-run',
        '--no-skill-sync',
        '--json',
      ]);
      expect(noSync.code, noSync.stderr).toBe(0);
      expect(JSON.parse(noSync.stdout).data.skill_sync).toBeUndefined();
    } finally {
      if (previousHome === undefined) delete process.env.GROK_HOME;
      else process.env.GROK_HOME = previousHome;
    }

    // Exact +0 B MCP Core delta guard
    const tools = describeTools('orchestrator');
    expect(tools.map((t) => t.name)).not.toContain('skill_sync');
  });

  it('syncs onset-cli into an existing ~/.grok and does not create the directory', () => {
    const root = tempDir();
    const home = path.join(root, 'home');
    const src = makeFakeSkillSource(path.join(root, 'pkg'), '# onset-cli grok\n');
    fs.mkdirSync(path.join(home, '.grok'), { recursive: true });
    const synced = syncOnsetSkill({ sourceDir: src, homeDir: home, cliVersion: '2.19.4' });
    expect(synced.summary).toMatchObject({ total: 1, updated: 1 });
    const target = path.join(home, '.grok', 'skills', 'onset-cli');
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(target)).toBe(fs.realpathSync(src));
    expect(fs.existsSync(path.join(home, '.codex'))).toBe(false);
  });

  it('follows GROK_HOME when it exists and does not create a missing one', () => {
    const root = tempDir();
    const home = path.join(root, 'home');
    const grokHome = path.join(root, 'grok-home');
    const missing = path.join(root, 'missing-grok');
    const src = makeFakeSkillSource(path.join(root, 'pkg'), '# onset-cli grok home\n');
    fs.mkdirSync(path.join(home, '.grok'), { recursive: true });
    fs.mkdirSync(grokHome, { recursive: true });

    const skipped = syncOnsetSkill({
      sourceDir: src,
      homeDir: home,
      env: { GROK_HOME: missing },
      agents: ['.grok'],
    });
    expect(skipped.summary.total).toBe(0);
    expect(fs.existsSync(missing)).toBe(false);
    expect(fs.existsSync(path.join(home, '.grok', 'skills', 'onset-cli'))).toBe(false);

    const synced = syncOnsetSkill({
      sourceDir: src,
      homeDir: home,
      env: { GROK_HOME: grokHome },
      agents: ['.grok'],
      cliVersion: '2.19.4',
    });
    expect(synced.summary).toMatchObject({ total: 1, updated: 1 });
    const target = path.join(grokHome, 'skills', 'onset-cli');
    expect(synced.targets[0]?.target_path).toBe(target);
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true);
    expect(fs.realpathSync(target)).toBe(fs.realpathSync(src));
    expect(fs.existsSync(path.join(home, '.grok', 'skills', 'onset-cli'))).toBe(false);
  });
});
