import fs from 'node:fs';
import path from 'node:path';
import { SettingsFileEnv } from '@onset/engine/config';
import { describe, expect, it } from 'vitest';
import { allOps, opScopes } from './ops/op';
import { Buffer, hasFfmpeg, makeSceneDir, run, tempDir } from './testutil';
import { describeTools } from './toolsmcp';

describe('brand bumper CLI & MCP integration', () => {
  it('exposes optional brand_intro/brand_outro on concat MCP schema without adding eager top-level tools', () => {
    const tools = describeTools('orchestrator');
    const names = tools.map((t) => t.name);
    expect(names).not.toContain('brand_bumper_apply');
    const concatTool = tools.find((t) => t.name === 'concat')!;
    expect(concatTool.inputSchema.properties).toHaveProperty('brand_intro', { type: 'boolean' });
    expect(concatTool.inputSchema.properties).toHaveProperty('brand_outro', { type: 'boolean' });
    const applyOp = allOps().find((o) => o.name === 'brand_bumper_apply')!;
    expect(opScopes(applyOp)).toEqual(['cli']);
  });

  it('supports config set/get for BRAND_INTRO and BRAND_OUTRO independently', async () => {
    const root = tempDir();
    const settingsFile = path.join(tempDir(), 'settings.conf');
    const prevSettings = process.env[SettingsFileEnv];
    const prevCwd = process.cwd();
    process.env[SettingsFileEnv] = settingsFile;
    fs.writeFileSync(path.join(root, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=claude\n');
    try {
      process.chdir(root);
      let out = new Buffer();
      expect(await run(['config', 'get', 'BRAND_INTRO'], out)).toBe(0);
      expect(out.text.trim()).toBe('off');

      out = new Buffer();
      expect(await run(['config', 'set', 'BRAND_INTRO', 'on', '--project-root', root], out)).toBe(0);
      out = new Buffer();
      expect(await run(['config', 'get', 'BRAND_INTRO'], out)).toBe(0);
      expect(out.text.trim()).toBe('on');
      out = new Buffer();
      expect(await run(['config', 'get', 'BRAND_OUTRO'], out)).toBe(0);
      expect(out.text.trim()).toBe('off');
    } finally {
      process.chdir(prevCwd);
      if (prevSettings === undefined) delete process.env[SettingsFileEnv];
      else process.env[SettingsFileEnv] = prevSettings;
    }
  });

  it.skipIf(!hasFfmpeg)(
    'supports --brand-intro / --no-brand-intro / --brand-outro / --no-brand-outro precedence in concat dry-run',
    async () => {
      const root = tempDir();
      const settingsFile = path.join(tempDir(), 'settings.conf');
      fs.writeFileSync(settingsFile, 'BRAND_INTRO=on\nBRAND_OUTRO=off\n');
      fs.writeFileSync(path.join(root, 'onset.conf'), 'BRAND_OUTRO=on\n');
      const scenes = path.join(root, 'scenes');
      makeSceneDir(scenes, 'scene-001', 1, 'testsrc2=size=320x180:rate=24:duration=1');

      const prevSettings = process.env[SettingsFileEnv];
      process.env[SettingsFileEnv] = settingsFile;
      try {
        // 1. Inherited from project (outro=on) + global (intro=on)
        let out = new Buffer();
        let err = new Buffer();
        const code1 = await run(
          [
            '--json',
            'concat',
            scenes,
            '--out',
            path.join(root, 'out.mp4'),
            '--project-root',
            root,
            '--canvas',
            '320x180',
            '--fps',
            '24',
            '--dry-run',
          ],
          out,
          err,
        );
        expect(code1, err.text).toBe(0);
        const parsed1 = JSON.parse(out.text) as { data: { brand_intro: boolean; brand_outro: boolean } };
        expect(parsed1.data.brand_intro).toBe(true);
        expect(parsed1.data.brand_outro).toBe(true);

        // 2. Explicit CLI negation --no-brand-intro --no-brand-outro overrides global & project
        out = new Buffer();
        err = new Buffer();
        const code2 = await run(
          [
            '--json',
            'concat',
            scenes,
            '--out',
            path.join(root, 'out.mp4'),
            '--project-root',
            root,
            '--canvas',
            '320x180',
            '--fps',
            '24',
            '--dry-run',
            '--no-brand-intro',
            '--no-brand-outro',
          ],
          out,
          err,
        );
        expect(code2, err.text).toBe(0);
        const parsed2 = JSON.parse(out.text) as { data: { brand_intro: boolean; brand_outro: boolean } };
        expect(parsed2.data.brand_intro).toBe(false);
        expect(parsed2.data.brand_outro).toBe(false);

        // 3. Explicit single switch --brand-intro --no-brand-outro
        out = new Buffer();
        err = new Buffer();
        const code3 = await run(
          [
            '--json',
            'concat',
            scenes,
            '--out',
            path.join(root, 'out.mp4'),
            '--project-root',
            root,
            '--canvas',
            '320x180',
            '--fps',
            '24',
            '--dry-run',
            '--brand-intro',
            '--no-brand-outro',
          ],
          out,
          err,
        );
        expect(code3, err.text).toBe(0);
        const parsed3 = JSON.parse(out.text) as { data: { brand_intro: boolean; brand_outro: boolean } };
        expect(parsed3.data.brand_intro).toBe(true);
        expect(parsed3.data.brand_outro).toBe(false);
      } finally {
        if (prevSettings === undefined) delete process.env[SettingsFileEnv];
        else process.env[SettingsFileEnv] = prevSettings;
      }
    },
  );
});
