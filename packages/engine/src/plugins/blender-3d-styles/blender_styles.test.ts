import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../../assets';
import * as determinism from '../../determinism';
import * as filmstyle from '../../filmstyle';
import { pluginOps } from '../../plugin';
import { load as loadScene, resolveAllSkills } from '../../scene';
import { verifySceneMotionEffects } from '../../scene/motion_prompt';
import { prepareResources } from '../../scene/resources';
import {
  blender3DSource,
  catalog,
  entryStyle,
  find,
  GuideFiles,
  LicenseName,
  PinnedCommit,
  PinnedStyleCount,
  PinnedVersion,
  pluginAssetsDir,
  renderAttributionMD,
  renderSkillMD,
  renderStyleMD,
  SharedRuntimes,
  SourceID,
  ThreeVersion,
  templateAssetPath,
  UpstreamRepo,
} from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blender-styles-'));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  const visit = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(dir);
  return out;
}

describe('blender-3d-styles curated MIT catalog and offline packaging', () => {
  it('ships three differentiated styles with Three.js contracts and valid motion recommendations', () => {
    const list = catalog();
    expect(list).toHaveLength(PinnedStyleCount);
    expect(list.map((entry) => entry.slug)).toEqual([
      'blender-product-cycles',
      'blender-npr-grease-pencil',
      'blender-ink-wash',
    ]);
    expect(new Set(list.map((entry) => entry.cn)).size).toBe(3);
    expect(new Set(list.map((entry) => entry.summary)).size).toBe(3);
    for (const entry of list) {
      expect(entry.uses.length).toBeGreaterThanOrEqual(3);
      expect(entry.taboos.length).toBeGreaterThanOrEqual(4);
      expect(entry.engine_contract).toMatchObject({ required: ['threejs'], severity: 'error' });
      expect(entry.engine_contract.note).toContain('blender-');
      expect(verifySceneMotionEffects(entry.motion_effects, undefined, entry.slug)).toHaveLength(
        entry.motion_effects.length,
      );
      expect(entryStyle(entry).shared_runtimes).toEqual(['three', 'onset-fx', 'stage']);
      expect(renderSkillMD(entry)).toContain('Mode A');
      expect(renderSkillMD(entry)).toContain('Mode B');
      expect(renderSkillMD(entry)).toContain('Fallback');
      expect(renderAttributionMD(entry)).toContain('28 skills and 45 headless tools');
    }
    expect(filmstyle.sourceByID(SourceID)).toBeDefined();
    expect(filmstyle.sourceByID(SourceID)?.sharedRuntimes).toEqual(SharedRuntimes);
    expect(filmstyle.categories(SourceID)).toEqual(['Blender 三维']);
    for (const entry of list) {
      expect(filmstyle.styleKey(filmstyle.lookup(`${SourceID}/${entry.slug}`))).toBe(`${SourceID}/${entry.slug}`);
      expect(filmstyle.styleKey(filmstyle.lookup(entry.slug))).toBe(`${SourceID}/${entry.slug}`);
    }
  });

  it('pins the full MIT attribution and four curated workflow guides', () => {
    expect(UpstreamRepo).toBe('EL4CTEO/blender-skills');
    expect(LicenseName).toBe('MIT');
    expect(PinnedCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(PinnedVersion).toBe('blender-3d-styles@1.0.0');
    expect(ThreeVersion).toBe('0.187.0');
    const license = fs.readFileSync(path.join(pluginAssetsDir(), 'LICENSE'), 'utf8');
    expect(license).toContain('MIT License');
    expect(license).toContain('Copyright (c) 2026 EL4CTEO');
    const notices = fs.readFileSync(path.join(pluginAssetsDir(), 'THIRD_PARTY_NOTICES.md'), 'utf8');
    expect(notices).toContain(PinnedCommit);
    expect(notices).toContain('28 skills and 45 headless tools');
    expect(GuideFiles).toHaveLength(4);
    for (const rel of GuideFiles) expect(fs.statSync(path.join(pluginAssetsDir(), rel)).size).toBeGreaterThan(500);
  });

  it('documents installed fallback paths and only currently available Blender commands', () => {
    const core = fs.readFileSync(path.join(pluginAssetsDir(), 'guides', 'core-workflow.md'), 'utf8');
    const exportGuide = fs.readFileSync(path.join(pluginAssetsDir(), 'guides', 'render-export-qa.md'), 'utf8');
    const lookdev = fs.readFileSync(
      path.join(assetsBase(), 'assets', 'shared', '.agents', 'skills', 'scene-kit', '3d-lookdev.md'),
      'utf8',
    );
    const generated = catalog()
      .flatMap((entry) => [renderStyleMD(entry), renderSkillMD(entry)])
      .join('\n');
    for (const text of [core, lookdev, generated]) expect(text).not.toContain('onset blender');
    expect(exportGuide).toContain('nano-craft');
    expect(exportGuide).toContain('onset blender lock');
    for (const text of [core, exportGuide]) {
      expect(text).toContain('blender-3d/template-fallback.html');
      expect(text).not.toContain('templates/template-fallback.html');
    }
    expect(core).toContain('blender --version');
    expect(core).toContain('blender --background');
    expect(core.match(/--python-exit-code 1 --python/g)).toHaveLength(2);
    expect(lookdev).toContain('blender --version');
    expect(generated).toContain('blender --version');
  });

  it('keeps exactly one Three.js bundle and adds no MCP core operations', () => {
    const assetsDir = path.join(assetsBase(), 'assets');
    const allAssets = walkFiles(assetsDir).map((file) => path.relative(assetsDir, file).replace(/\\/g, '/'));
    expect(allAssets.filter((rel) => path.basename(rel) === 'three.module.js')).toEqual([
      'runtime/three/three.module.js',
    ]);
    expect(allAssets.some((rel) => rel.split('/').includes('node_modules'))).toBe(false);
    expect(pluginOps().filter((op) => op.owner === 'blender-3d-styles')).toEqual([]);
    for (const entry of catalog()) {
      expect(entry as unknown as Record<string, unknown>).not.toHaveProperty('ops');
      expect(entry as unknown as Record<string, unknown>).not.toHaveProperty('mcp_tool');
      expect(entry as unknown as Record<string, unknown>).not.toHaveProperty('cli_command');
    }
  });

  it('passes offline checks and ships distinct, real JPEG posters', () => {
    expect(() => blender3DSource.check({})).not.toThrow();
    expect(blender3DSource.runtimeAssets).toEqual(['blender-3d']);
    const hashes = new Set<string>();
    for (const entry of catalog()) {
      const poster = blender3DSource.poster({}, entry.slug);
      const bytes = fs.readFileSync(poster);
      expect(bytes.length).toBeGreaterThan(5 * 1024);
      expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      hashes.add(bytes.toString('base64'));
    }
    expect(hashes.size).toBe(3);
  });

  it('ships concise Wave 21A specialist guides and clean-room third-party notices', () => {
    const base = pluginAssetsDir();
    for (const rel of ['specialists/quad-mesh-character.md', 'specialists/vrm-avatar-pipeline.md']) {
      const content = fs.readFileSync(path.join(base, rel), 'utf8');
      expect(Buffer.byteLength(content, 'utf8')).toBeGreaterThan(1000);
      expect(content.split('\n').length).toBeLessThan(160);
    }
    const notices = fs.readFileSync(path.join(base, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    for (const ref of [
      'yuhwanjun/blender-ink',
      'Somiona/OpenVibeModel',
      'saturday06/VRM-Addon-for-Blender',
      'CC0-1.0',
    ]) {
      expect(notices).toContain(ref);
    }
  });

  it('uses only deterministic offline Cinema Stage APIs in the shared fallback', () => {
    const html = fs.readFileSync(templateAssetPath(), 'utf8');
    for (const marker of [
      './vendor/three/three.module.js',
      './vendor/onset-fx/',
      './vendor/stage/',
      "from 'three'",
      "from 'stage/index.js'",
      'createCinemaStage',
      'createPBRMaterial',
      'window.__ONSET_STAGE__',
      'window.__onsetQA',
      'hf.buildReady.blender3D',
      "addEventListener('hf-seek'",
      'waitUntil',
      'data-no-timeline',
    ])
      expect(html).toContain(marker);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/\bMath\.random\s*\(/);
    expect(html).not.toMatch(/\bDate\.now\s*\(/);
    expect(html).not.toMatch(/\bperformance\.now\s*\(/);
    expect(html).not.toMatch(/\brequestAnimationFrame\b/);
    expect(html).not.toMatch(/new\s+Date\s*\(/);
    expect(html).not.toMatch(/fetch\s*\(/);
    expect(html.match(/three\.module\.js/g)).toHaveLength(1);
  });
});

describe('blender-3d-styles install and shared runtime mounting', () => {
  function setupScene(slug: 'blender-product-cycles' | 'blender-npr-grease-pencil' | 'blender-ink-wash') {
    const project = tempDir();
    fs.writeFileSync(path.join(project, 'onset.conf'), '');
    fs.writeFileSync(
      path.join(project, 'frame.md'),
      '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
    );
    const entry = find(slug)!;
    const installed = filmstyle.install({
      projectDir: project,
      style: entryStyle(entry),
      now: new Date('2026-12-24T00:00:00Z'),
    });
    const sceneDir = path.join(project, 'scenes', 'scene-001');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'voice.srt'), '1\n00:00:00,000 --> 00:00:03,000\nBlender optional\n');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 3,
        output: 'out.mp4',
        transcript: 'voice.srt',
        text: 'Blender optional',
      }),
    );
    const scene = loadScene(sceneDir);
    const mounted = prepareResources(scene, resolveAllSkills('claude', sceneDir, {}, scene));
    return { project, sceneDir, entry, installed, mounted };
  }

  it.each(['blender-product-cycles', 'blender-npr-grease-pencil', 'blender-ink-wash'] as const)(
    'installs %s deterministically and passes scan plus the Three.js engine contract',
    (slug) => {
      const { project, sceneDir, entry, installed, mounted } = setupScene(slug);
      expect(installed.unchanged).toBe(false);
      expect(installed.manifest).toMatchObject({ source: SourceID, slug, version: PinnedVersion });
      const styleDir = filmstyle.skillDir(project);
      const styleJSON = JSON.parse(fs.readFileSync(path.join(styleDir, 'style.json'), 'utf8'));
      expect(styleJSON).toMatchObject({
        license: 'MIT',
        upstream: UpstreamRepo,
        upstream_commit: PinnedCommit,
        three_version: ThreeVersion,
        shared_runtimes: ['three', 'onset-fx', 'stage'],
        blender_optional: true,
      });
      for (const rel of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'ATTRIBUTION.md', 'poster.jpg', ...GuideFiles]) {
        expect(fs.existsSync(path.join(styleDir, rel)), rel).toBe(true);
      }
      expect(fs.existsSync(path.join(styleDir, 'vendor'))).toBe(false);
      for (const rel of [
        'three/three.module.js',
        'onset-fx/texture-cache.js',
        'stage/index.js',
        'stage/pbr-materials.js',
      ]) {
        expect(fs.existsSync(path.join(sceneDir, 'vendor', rel)), rel).toBe(true);
      }
      expect(mounted['asset:vendor/three/three.module.js']).toMatch(/^[a-f0-9]{64}$/);
      expect(mounted['asset:vendor/stage/index.js']).toMatch(/^[a-f0-9]{64}$/);

      const template = path.join(sceneDir, 'blender-3d', entry.template);
      expect(fs.existsSync(template)).toBe(true);
      const html = fs
        .readFileSync(template, 'utf8')
        .replaceAll('__W__', '1920')
        .replaceAll('__H__', '1080')
        .replaceAll('__DUR__', '3')
        .replaceAll('__STYLE__', slug);
      expect(html).not.toMatch(/__[A-Z]+__/);
      fs.writeFileSync(path.join(sceneDir, 'index.html'), html);
      const scan = determinism.scan(sceneDir);
      expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
      expect(scan.findings).toEqual([]);
      expect(scan.skipped ?? []).toContain('vendor/three/three.module.js');
      const contract = determinism.checkEngineContract(sceneDir, { files: scan.files });
      expect(contract.ok, JSON.stringify(contract.errors)).toBe(true);
      expect(contract.errors).toEqual([]);
      expect(contract.style_key).toBe(`${SourceID}/${slug}`);
      expect(filmstyle.install({ projectDir: project, style: entryStyle(entry) }).unchanged).toBe(true);
    },
  );
});
