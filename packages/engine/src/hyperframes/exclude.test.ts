import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { envMap } from '../envutil';
import {
  cachedTree,
  copySkills,
  ExcludedUpstreamSkills,
  install,
  PinnedSkillsCommit,
  PinnedSkillsCount,
  PinnedVersion,
  prepareSkills,
  readManifest,
  SkillsSubdir,
} from './index';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'onset-hf-exclude-'));
}

let hasGit = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  hasGit = false;
}

function writeSkill(root: string, name: string): void {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `# ${name}\n`, { mode: 0o644 });
}

function fixtureRepo(tag: string, topSkills: string[], agentSkills: string[]): { url: string; commit: string } {
  const repo = tempDir();
  const run = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: repo,
      env: {
        ...envMap(),
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  run('init', '-q', '-b', 'main');
  for (const name of topSkills) writeSkill(path.join(repo, 'skills'), name);
  for (const name of agentSkills) writeSkill(path.join(repo, '.agents', 'skills'), name);
  run('add', '-A');
  run('commit', '-qm', 'fixture');
  run('tag', tag);
  return { url: 'file://' + repo, commit: run('rev-parse', 'HEAD') };
}

describe('upstream skill exclusion (style-sampling)', () => {
  it('pins HyperFrames 0.10.46 metadata and excludes style-sampling by default', () => {
    expect(PinnedVersion).toBe('0.10.46');
    expect(PinnedSkillsCommit).toBe('3eaf9df9fe76660a16ca1715b683817d8ee8c83e');
    expect(PinnedSkillsCount).toBe(15);
    expect(ExcludedUpstreamSkills.has('style-sampling')).toBe(true);
  });

  it('copySkills excludes specified skills and removes stale copies from project', () => {
    const source = tempDir();
    const dest = tempDir();
    writeSkill(source, 'hyperframes');
    writeSkill(source, 'style-sampling');
    // 模拟旧项目里残留过 style-sampling 目录，重新安装时必须清理掉。
    writeSkill(dest, 'style-sampling');

    const result = copySkills([source], dest, undefined, undefined, ExcludedUpstreamSkills);
    expect(result.installed).toEqual(['hyperframes']);
    expect(result.excluded).toEqual(['style-sampling']);
    expect(fs.existsSync(path.join(dest, 'hyperframes', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'style-sampling'))).toBe(false);
  });

  it.skipIf(!hasGit)(
    'install verifies full upstream skill count while keeping style-sampling out of project and manifest',
    async () => {
      const { url, commit } = fixtureRepo(
        'v0.10.46',
        ['hyperframes', 'hyperframes-cli', 'style-sampling'],
        ['seam-craft'],
      );
      const cache = tempDir();
      const project = tempDir();
      const env = { PATH: process.env.PATH ?? '' };

      await prepareSkills({
        version: '0.10.46',
        repoURL: url,
        expectCommit: commit,
        expectSkills: 4,
        env,
        cacheDir: cache,
      });
      expect(cachedTree(cache, commit, 4)).not.toBe('');

      const result = await install({
        projectDir: project,
        version: '0.10.46',
        repoURL: url,
        expectCommit: commit,
        expectSkills: 4,
        env,
        cacheDir: cache,
        cacheOnly: true,
      });
      expect(result.installed).toEqual(['hyperframes', 'hyperframes-cli', 'seam-craft']);
      expect(result.excluded).toEqual(['style-sampling']);
      expect(fs.existsSync(path.join(project, SkillsSubdir, 'style-sampling'))).toBe(false);
      expect(fs.existsSync(path.join(project, SkillsSubdir, 'hyperframes', 'SKILL.md'))).toBe(true);
      const manifest = readManifest(project);
      expect(Object.keys(manifest.skills).sort()).toEqual(['hyperframes', 'hyperframes-cli', 'seam-craft']);
      expect(manifest.skills['style-sampling']).toBeUndefined();
    },
  );
});
