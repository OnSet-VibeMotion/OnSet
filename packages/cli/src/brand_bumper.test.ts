import fs from 'node:fs';
import path from 'node:path';
import * as brandbumper from '@onset/engine/brandbumper';
import { SettingsFileEnv } from '@onset/engine/config';
import { lockFile } from '@onset/engine/hyperframes';
import { describe, expect, it, vi } from 'vitest';
import { publishAudioMixOutputs } from './audio_mix_publish';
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

  it('serializes publishAudioMixOutputs with the project brand lock and rolls back candidate + receipt on commit failure', async () => {
    const root = tempDir();
    const audio = path.join(root, 'production', 'audio');
    const work = path.join(audio, '.mix-work01');
    fs.mkdirSync(work, { recursive: true });
    const outputNames = ['music.wav', 'sfx.wav', 'premaster.wav', 'candidate.mp4', 'machine-qc.json'] as const;
    const writeWorkFiles = (tag: string) => {
      fs.mkdirSync(work, { recursive: true });
      for (const name of outputNames) fs.writeFileSync(path.join(work, name), `${name}-${tag}`);
      const cleanCopy = path.join(work, 'candidate.clean.mp4');
      fs.writeFileSync(cleanCopy, `clean-${tag}`);
      return cleanCopy;
    };

    const stitched: brandbumper.StitchBumpersResult = {
      dest: path.join(work, 'candidate.mp4'),
      brandIntro: true,
      brandOutro: false,
      introFrames: 40,
      outroFrames: 0,
      mainFrames: 48,
      totalFrames: 88,
      introDurationSeconds: 40 / 24,
      outroDurationSeconds: 0,
      hasAudio: true,
      cacheHits: { intro: true, outro: false },
    };

    // 1. Holding .brand-bumper.lock must block publishAudioMixOutputs from publishing candidate.mp4 until released.
    const clean1 = writeWorkFiles('v1');
    const unlock = await lockFile(path.join(root, 'production', '.brand-bumper.lock'));
    let published = false;
    const pendingPublish = publishAudioMixOutputs({
      root,
      audio,
      work,
      outputNames,
      signal: new AbortController().signal,
      stitched,
      workCleanCopy: clean1,
      brandIntro: true,
      brandOutro: false,
      fps: 24,
      widthPx: 320,
      heightPx: 180,
    }).then(() => {
      published = true;
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(published).toBe(false);
    expect(fs.existsSync(path.join(audio, 'candidate.mp4'))).toBe(false);
    unlock();
    await pendingPublish;
    expect(published).toBe(true);
    expect(fs.readFileSync(path.join(audio, 'candidate.mp4'), 'utf8')).toBe('candidate.mp4-v1');
    const receiptV1 = brandbumper.readBumperReceipt(root, 'production/audio/candidate.mp4');
    expect(receiptV1).not.toBeNull();
    expect(receiptV1?.output_sha256).toBe(brandbumper.sha256FileSync(path.join(audio, 'candidate.mp4')));

    // 2. If writing the brand receipt fails after publishing v2, candidate.mp4, machine-qc.json, and clean source all roll back to v1.
    const clean2 = writeWorkFiles('v2');
    const origRename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((src, dst) => {
      if (String(dst).endsWith('brand-bumpers.json')) {
        throw new Error('simulated brand receipt write failure');
      }
      return origRename(src, dst);
    });
    try {
      await expect(
        publishAudioMixOutputs({
          root,
          audio,
          work,
          outputNames,
          signal: new AbortController().signal,
          stitched,
          workCleanCopy: clean2,
          brandIntro: true,
          brandOutro: false,
          fps: 24,
          widthPx: 320,
          heightPx: 180,
        }),
      ).rejects.toThrow(/simulated brand receipt write failure/);
    } finally {
      spy.mockRestore();
    }
    // Published outputs and clean source were completely rolled back to v1, and v2 work files remain intact for retry.
    expect(fs.readFileSync(path.join(audio, 'candidate.mp4'), 'utf8')).toBe('candidate.mp4-v1');
    expect(fs.readFileSync(path.join(audio, 'machine-qc.json'), 'utf8')).toBe('machine-qc.json-v1');
    expect(fs.readFileSync(path.join(root, receiptV1!.clean_source), 'utf8')).toBe('clean-v1');
    expect(fs.readFileSync(path.join(work, 'candidate.mp4'), 'utf8')).toBe('candidate.mp4-v2');

    // 3. Retrying v2 after the failure resolves commits candidate, clean source, and receipt together cleanly.
    await publishAudioMixOutputs({
      root,
      audio,
      work,
      outputNames,
      signal: new AbortController().signal,
      stitched,
      workCleanCopy: clean2,
      brandIntro: true,
      brandOutro: false,
      fps: 24,
      widthPx: 320,
      heightPx: 180,
    });
    expect(fs.readFileSync(path.join(audio, 'candidate.mp4'), 'utf8')).toBe('candidate.mp4-v2');
    const receiptV2 = brandbumper.readBumperReceipt(root, 'production/audio/candidate.mp4');
    expect(receiptV2?.output_sha256).toBe(brandbumper.sha256FileSync(path.join(audio, 'candidate.mp4')));
    expect(fs.readFileSync(path.join(root, receiptV2!.clean_source), 'utf8')).toBe('clean-v2');
  });
});
