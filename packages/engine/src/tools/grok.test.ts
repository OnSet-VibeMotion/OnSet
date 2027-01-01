import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { childEnvironment, newConfig } from '../config';
import { MissingToolError } from '../envutil';
import {
  grokAcpArgv,
  grokAuthenticated,
  grokHeadlessArgv,
  grokMcpToml,
  isOursGrokMcp,
  parseGrokModels,
  recommendedGrokModels,
  resolveAgentCommand,
  resolveGrokBinary,
} from './grok';
import { detectModel } from './model';
import { interactiveInvocation, orchestratorInvocation, rendererInvocation } from './tools';
import { windowsPromptInput } from './windows';

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'onset-grok-'));
}

function writeExe(file: string, body = '#!/bin/sh\n'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode: 0o755 });
}

describe('grok binary and auth', () => {
  it('prefers PATH, then ~/.grok/bin, and never reads a real auth file', () => {
    const home = tempHome();
    try {
      writeExe(path.join(home, '.grok', 'bin', 'grok'));
      const bin = path.join(home, 'bin');
      writeExe(path.join(bin, 'grok'), '#!/bin/sh\n# path\n');
      expect(resolveGrokBinary(bin, { HOME: home })).toBe(path.join(bin, 'grok'));
      expect(resolveGrokBinary('', { HOME: home })).toBe(path.join(home, '.grok', 'bin', 'grok'));
      expect(resolveAgentCommand('grok', '', { GROK_HOME: path.join(home, '.grok') })).toBe(
        path.join(home, '.grok', 'bin', 'grok'),
      );
      writeExe(path.join(home, 'win', 'bin', 'grok.exe'), '');
      expect(resolveGrokBinary('', { GROK_HOME: path.join(home, 'win') }, 'win32')).toBe(
        path.join(home, 'win', 'bin', 'grok.exe'),
      );
      expect(() => resolveGrokBinary('', { HOME: path.join(home, 'empty') })).toThrow(MissingToolError);
      expect(() => resolveAgentCommand('claude', bin, { HOME: home })).toThrow(MissingToolError);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('treats XAI_API_KEY or a credential-shaped auth.json as signed in without echoing it', () => {
    const home = tempHome();
    const env = { HOME: home };
    const file = path.join(home, '.grok', 'auth.json');
    const secret = 'should-not-appear-in-assertions';
    try {
      const boom = () => {
        throw new Error('should not read');
      };
      expect(grokAuthenticated({ XAI_API_KEY: `  ${secret}  ` }, { readFile: boom })).toBe(true);
      expect(grokAuthenticated({ XAI_API_KEY: '   ', HOME: home })).toBe(false);
      expect(grokAuthenticated(env)).toBe(false);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '{}');
      expect(grokAuthenticated(env)).toBe(false);
      fs.writeFileSync(file, JSON.stringify({ session: { access: secret } }));
      expect(grokAuthenticated(env)).toBe(true);
      expect(grokAuthenticated(env, { readFile: () => 'not-json' })).toBe(false);
      expect(grokAuthenticated(env, { readFile: () => JSON.stringify([secret]) })).toBe(false);
      expect(grokAuthenticated(env, { readFile: () => JSON.stringify({ n: 1 }) })).toBe(false);
      expect(grokAuthenticated(env, { readFile: () => JSON.stringify({ note: 'ok' }) })).toBe(true);
      expect(
        grokAuthenticated(env, {
          lstat: () => ({ isFile: () => true, isSymbolicLink: () => true, size: 40 }) as fs.Stats,
        }),
      ).toBe(false);
      expect(
        grokAuthenticated(env, {
          lstat: () => ({ isFile: () => true, isSymbolicLink: () => false, size: 2_000_000 }) as fs.Stats,
          readFile: boom,
        }),
      ).toBe(false);
      const link = path.join(home, '.grok', 'link.json');
      fs.writeFileSync(file, JSON.stringify({ token: secret }));
      fs.symlinkSync(file, link);
      expect(grokAuthenticated(env, { lstat: (target) => fs.lstatSync(target === file ? link : target) })).toBe(false);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps GROK_HOME and drops XAI_API_KEY in safe child env', () => {
    const cfg = newConfig({ orchestrator: 'grok', renderer: 'grok', ttsProvider: 'minimax' });
    const env = childEnvironment(cfg, { PATH: '/bin', GROK_HOME: '/data/grok', XAI_API_KEY: 'secret' }, false);
    expect(env.GROK_HOME).toBe('/data/grok');
    expect('XAI_API_KEY' in env).toBe(false);
  });
});

describe('grok argv and mcp', () => {
  const session = '11111111-1111-4111-8111-111111111111';

  it('builds headless, ACP, and renderer commands from the verified flags', () => {
    expect(
      grokHeadlessArgv({
        modelArgs: ['--model', 'grok-4.7', '--reasoning-effort', 'high'],
        prompt: 'hello',
        workdir: '/w',
        commands: ['ls'],
        mcp: true,
        sessionID: session,
      }),
    ).toEqual([
      'grok',
      '--cwd',
      '/w',
      '--trust',
      '-p',
      'hello',
      '--model',
      'grok-4.7',
      '--reasoning-effort',
      'high',
      '--permission-mode',
      'acceptEdits',
      '--allow',
      'Bash(ls*)',
      '--allow',
      'MCPTool(onset__*)',
      '--session-id',
      session,
      '--output-format',
      'streaming-messages-json',
    ]);
    const unsafe = orchestratorInvocation('grok', {
      workdir: '/w',
      prompt: 'go',
      unsafe: true,
      sessionID: session,
      resume: true,
      model: 'grok-4.5',
    }).argv;
    expect(unsafe).toContain('--always-approve');
    expect(unsafe).toContain('--resume');
    expect(unsafe).not.toContain('--session-id');
    expect(unsafe[unsafe.indexOf('-p') + 1]).toBe('go');
    expect(() => grokHeadlessArgv({ modelArgs: [], prompt: 'p', sessionID: 'not-a-uuid', resume: true })).toThrow(
      'UUID',
    );
    expect(grokHeadlessArgv({ modelArgs: [], prompt: 'p', sessionID: 'not-a-uuid' })).not.toContain('--session-id');
    expect(
      interactiveInvocation('grok', { unsafe: true, model: 'grok-4.7', options: { effort: 'low' } })!.argv,
    ).toEqual(grokAcpArgv({ unsafe: true, model: 'grok-4.7', effort: 'low' }));
    expect(interactiveInvocation('grok', {})!.argv).toEqual([
      'grok',
      '--trust',
      '--permission-mode',
      'default',
      'agent',
      'stdio',
    ]);
    const renderer = rendererInvocation(
      'grok',
      'scene',
      false,
      {
        commands: ['ls'],
        toolsServer: { name: 'onset', command: 'onset', args: ['studio', 'tools-mcp', '--profile', 'renderer'] },
      },
      'grok-4.6',
    );
    expect(renderer).toEqual(
      expect.arrayContaining([
        '--trust',
        '-p',
        'scene',
        '--model',
        'grok-4.6',
        '--allow',
        'MCPTool(onset__*)',
        '--output-format',
        'streaming-messages-json',
      ]),
    );
    expect(renderer).not.toContain('--cwd');
    const open = rendererInvocation('grok', 'scene', false, { unfiltered: true });
    expect(open).toContain('--always-approve');
    expect(open).not.toContain('--permission-mode');
    const win = windowsPromptInput('grok', ['grok', '--trust', '-p', 'x'.repeat(30000)], 'x'.repeat(30000), 'win32');
    expect(win.argv).not.toContain('x'.repeat(30000));
    expect(win.stdin).toBe('x'.repeat(30000));
    expect(detectModel('grok', JSON.stringify({ type: 'system', subtype: 'init', model: 'grok-4.7' }))).toBe(
      'grok-4.7',
    );
  });

  it('writes only the given tools-mcp server into toml', () => {
    const server = {
      name: 'onset',
      command: '/bin/onset',
      args: ['studio', 'tools-mcp', '--profile', 'renderer'],
      env: { ONSET_X: '1' },
    };
    const toml = grokMcpToml(server);
    expect(toml).toContain('# onset-tools-mcp');
    expect(toml).toContain('[mcp_servers.onset]');
    expect(toml).toContain('"/bin/onset"');
    expect(toml).toContain('"--profile"');
    expect(toml).toContain('"renderer"');
    expect(toml).toContain('tool_timeout_sec = 720');
    expect(toml).toContain('ONSET_X = "1"');
    expect(toml).not.toContain('hyperframes');
    expect(isOursGrokMcp(toml, 'onset')).toBe(true);
    expect(isOursGrokMcp(toml + '\n[mcp_servers.other]\n', 'onset')).toBe(false);
    expect(isOursGrokMcp('command = "onset"\n', 'onset')).toBe(false);
    const waited = grokMcpToml({ ...server, env: { ONSET_TOOLS_MAX_WAIT: '100' } });
    expect(waited).toContain('tool_timeout_sec = 220');
    expect(grokMcpToml({ ...server, args: ['studio', 'tools-mcp', '--profile', 'orchestrator'], env: {} })).toContain(
      'tool_timeout_sec = 600',
    );
  });

  it('parses grok models text and falls back to the four recommended ids', () => {
    const parsed = parseGrokModels(
      'You are logged in with grok.com. Default model: grok-4.7.\n* grok-4.7 (default)\n- grok-4.7-build-fast\n- grok-4.6\n- grok-4.5\n',
    );
    expect(parsed.map((model) => model.id)).toEqual(['grok-4.7', 'grok-4.7-build-fast', 'grok-4.6', 'grok-4.5']);
    expect(parsed[0]).toMatchObject({ isDefault: true });
    expect(parseGrokModels('').map((model) => model.id)).toEqual(recommendedGrokModels().map((model) => model.id));
    expect(parseGrokModels('not a list')).toEqual(recommendedGrokModels());
  });
});
