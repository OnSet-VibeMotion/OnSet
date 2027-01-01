import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { rendererInvocation } from '../tools';
import { rendererHome, rendererUnfiltered, SandboxExec, sandboxAvailable, sandboxed, sandboxProfile } from './sandbox';

/** 假的家目录：本项目、另一个项目、~/.ssh 与 onset 的凭据目录。 */
function home(): { home: string; project: string; scene: string; other: string } {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onset-sandbox-')));
  const project = path.join(h, 'work', 'film');
  const scene = path.join(project, 'scenes', 'scene-001');
  fs.mkdirSync(scene, { recursive: true });
  fs.mkdirSync(path.join(project, '.agents', 'skills', 'scene-kit'), { recursive: true });
  fs.writeFileSync(path.join(project, '.agents', 'skills', 'scene-kit', 'SKILL.md'), 'skill\n');
  fs.writeFileSync(path.join(project, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(project, '.env.local'), 'SECRET=2\n');
  const other = path.join(h, 'work', 'other');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'notes.md'), 'private\n');
  fs.mkdirSync(path.join(h, '.ssh'));
  fs.writeFileSync(path.join(h, '.ssh', 'id'), 'key\n');
  fs.mkdirSync(path.join(h, '.local', 'share', 'onset', 'agent'), { recursive: true });
  fs.writeFileSync(path.join(h, '.local', 'share', 'onset', 'agent', 'auth.json'), '{}\n');
  return { home: h, project, scene, other };
}

