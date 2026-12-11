import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as brandbumper from '@onset/engine/brandbumper';
import { SettingsFileEnv } from '@onset/engine/config';
import { lockFile } from '@onset/engine/hyperframes';
import { newToolchain } from '@onset/engine/mediaprobe';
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
    // 自定义品牌 CLI 参数在 concat 上标记为 cliOnly，保持 MCP 顶层 schema 严格 +0 B。
    expect(concatTool.inputSchema.properties).not.toHaveProperty('brand_logo');
    expect(concatTool.inputSchema.properties).not.toHaveProperty('brand_title');
    expect(concatTool.inputSchema.properties).not.toHaveProperty('brand_tagline');
    expect(concatTool.inputSchema.properties).not.toHaveProperty('brand_accent');
    const applyOp = allOps().find((o) => o.name === 'brand_bumper_apply')!;
    expect(opScopes(applyOp)).toEqual(['cli']);
    expect(Object.keys(applyOp.params)).toEqual(
      expect.arrayContaining(['brand_logo', 'brand_title', 'brand_tagline', 'brand_accent']),
    );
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

    // 4. If deleting the old clean-source backup (.prev-*.mp4) fails AFTER the receipt is committed,
    // publishAudioMixOutputs must still succeed without rolling back candidate.mp4 out of sync with the new receipt.
    const clean3 = writeWorkFiles('v3');
    const origRm = fs.rmSync;
    const rmSpy = vi.spyOn(fs, 'rmSync').mockImplementation((target, opts) => {
      if (String(target).includes('.prev-')) {
        throw new Error('simulated prev backup unlink error');
      }
      return origRm(target, opts);
    });
    try {
      await publishAudioMixOutputs({
        root,
        audio,
        work,
        outputNames,
        signal: new AbortController().signal,
        stitched,
        workCleanCopy: clean3,
        brandIntro: true,
        brandOutro: false,
        fps: 24,
        widthPx: 320,
        heightPx: 180,
      });
    } finally {
      rmSpy.mockRestore();
    }
    expect(fs.readFileSync(path.join(audio, 'candidate.mp4'), 'utf8')).toBe('candidate.mp4-v3');
    const receiptV3 = brandbumper.readBumperReceipt(root, 'production/audio/candidate.mp4');
    expect(receiptV3?.output_sha256).toBe(brandbumper.sha256FileSync(path.join(audio, 'candidate.mp4')));
    expect(fs.readFileSync(path.join(root, receiptV3!.clean_source), 'utf8')).toBe('clean-v3');

    // 5. If tx.cleanup() fails (e.g. readdirSync throws on mix-previous-*) AFTER the receipt is committed,
    // publishAudioMixOutputs must still succeed without rolling back candidate.mp4 out of sync with the receipt.
    const clean4 = writeWorkFiles('v4');
    const origReaddir = fs.readdirSync;
    const readdirSpy = vi.spyOn(fs, 'readdirSync').mockImplementation(((p: fs.PathLike, opts?: unknown) => {
      if (String(p).includes('mix-previous-')) {
        throw new Error('simulated backup dir readdir error');
      }
      return origReaddir(p, opts as never);
    }) as typeof fs.readdirSync);
    try {
      await publishAudioMixOutputs({
        root,
        audio,
        work,
        outputNames,
        signal: new AbortController().signal,
        stitched,
        workCleanCopy: clean4,
        brandIntro: true,
        brandOutro: false,
        fps: 24,
        widthPx: 320,
        heightPx: 180,
      });
    } finally {
      readdirSpy.mockRestore();
    }
    expect(fs.readFileSync(path.join(audio, 'candidate.mp4'), 'utf8')).toBe('candidate.mp4-v4');
    const receiptV4 = brandbumper.readBumperReceipt(root, 'production/audio/candidate.mp4');
    expect(receiptV4?.output_sha256).toBe(brandbumper.sha256FileSync(path.join(audio, 'candidate.mp4')));
    expect(fs.readFileSync(path.join(root, receiptV4!.clean_source), 'utf8')).toBe('clean-v4');

    // 6. On first-time publish, if finalize fails AND deleting the new clean source throws inside staged.rollback(),
    // tx.rollback() MUST still roll back candidate.mp4 and machine-qc.json!
    const freshRoot = tempDir();
    const freshAudio = path.join(freshRoot, 'production', 'audio');
    const freshWork = path.join(freshAudio, '.mix-fresh01');
    fs.mkdirSync(freshWork, { recursive: true });
    for (const name of outputNames) fs.writeFileSync(path.join(freshWork, name), `${name}-fresh`);
    const freshClean = path.join(freshWork, 'candidate.clean.mp4');
    fs.writeFileSync(freshClean, 'clean-fresh');
    let receiptWrites = 0;
    const renameSpy2 = vi.spyOn(fs, 'renameSync').mockImplementation((src, dst) => {
      if (String(dst).endsWith('brand-bumpers.json')) {
        receiptWrites += 1;
        // 1st write is preparePending (succeeds); 2nd write is finalize (fails).
        if (receiptWrites === 2) throw new Error('simulated finalize failure');
      }
      return origRename(src, dst);
    });
    const rmSpy2 = vi.spyOn(fs, 'rmSync').mockImplementation((target, opts) => {
      if (String(target).includes('.brand-bumper-source')) {
        throw new Error('simulated clean source unlink failure during rollback');
      }
      return origRm(target, opts);
    });
    try {
      await expect(
        publishAudioMixOutputs({
          root: freshRoot,
          audio: freshAudio,
          work: freshWork,
          outputNames,
          signal: new AbortController().signal,
          stitched,
          workCleanCopy: freshClean,
          brandIntro: true,
          brandOutro: false,
          fps: 24,
          widthPx: 320,
          heightPx: 180,
        }),
      ).rejects.toThrow(/simulated finalize failure/);
    } finally {
      renameSpy2.mockRestore();
      rmSpy2.mockRestore();
    }
    expect(fs.existsSync(path.join(freshAudio, 'candidate.mp4'))).toBe(false);
    expect(fs.existsSync(path.join(freshAudio, 'machine-qc.json'))).toBe(false);
  });

  it('serializes cross-process writers via production/.brand-bumper.lock so candidate and receipt stay consistent', async () => {
    const root = tempDir();
    const audio = path.join(root, 'production', 'audio');
    const work = path.join(audio, '.mix-xproc01');
    fs.mkdirSync(work, { recursive: true });
    const outputNames = ['music.wav', 'sfx.wav', 'premaster.wav', 'candidate.mp4', 'machine-qc.json'] as const;
    for (const name of outputNames) fs.writeFileSync(path.join(work, name), `${name}-from-parent`);
    const cleanCopy = path.join(work, 'candidate.clean.mp4');
    fs.writeFileSync(cleanCopy, 'clean-from-parent');
    const lockPath = path.join(root, 'production', '.brand-bumper.lock');
    const candPath = path.join(audio, 'candidate.mp4');

    // Spawn a separate OS process that acquires .brand-bumper.lock, writes its own candidate.mp4, holds the lock briefly, then releases it.
    const childScript = `
      const fs = require('node:fs');
      const lockPath = process.argv[1];
      const candPath = process.argv[2];
      const fd = fs.openSync(lockPath, 'wx', 0o644);
      fs.writeSync(fd, process.pid + '\\n');
      fs.closeSync(fd);
      fs.writeFileSync(candPath, 'candidate-from-child-proc');
      process.stdout.write('LOCKED\\n');
      setTimeout(() => {
        // Parent must not have overwritten candidate.mp4 while child holds the lock.
        const stillChild = fs.readFileSync(candPath, 'utf8') === 'candidate-from-child-proc';
        fs.rmSync(lockPath, { force: true });
        process.exit(stillChild ? 0 : 2);
      }, 250);
    `;
    const child = spawn(process.execPath, ['-e', childScript, lockPath, candPath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise<void>((resolve, reject) => {
      let buf = '';
      child.stdout.on('data', (chunk: globalThis.Buffer) => {
        buf += chunk.toString('utf8');
        if (buf.includes('LOCKED')) resolve();
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (!buf.includes('LOCKED')) reject(new Error(`child exited early: ${code}`));
      });
    });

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

    const [childExitCode] = await Promise.all([
      new Promise<number | null>((resolve) => child.on('exit', resolve)),
      publishAudioMixOutputs({
        root,
        audio,
        work,
        outputNames,
        signal: new AbortController().signal,
        stitched,
        workCleanCopy: cleanCopy,
        brandIntro: true,
        brandOutro: false,
        fps: 24,
        widthPx: 320,
        heightPx: 180,
      }),
    ]);

    expect(childExitCode).toBe(0);
    expect(fs.readFileSync(candPath, 'utf8')).toBe('candidate.mp4-from-parent');
    const finalReceipt = brandbumper.readBumperReceipt(root, 'production/audio/candidate.mp4')!;
    expect(finalReceipt.output_sha256).toBe(brandbumper.sha256FileSync(candPath));
    expect(fs.readFileSync(path.join(root, finalReceipt.clean_source), 'utf8')).toBe('clean-from-parent');
  });

  it.skipIf(!hasFfmpeg)(
    'keeps candidate.mp4, clean source, and receipt consistent when publishAudioMixOutputs and applyProjectBrandBumpers run concurrently',
    async () => {
      const root = tempDir();
      const cacheDir = path.join(tempDir(), 'cache');
      const env = { ...(process.env as Record<string, string>), [brandbumper.BumperCacheDirEnv]: cacheDir };
      const toolchain = newToolchain(env);
      const audio = path.join(root, 'production', 'audio');
      const work = path.join(audio, '.mix-conc01');
      fs.mkdirSync(work, { recursive: true });

      const makeClip = (dest: string, color: string) => {
        const r = spawnSync(
          'ffmpeg',
          [
            '-v',
            'error',
            '-y',
            '-f',
            'lavfi',
            '-i',
            `color=c=${color}:s=320x180:r=24:d=1`,
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:sample_rate=48000:duration=1',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-ac',
            '2',
            '-ar',
            '48000',
            '-shortest',
            dest,
          ],
          { encoding: 'utf8' },
        );
        expect(r.status, r.stderr).toBe(0);
      };

      // Seed an existing published candidate.mp4 so applyProjectBrandBumpers can run concurrently with publishAudioMixOutputs.
      const existingCandidate = path.join(audio, 'candidate.mp4');
      makeClip(existingCandidate, 'blue');
      const workClean = path.join(work, 'candidate.clean.mp4');
      makeClip(workClean, 'green');
      const workCandidate = path.join(work, 'candidate.mp4');
      const renderFrames: NonNullable<brandbumper.EnsureBumperOptions['renderFrames']> = async (
        spec,
        totalFrames,
        writePng,
      ) => {
        // Minimal 1-frame PNG via ffmpeg once per call
        const pngPath = path.join(work, `frame-${spec.widthPx}x${spec.heightPx}.png`);
        if (!fs.existsSync(pngPath)) {
          const pr = spawnSync(
            'ffmpeg',
            [
              '-v',
              'error',
              '-y',
              '-f',
              'lavfi',
              '-i',
              `color=c=0x1e1810:s=${spec.widthPx}x${spec.heightPx}:d=0.1`,
              '-frames:v',
              '1',
              pngPath,
            ],
            { encoding: 'utf8' },
          );
          expect(pr.status, pr.stderr).toBe(0);
        }
        const buf = fs.readFileSync(pngPath);
        for (let i = 0; i < totalFrames; i++) await writePng(buf);
      };

      const stitched = await brandbumper.stitchVideoWithBumpers({
        mainVideo: workClean,
        dest: workCandidate,
        brandIntro: true,
        brandOutro: false,
        env,
        toolchain,
        renderFrames,
      });
      const outputNames = ['music.wav', 'sfx.wav', 'premaster.wav', 'candidate.mp4', 'machine-qc.json'] as const;
      for (const name of outputNames) {
        if (name !== 'candidate.mp4') fs.writeFileSync(path.join(work, name), name);
      }

      // Run both writers concurrently on production/audio/candidate.mp4 — they must serialize via .brand-bumper.lock.
      await Promise.all([
        publishAudioMixOutputs({
          root,
          audio,
          work,
          outputNames,
          signal: new AbortController().signal,
          stitched,
          workCleanCopy: workClean,
          brandIntro: true,
          brandOutro: false,
          fps: 24,
          widthPx: 320,
          heightPx: 180,
        }),
        brandbumper.applyProjectBrandBumpers({
          root,
          targetRel: 'production/audio/candidate.mp4',
          brandIntro: false,
          brandOutro: true,
          env,
          toolchain,
          renderFrames,
        }),
      ]);

      // Regardless of which writer acquired the lock second, candidate.mp4 and its receipt MUST match byte-for-byte.
      const finalSha = brandbumper.sha256FileSync(existingCandidate);
      const finalReceipt = brandbumper.readBumperReceipt(root, 'production/audio/candidate.mp4')!;
      expect(finalReceipt).not.toBeNull();
      expect(finalReceipt.output_sha256).toBe(finalSha);
      expect(brandbumper.sha256FileSync(path.join(root, finalReceipt.clean_source))).toBe(finalReceipt.clean_sha256);
      expect(toolchain.countFrames(existingCandidate)).toBe(
        finalReceipt.intro_frames + finalReceipt.main_frames + finalReceipt.outro_frames,
      );
    },
  );

  it('supports config set for custom brand identity keys and CLI flags on brand-bumper apply', async () => {
    const root = tempDir();
    const settingsFile = path.join(tempDir(), 'settings.conf');
    const prevSettings = process.env[SettingsFileEnv];
    const prevCacheDir = process.env[brandbumper.BumperCacheDirEnv];
    const cacheDir = tempDir();
    process.env[SettingsFileEnv] = settingsFile;
    process.env[brandbumper.BumperCacheDirEnv] = cacheDir;
    fs.writeFileSync(path.join(root, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=claude\n');
    const logoFile = path.join(root, 'logo.svg');
    fs.writeFileSync(logoFile, '<svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="46" fill="#22c55e"/></svg>');
    try {
      let out = new Buffer();
      expect(await run(['config', 'set', 'BRAND_LOGO_PATH', 'logo.svg', '--project-root', root], out)).toBe(0);
      out = new Buffer();
      expect(await run(['config', 'set', 'BRAND_TITLE', 'Acme Studio', '--project-root', root], out)).toBe(0);
      out = new Buffer();
      expect(await run(['config', 'set', 'BRAND_TAGLINE', 'acme.dev', '--project-root', root], out)).toBe(0);
      out = new Buffer();
      expect(await run(['config', 'set', 'BRAND_ACCENT_COLOR', '#22c55e', '--project-root', root], out)).toBe(0);
      const conf = fs.readFileSync(path.join(root, 'onset.conf'), 'utf8');
      expect(conf).toContain('BRAND_LOGO_PATH=logo.svg');
      expect(conf).toContain('BRAND_TITLE=Acme Studio');
      expect(conf).toContain('BRAND_TAGLINE=acme.dev');
      expect(conf).toContain('BRAND_ACCENT_COLOR=#22c55e');

      // Validate CLI flag wiring for brand-bumper apply (hits pre-rendered custom cache with FFmpeg when available)
      if (hasFfmpeg) {
        const toolchain = newToolchain(process.env as Record<string, string>);
        const finalVideo = path.join(root, 'final.mp4');
        const makeVid = spawnSync(
          'ffmpeg',
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'color=c=0x202020:s=320x180:r=24:d=0.5',
            '-f',
            'lavfi',
            '-i',
            'anullsrc=r=48000:cl=stereo',
            '-t',
            '0.5',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-ar',
            '48000',
            '-ac',
            '2',
            finalVideo,
          ],
          { encoding: 'utf8' },
        );
        expect(makeVid.status, makeVid.stderr).toBe(0);

        const pngPath = path.join(tempDir(), 'stub.png');
        const pr = spawnSync(
          'ffmpeg',
          ['-y', '-f', 'lavfi', '-i', 'color=c=0x1e1810:s=320x180:d=0.1', '-frames:v', '1', pngPath],
          { encoding: 'utf8' },
        );
        expect(pr.status, pr.stderr).toBe(0);
        const stubPng = fs.readFileSync(pngPath);

        const customAsset = brandbumper.loadBrandLogoFile(logoFile, {
          projectRoot: root,
          title: 'CLI Brand',
          tagline: 'cli.studio',
          accentColor: '#38bdf8',
        });
        await brandbumper.ensureBrandBumper({
          spec: { kind: 'intro', widthPx: 320, heightPx: 180, fps: 24, audio: true, customBrand: customAsset },
          env: { ...(process.env as Record<string, string>), [brandbumper.BumperCacheDirEnv]: cacheDir },
          toolchain,
          renderFrames: async (_spec, totalFrames, writePng) => {
            for (let i = 0; i < totalFrames; i++) await writePng(stubPng);
          },
        });

        out = new Buffer();
        const errBuf = new Buffer();
        const code = await run(
          [
            'brand-bumper',
            'apply',
            '--project-root',
            root,
            '--video',
            'final.mp4',
            '--brand-intro',
            '--no-brand-outro',
            '--brand-logo',
            logoFile,
            '--brand-title',
            'CLI Brand',
            '--brand-tagline',
            'cli.studio',
            '--brand-accent',
            '#38bdf8',
            '--json',
          ],
          out,
          errBuf,
        );
        expect(code, errBuf.text + out.text).toBe(0);
        const envelope = JSON.parse(out.text) as {
          ok: boolean;
          data: {
            brand_source: string;
            brand_intro: boolean;
            brand_outro: boolean;
            cache_hits: { intro?: boolean };
          };
        };
        expect(envelope.ok).toBe(true);
        expect(envelope.data.brand_source).toBe('custom');
        expect(envelope.data.brand_intro).toBe(true);
        expect(envelope.data.brand_outro).toBe(false);
        expect(envelope.data.cache_hits.intro).toBe(true);
      }
    } finally {
      if (prevSettings === undefined) delete process.env[SettingsFileEnv];
      else process.env[SettingsFileEnv] = prevSettings;
      if (prevCacheDir === undefined) delete process.env[brandbumper.BumperCacheDirEnv];
      else process.env[brandbumper.BumperCacheDirEnv] = prevCacheDir;
    }
  });
});
