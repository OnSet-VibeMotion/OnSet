import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as filmstyle from '../filmstyle';
import { loadStations, StationsDirEnv } from '../flow';
import { probeVideo } from './probe';
import { compileStyle, listMimicStyles, validateStyleSlug } from './style_compiler';
import { hasFfmpeg, multiShotVideo, tempDir } from './testutil';

const oldStations = process.env.ONSET_STATIONS_DIR;
afterEach(() => {
  if (oldStations === undefined) delete process.env.ONSET_STATIONS_DIR;
  else process.env.ONSET_STATIONS_DIR = oldStations;
});

function allFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else out.push(file);
    }
  };
  walk(root);
  return out;
}

function snapshot(root: string): Record<string, string> {
  return Object.fromEntries(
    allFiles(root)
      .sort()
      .map((file) => [path.relative(root, file), fs.readFileSync(file).toString('base64')]),
  );
}

describe('mimic style slug security', () => {
  it('accepts portable slugs and rejects traversal, separators, and ambiguous names', () => {
    expect(validateStyleSlug('clean-tech-01')).toBe('clean-tech-01');
    for (const bad of [
      '../evil',
      '..',
      'a/b',
      'a\\b',
      '/tmp/evil',
      'Upper',
      'under_score',
      '-lead',
      'trail-',
      'a..b',
      '',
    ]) {
      expect(() => validateStyleSlug(bad)).toThrow();
    }
  });
});