describe('renderer sandbox', () => {
  it.runIf(sandboxAvailable())(
    'isolates audition files from sibling works, original scenes and symlink escapes',
    () => {
      const h = home();
      const own = path.join(h.project, 'production/studio/auditions/a/A');
      const other = path.join(h.project, 'production/studio/auditions/a/B');
      fs.mkdirSync(own, { recursive: true });
      fs.mkdirSync(other, { recursive: true });
      fs.writeFileSync(path.join(other, 'index.html'), 'competitor');
      fs.writeFileSync(path.join(h.scene, 'index.html'), 'original');
      fs.writeFileSync(path.join(h.project, 'onset.conf'), 'RENDERER=claude');
      fs.symlinkSync(path.join(other, 'index.html'), path.join(own, 'escape.html'));
      const skills = path.join(h.project, '.agents/skills');
      const profile = sandboxProfile({
        sceneDir: own,
        projectRoot: h.project,
        env: { HOME: h.home, PATH: '/usr/bin:/bin' },
        toolStateDirs: [],
        readDirs: [],
        isolatedProject: { readDirs: [skills], readFiles: [path.join(h.project, 'onset.conf')] },
      });
      const sh = (script: string) =>
        spawnSync(SandboxExec, ['-p', profile, '/bin/sh', '-c', script], { cwd: own, encoding: 'utf8' }).status === 0;
      expect(sh('echo own > index.html && cat index.html')).toBe(true);
      expect(sh('cat ../B/index.html')).toBe(false);
      expect(sh('cat escape.html')).toBe(false);
      expect(sh(`cat "${h.scene}/index.html"`)).toBe(false);
      expect(sh(`cat "${skills}/scene-kit/SKILL.md"`)).toBe(true);
      expect(sh(`cat "${h.project}/onset.conf"`)).toBe(true);
      expect(sh('echo changed > ../B/index.html')).toBe(false);
    },
  );

  it('writes the boundary as directories', () => {
    const h = home();
    const profile = sandboxProfile({
      sceneDir: h.scene,
      projectRoot: h.project,
      env: { HOME: h.home, PATH: '/usr/bin' },
      toolStateDirs: [path.join(h.home, '.qoder-cn')],
      readDirs: [],
    });
    expect(profile).toContain('(deny file-write*)');
    expect(profile).toContain(`(subpath ${JSON.stringify(h.scene)})`);
    expect(profile).toContain(`(deny file-read-data (subpath ${JSON.stringify(h.home)}))`);
    // 凭据的收回写成 file-read-data：写成 file-read* 会被前面放开项目目录的 allow 压过（实测）。
    expect(profile).toMatch(/\(deny file-read-data file-write\*\n {2}\(regex #"\/\\\.env\$"\)/);
    expect(profile).toContain(`(subpath ${JSON.stringify(path.join(h.home, '.local', 'share', 'onset', 'agent'))})`);
  });

  // 用户级的技能与插件藏起来；家目录根上的状态文件（~/.claude.json 与它的临时文件）能写。
  it.runIf(sandboxAvailable())("hides user skills and allows the tool's own state files", () => {
    const h = home();
    fs.mkdirSync(path.join(h.home, '.claude', 'skills', 'mine'), { recursive: true });
    fs.writeFileSync(path.join(h.home, '.claude', 'skills', 'mine', 'SKILL.md'), 'x\n');
    fs.writeFileSync(path.join(h.home, '.claude.json'), '{}\n');
    const own = rendererHome('claude', h.home);
    const profile = sandboxProfile({
      sceneDir: h.scene,
      projectRoot: h.project,
      env: { HOME: h.home, PATH: '/usr/bin:/bin' },
      toolStateDirs: own.state,
      toolStateFiles: own.files,
      hiddenDirs: own.hidden,
      readDirs: [],
    });
    const sh = (script: string) =>
      spawnSync(SandboxExec, ['-p', profile, '/bin/sh', '-c', script], { cwd: h.scene, encoding: 'utf8' }).status === 0;
    expect(sh(`cat "${path.join(h.home, '.claude', 'skills', 'mine', 'SKILL.md')}"`)).toBe(false);
    expect(sh(`echo x > "${path.join(h.home, '.claude', 'state.txt')}"`)).toBe(true);
    expect(
      sh(`cat "${path.join(h.home, '.claude.json')}" && echo 1 > "${path.join(h.home, '.claude.json.tmp.1')}"`),
    ).toBe(true);
  });

  // agy 启动会话会原子写 ~/.gemini/config/projects/default-cli-project.json.*.tmp，同时必须继续藏住用户个人 MCP/hooks/技能。
  it.runIf(sandboxAvailable())(
    'allows agy config project writes while hiding user skills, mcp_config and hooks',
    () => {
      const h = home();
      fs.mkdirSync(path.join(h.home, '.gemini', 'antigravity-cli'), { recursive: true });
      fs.mkdirSync(path.join(h.home, '.gemini', 'config', 'projects'), { recursive: true });
      fs.mkdirSync(path.join(h.home, '.gemini', 'config', 'skills', 'mine'), { recursive: true });
      fs.writeFileSync(path.join(h.home, '.gemini', 'config', 'skills', 'mine', 'SKILL.md'), 'x\n');
      fs.writeFileSync(path.join(h.home, '.gemini', 'config', 'mcp_config.json'), '{"mcpServers":{}}\n');
      fs.writeFileSync(path.join(h.home, '.gemini', 'config', 'hooks.json'), '{}\n');
      const own = rendererHome('agy', h.home);
      const profile = sandboxProfile({
        sceneDir: h.scene,
        projectRoot: h.project,
        env: { HOME: h.home, PATH: '/usr/bin:/bin' },
        toolStateDirs: own.state,
        toolStateFiles: own.files,
        hiddenDirs: own.hidden,
        readDirs: [],
      });
      const sh = (script: string) =>
        spawnSync(SandboxExec, ['-p', profile, '/bin/sh', '-c', script], { cwd: h.scene, encoding: 'utf8' }).status ===
        0;
      expect(
        sh(`echo '{}' > "${path.join(h.home, '.gemini', 'config', 'projects', 'default-cli-project.json.tmp')}"`),
      ).toBe(true);
      expect(sh(`echo x > "${path.join(h.home, '.gemini', 'antigravity-cli', 'state.txt')}"`)).toBe(true);
      expect(sh(`cat "${path.join(h.home, '.gemini', 'config', 'mcp_config.json')}"`)).toBe(false);
      expect(sh(`cat "${path.join(h.home, '.gemini', 'config', 'hooks.json')}"`)).toBe(false);
      expect(sh(`cat "${path.join(h.home, '.gemini', 'config', 'skills', 'mine', 'SKILL.md')}"`)).toBe(false);
      expect(sh(`echo tampered > "${path.join(h.home, '.gemini', 'config', 'hooks.json')}"`)).toBe(false);
      expect(sh(`echo tampered > "${path.join(h.home, '.gemini', 'config', 'mcp_config.json')}"`)).toBe(false);
      expect(sh(`echo tampered > "${path.join(h.home, '.gemini', 'config', 'skills', 'mine', 'SKILL.md')}"`)).toBe(
        false,
      );
      expect(fs.readFileSync(path.join(h.home, '.gemini', 'config', 'hooks.json'), 'utf8')).toBe('{}\n');
      expect(fs.readFileSync(path.join(h.home, '.gemini', 'config', 'mcp_config.json'), 'utf8')).toBe(
        '{"mcpServers":{}}\n',
      );
    },
  );

  it('knows where each renderer keeps its state and skills', () => {
    for (const tool of ['claude', 'codex', 'codebuddy', 'opencode', 'qoder', 'qoder-intl', 'mcode', 'agy', 'grok']) {
      const own = rendererHome(tool, '/h');
      expect(own.state.length, tool).toBeGreaterThan(0);
      expect(own.hidden, tool).toContain(path.join('/h', '.agents', 'skills'));
    }
    expect(rendererHome('claude', '/h').files).toEqual([path.join('/h', '.claude.json')]);
    expect(rendererHome('grok', '/h').state).toEqual([path.join('/h', '.grok')]);
    expect(rendererHome('grok', '/h').hidden).toEqual(
      expect.arrayContaining([path.join('/h', '.grok', 'skills'), path.join('/h', '.grok', 'config.toml')]),
    );
    const custom = rendererHome('grok', '/h', { GROK_HOME: '/data/grok' });
    expect(custom.state).toEqual(['/data/grok']);
    expect(custom.hidden).toEqual(
      expect.arrayContaining(['/data/grok/skills', '/data/grok/config.toml', path.join('/h', '.agents', 'skills')]),
    );
    const profile = sandboxProfile({
      sceneDir: '/s',
      projectRoot: '/p',
      env: { HOME: '/h', GROK_HOME: '/h/grok-state' },
      toolStateDirs: custom.state,
      hiddenDirs: rendererHome('grok', '/h', { GROK_HOME: '/h/grok-state' }).hidden,
      readDirs: [],
    });
    expect(profile).toContain('/h/grok-state');
    expect(profile).toContain('config.toml');
  });

  it('only exists on macOS', () => {
    expect(sandboxAvailable('linux')).toBe(false);
    expect(sandboxAvailable('win32')).toBe(false);
  });

  // Windows 没有系统沙箱，用户定的是全放开：渲染器不按命令白名单拦。其余没有沙箱的平台照旧拦。
  it('renderers filter commands only where there is no sandbox and it is not Windows', () => {
    expect(rendererUnfiltered(true, 'darwin')).toBe(true);
    expect(rendererUnfiltered(false, 'win32')).toBe(true);
    expect(rendererUnfiltered(false, 'darwin')).toBe(false);
    expect(rendererUnfiltered(false, 'linux')).toBe(false);
  });

  // 沙箱管住了目录，渲染器里不再按命令白名单拦（拦了也没人能批准）。
  it('a sandboxed qoder renderer does not filter commands itself', () => {
    const argv = rendererInvocation('qoder', 'prompt', false, {
      commands: ['ls'],
      readDirs: ['/p/.agents/skills'],
      osSandbox: true,
      unfiltered: true,
    });
    expect(argv).toContain('--dangerously-skip-permissions');
    expect(argv).not.toContain('accept_edits');
    expect(argv[argv.indexOf('--setting-sources') + 1]).toBe('project,local');
    expect(sandboxed(['/bin/qoderclicn', '-p', 'x'], '(version 1)')).toEqual([
      SandboxExec,
      '-p',
      '(version 1)',
      '/bin/qoderclicn',
      '-p',
      'x',
    ]);
  });

  // 真跑一遍 sandbox-exec（只在 macOS 上）：镜头目录能写，.env、别的项目、~/.ssh、凭据目录读不到，技能能读不能改。
  it.runIf(sandboxAvailable())('really confines a process to its directories', () => {
    const h = home();
    const profile = sandboxProfile({
      sceneDir: h.scene,
      projectRoot: h.project,
      env: { HOME: h.home, PATH: '/usr/bin:/bin' },
      toolStateDirs: [],
      readDirs: [],
    });
    const sh = (script: string) =>
      spawnSync(SandboxExec, ['-p', profile, '/bin/sh', '-c', script], { cwd: h.scene, encoding: 'utf8' }).status === 0;
    expect(sh('echo 1 > made.txt')).toBe(true);
    expect(sh('cd .. && ls')).toBe(true);
    expect(sh('cat ../../.agents/skills/scene-kit/SKILL.md')).toBe(true);
    expect(sh('cat ../../.env')).toBe(false);
    expect(sh('cat ../../.env.local')).toBe(false);
    expect(sh(`cat "${path.join(h.other, 'notes.md')}"`)).toBe(false);
    expect(sh(`ls "${path.join(h.home, '.ssh')}"`)).toBe(false);
    expect(sh(`cat "${path.join(h.home, '.local', 'share', 'onset', 'agent', 'auth.json')}"`)).toBe(false);
    // 改技能、写项目根要放在真实家目录里才查得了：这里的假家目录在临时目录下，而临时目录本身可写。
    // .env 不论在哪都由最后一条规则收回，照样写不了。
    expect(sh('echo x >> ../../.env')).toBe(false);
    expect(fs.readFileSync(path.join(h.project, '.env'), 'utf8')).toBe('SECRET=1\n');
  });
});
