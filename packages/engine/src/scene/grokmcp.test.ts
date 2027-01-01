import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stageGrokMcp } from './run';
import { stageRendererWorkspace } from './run_recover';

describe('stageGrokMcp', () => {
  const server = {
    name: 'onset',
    command: '/bin/onset',
    args: ['studio', 'tools-mcp', '--profile', 'renderer'],
    env: { ONSET_X: '1' },
  };

  it('writes the renderer tools server and cleans up afterwards', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-grok-mcp-'));
    const file = path.join(dir, '.grok', 'config.toml');
    try {
      const done = stageGrokMcp(dir, server);
      const text = fs.readFileSync(file, 'utf8');
      expect(text).toContain('[mcp_servers.onset]');
      expect(text).toContain('"--profile"');
      expect(text).toContain('tool_timeout_sec = 720');
      expect(text).not.toContain('hyperframes');
      done();
      expect(fs.existsSync(file)).toBe(false);
      expect(fs.existsSync(path.join(dir, '.grok'))).toBe(false);
      fs.mkdirSync(path.join(dir, '.grok'), { recursive: true });
      fs.writeFileSync(file, text);
      stageGrokMcp(dir, server)();
      expect(fs.existsSync(file)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to overwrite a user config or a symlink', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-grok-mcp-'));
    try {
      fs.mkdirSync(path.join(dir, '.grok'), { recursive: true });
      const file = path.join(dir, '.grok', 'config.toml');
      fs.writeFileSync(file, '[mcp_servers.mine]\ncommand = "x"\n');
      expect(() => stageGrokMcp(dir, server)).toThrow('已有');
      expect(fs.readFileSync(file, 'utf8')).toContain('mine');
      fs.rmSync(file);
      fs.symlinkSync('/tmp', file);
      expect(() => stageGrokMcp(dir, server)).toThrow('符号链接');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function skillScene(): { root: string; scene: string; skill: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-grok-stage-'));
    const scene = path.join(root, 'scene');
    const skill = path.join(root, 'skills', 'hyperframes');
    fs.mkdirSync(scene, { recursive: true });
    fs.mkdirSync(skill, { recursive: true });
    fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: x\ndescription: x\n---\n');
    return { root, scene, skill };
  }

  it('rejects a .grok symlink before any skill link is written outside the scene', () => {
    const { root, scene, skill } = skillScene();
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(scene, '.grok'));
    try {
      expect(() => stageRendererWorkspace('grok', scene, { hyperframes: path.dirname(skill) }, skill, server)).toThrow(
        '符号链接',
      );
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('removes staged skill links when MCP staging fails', () => {
    const { root, scene, skill } = skillScene();
    const grokDir = path.join(scene, '.grok');
    fs.mkdirSync(grokDir);
    fs.writeFileSync(path.join(grokDir, 'config.toml'), '[mcp_servers.mine]\ncommand = "x"\n');
    try {
      expect(() => stageRendererWorkspace('grok', scene, { hyperframes: path.dirname(skill) }, skill, server)).toThrow(
        '已有',
      );
      expect(fs.existsSync(path.join(grokDir, 'skills', 'hyperframes'))).toBe(false);
      expect(fs.existsSync(path.join(grokDir, 'skills', '.onset-staged.json'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