describe.skipIf(!hasFfmpeg)('mimic clean-room compiler with real OnSet registry', () => {
  it('compiles, installs, discovers, and project-installs a style without copying analysis images', async () => {
    const root = tempDir();
    const video = path.join(root, 'reference.mp4');
    multiShotVideo(video, ['#101820'], 6);
    try {
      const probe = await probeVideo(video, { outDir: path.join(root, 'probe') });
      const store = path.join(root, 'stations');
      const result = compileStyle({
        probeDir: probe.outDir,
        name: 'clean-tech',
        title: 'Clean Tech',
        notes: 'Use restrained entrances.',
        install: true,
        pluginsDir: store,
      });
      expect(result.installed).toBe(true);
      expect(result.styleKey).toBe('x-mimic-clean-tech/clean-tech');
      const styleDir = path.join(result.pluginDir, 'styles', 'clean-tech');
      for (const name of ['onset-station.json', 'plugin.json'])
        expect(fs.existsSync(path.join(result.pluginDir, name))).toBe(true);
      for (const name of ['STYLE.md', 'SKILL.md', 'tokens.css', 'motion-presets.js', 'template.html', 'style-dna.json'])
        expect(fs.existsSync(path.join(styleDir, name))).toBe(true);
      expect(allFiles(result.pluginDir).some((file) => /\.(png|jpe?g|mp4|mov|webm)$/i.test(file))).toBe(false);
      const copiedDNA = JSON.parse(fs.readFileSync(path.join(styleDir, 'style-dna.json'), 'utf8'));
      expect(copiedDNA.source_assets_copied).toBe(false);
      expect(copiedDNA.shots.every((shot: any) => !shot.keyframePath && !shot.burstPath && !shot.seamSheetPath)).toBe(
        true,
      );
      expect(fs.readFileSync(path.join(styleDir, 'tokens.css'), 'utf8')).toContain(probe.dna.palette.background);
      const template = fs.readFileSync(path.join(styleDir, 'template.html'), 'utf8');
      expect(template).toContain("addEventListener('hf-seek'");
      expect(template).toContain('buildReady.mimic = Promise.resolve(true)');

      const loaded = loadStations({ ...process.env, [StationsDirEnv]: store });
      expect(loaded.problems).toEqual([]);
      expect(loaded.stations.some((station) => station.manifest.id === 'mimic-clean-tech')).toBe(true);
      process.env.ONSET_STATIONS_DIR = store;
      const style = filmstyle.lookup('x-mimic-clean-tech/clean-tech');
      const project = path.join(root, 'project');
      fs.mkdirSync(project);
      filmstyle.install({ projectDir: project, style, env: { ...process.env, [StationsDirEnv]: store } });
      expect(fs.existsSync(path.join(project, '.agents/skills/onset-film-style/STYLE.md'))).toBe(true);
      expect(listMimicStyles({ pluginsDir: store }).map((item) => item.styleKey)).toEqual([result.styleKey]);

      if (process.platform !== 'win32') {
        const outside = path.join(root, 'outside');
        fs.mkdirSync(outside);
        fs.rmSync(path.join(result.pluginDir, 'styles'), { recursive: true });
        fs.symlinkSync(outside, path.join(result.pluginDir, 'styles'), 'dir');
        expect(() => compileStyle({ probeDir: probe.outDir, name: 'clean-tech', outDir: result.pluginDir })).toThrow(
          '符号链接',
        );
        expect(fs.readdirSync(outside)).toEqual([]);
      }

      for (const bad of ['../escape', 'a/b', 'BAD']) {
        expect(() => compileStyle({ probeDir: probe.outDir, name: bad, outDir: path.join(root, 'bad') })).toThrow();
      }
      expect(fs.existsSync(path.join(root, 'bad'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);

  it('rejects cross-identity overwrites and rolls back staged and registration failures', async () => {
    const root = tempDir();
    const video = path.join(root, 'reference.mp4');
    multiShotVideo(video, ['#101820'], 6);
    try {
      const probe = await probeVideo(video, { outDir: path.join(root, 'probe') });
      const store = path.join(root, 'stations');
      const installed = compileStyle({
        probeDir: probe.outDir,
        name: 'one',
        title: 'Original',
        install: true,
        pluginsDir: store,
      });
      const registryFile = path.join(fs.realpathSync(store), 'installed.json');
      const originalFiles = snapshot(installed.pluginDir);
      const originalRegistry = fs.readFileSync(registryFile);

      expect(() =>
        compileStyle({
          probeDir: probe.outDir,
          name: 'two',
          outDir: installed.pluginDir,
          install: true,
          pluginsDir: store,
        }),
      ).toThrow('身份不匹配');
      expect(snapshot(installed.pluginDir)).toEqual(originalFiles);
      expect(fs.readFileSync(registryFile).equals(originalRegistry)).toBe(true);

      compileStyle({
        probeDir: probe.outDir,
        name: 'one',
        title: 'Updated',
        outDir: installed.pluginDir,
        install: true,
        pluginsDir: store,
      });
      const beforeFailure = snapshot(installed.pluginDir);
      const registryBeforeFailure = fs.readFileSync(registryFile);
      const rename = fs.renameSync.bind(fs);
      let tokensFailure = true;
      const stagedWrite = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
        if (tokensFailure && String(source).includes('.mimic-stage-') && String(destination).endsWith('tokens.css')) {
          tokensFailure = false;
          throw new Error('injected staged write failure');
        }
        rename(source, destination);
      });
      try {
        expect(() =>
          compileStyle({
            probeDir: probe.outDir,
            name: 'one',
            title: 'Partial',
            outDir: installed.pluginDir,
            install: true,
            pluginsDir: store,
          }),
        ).toThrow('injected staged write failure');
      } finally {
        stagedWrite.mockRestore();
      }
      expect(snapshot(installed.pluginDir)).toEqual(beforeFailure);
      expect(fs.readFileSync(registryFile).equals(registryBeforeFailure)).toBe(true);

      let registryFailure = true;
      const registration = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
        if (
          registryFailure &&
          String(source).includes('.onset-tmp-') &&
          path.resolve(String(destination)) === registryFile
        ) {
          registryFailure = false;
          throw new Error('injected registry failure');
        }
        rename(source, destination);
      });
      try {
        expect(() =>
          compileStyle({
            probeDir: probe.outDir,
            name: 'one',
            title: 'Broken registration',
            outDir: installed.pluginDir,
            install: true,
            pluginsDir: store,
          }),
        ).toThrow('injected registry failure');
      } finally {
        registration.mockRestore();
      }
      expect(registryFailure).toBe(false);
      expect(snapshot(installed.pluginDir)).toEqual(beforeFailure);
      expect(fs.readFileSync(registryFile).equals(registryBeforeFailure)).toBe(true);
      expect(loadStations({ ...process.env, [StationsDirEnv]: store }).problems).toEqual([]);
      expect(
        fs.readdirSync(store).filter((name) => name.includes('mimic-stage') || name.includes('directory-swap')),
      ).toEqual([]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);

  it('downgrades cleanup failures to warnings without hiding success or the original error', async () => {
    const root = tempDir();
    const video = path.join(root, 'reference.mp4');
    multiShotVideo(video, ['#101820'], 6);
    try {
      const probe = await probeVideo(video, { outDir: path.join(root, 'probe') });
      const pluginDir = path.join(root, 'plugin');
      compileStyle({ probeDir: probe.outDir, name: 'one', title: 'Original', outDir: pluginDir });
      const rm = fs.rmSync.bind(fs);
      const cleanup = vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
        const name = path.basename(String(target));
        if (name.startsWith('.onset-directory-swap-') || name.startsWith('.plugin.mimic-stage-')) {
          throw new Error(`injected cleanup failure: ${name}`);
        }
        rm(target, options);
      });
      const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
      const rename = fs.renameSync.bind(fs);
      let stagedFailure = false;
      const stagedWrite = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
        if (stagedFailure && String(source).includes('.mimic-stage-') && String(destination).endsWith('tokens.css')) {
          stagedFailure = false;
          throw new Error('injected original failure');
        }
        rename(source, destination);
      });
      try {
        const result = compileStyle({ probeDir: probe.outDir, name: 'one', title: 'Updated', outDir: pluginDir });
        expect(result.pluginDir).toBe(fs.realpathSync(pluginDir));
        expect(fs.existsSync(path.join(pluginDir, 'onset-station.json'))).toBe(true);
        stagedFailure = true;
        expect(() =>
          compileStyle({ probeDir: probe.outDir, name: 'one', title: 'Partial', outDir: pluginDir }),
        ).toThrow('injected original failure');
        expect(stagedFailure).toBe(false);
        expect(warning).toHaveBeenCalledTimes(3);
        expect(fs.readdirSync(root).some((name) => name.startsWith('.onset-directory-swap-'))).toBe(true);
      } finally {
        stagedWrite.mockRestore();
        warning.mockRestore();
        cleanup.mockRestore();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
});
