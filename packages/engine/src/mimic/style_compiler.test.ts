import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
});
