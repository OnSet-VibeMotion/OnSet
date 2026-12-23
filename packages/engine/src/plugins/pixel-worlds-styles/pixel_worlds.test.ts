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
  CoreRuntimeFiles,
  catalog,
  entryStyle,
  find,
  LicenseName,
  PinnedCommit,
  PinnedStyleCount,
  PinnedVersion,
  pixelWorldsSource,
  renderSkillMD,
  runtimeFilesFor,
  SharedRuntimes,
  SourceID,
  ThreeVersion,
  UpstreamRepo,
} from './index';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-pixel-worlds-'));
  temps.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  const visit = (cur: string) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(dir);
  return out;
}

describe('pixel-worlds-styles catalog, shared runtime pool & packaging invariants', () => {
  it('ships 2 distinct offline 3D diorama styles with valid contracts, motion effects and no name collisions', () => {
    const list = catalog();
    expect(list.length).toBe(PinnedStyleCount);
    expect(list.map((s) => s.slug)).toEqual(['diorama-cel-3d', 'diorama-pixel-3d']);

    for (const entry of list) {
      expect(entry.cn).not.toBe('');
      expect(entry.en).not.toBe('');
      expect(entry.summary).not.toBe('');
      expect(entry.uses.length).toBeGreaterThanOrEqual(3);
      expect(entry.taboos.length).toBeGreaterThanOrEqual(4);
      expect(entry.engine_contract).toMatchObject({ required: ['threejs'], severity: 'error' });
      const hits = verifySceneMotionEffects(entry.motion_effects, undefined, entry.slug);
      expect(hits.length).toBe(entry.motion_effects.length);
      expect(entryStyle(entry).shared_runtimes).toEqual([...SharedRuntimes]);
    }

    expect(filmstyle.sourceByID(SourceID)).toBeDefined();
    expect(filmstyle.sourceByID(SourceID)!.sharedRuntimes).toEqual(SharedRuntimes);
    expect(filmstyle.sourceByID(SourceID)!.runtimeAssets).toEqual(['pixel-worlds']);
    expect(filmstyle.categories(SourceID)).toEqual(['浮岛像素']);

    const others = filmstyle
      .sources()
      .filter((s) => s.id() !== SourceID)
      .flatMap((s) => s.catalog());
    const otherCN = new Set(others.map((o) => o.cn));
    const otherEN = new Set(others.map((o) => o.en.toLowerCase()));
    const otherSlugs = new Set(others.map((o) => o.slug));

    for (const entry of list) {
      expect(otherCN.has(entry.cn), `中文名撞车：${entry.cn}`).toBe(false);
      expect(otherEN.has(entry.en.toLowerCase()), `英文名撞车：${entry.en}`).toBe(false);
      expect(otherSlugs.has(entry.slug), `slug 撞车：${entry.slug}`).toBe(false);
      for (const query of [`${SourceID}/${entry.slug}`, entry.slug, entry.cn, entry.en]) {
        expect(filmstyle.styleKey(filmstyle.lookup(query)), query).toBe(`${SourceID}/${entry.slug}`);
      }
    }
  });

  it('pins upstream MIT attribution with full commit hash and bundled LICENSE', () => {
    expect(UpstreamRepo).toBe('aimrdy/pixel-worlds');
    expect(LicenseName).toBe('MIT');
    expect(PinnedCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(PinnedVersion).toBe('pixel-worlds@0.1.0');
    expect(ThreeVersion).toBe('0.187.0');
    const licensePath = path.join(assetsBase(), 'assets', 'plugins', 'pixel-worlds-styles', 'LICENSE');
    const license = fs.readFileSync(licensePath, 'utf8');
    expect(license).toContain('MIT License');
    expect(license).toContain('aimrdy');
  });

  it('keeps exactly ONE three.module.js across the entire assets tree (single-bundle invariant)', () => {
    const assetsDir = path.join(assetsBase(), 'assets');
    const allAssets = walkFiles(assetsDir).map((f) => path.relative(assetsDir, f).replace(/\\/g, '/'));
    const threeBundles = allAssets.filter((rel) => path.basename(rel) === 'three.module.js');
    // 单份 three.module.js 不变量：pixel-worlds-styles 不得重复携带。
    expect(threeBundles).toEqual(['runtime/three/three.module.js']);
    expect(allAssets.some((rel) => rel.split('/').includes('node_modules'))).toBe(false);

    // pixel-worlds-styles 内部禁止携带任何 three 库副本或 CDN 引用。
    const pluginDir = path.join(assetsDir, 'plugins', 'pixel-worlds-styles');
    const pluginFiles = walkFiles(pluginDir);
    for (const f of pluginFiles) {
      expect(path.basename(f), f).not.toBe('three.module.js');
      expect(f, f).not.toContain('node_modules');
    }
  });

  it('pixel-worlds/diorama-kit.js contains zero external URLs, zero Math.random, zero real clock reads', async () => {
    const kitPath = path.join(
      assetsBase(),
      'assets',
      'plugins',
      'pixel-worlds-styles',
      'pixel-worlds',
      'diorama-kit.js',
    );
    const src = fs.readFileSync(kitPath, 'utf8');
    // 通过 determinism 包的词法器把注释、字符串与正则字面量剥掉，仅校验真实代码 token。
    const { lexJS } = await import('../../determinism/strip');
    const { withStrings, codeOnly } = lexJS(src);
    // URL 字面量要看 withStrings（fetch('https://...')），其他规则看 codeOnly。
    expect(withStrings).not.toMatch(/https?:\/\//);
    expect(codeOnly).not.toMatch(/\bMath\.random\s*\(/);
    expect(codeOnly).not.toMatch(/\bDate\.now\s*\(/);
    expect(codeOnly).not.toMatch(/\bperformance\.now\s*\(/);
    expect(codeOnly).not.toMatch(/\brequestAnimationFrame\b/);
    expect(codeOnly).not.toMatch(/new\s+Date\s*\(/);
    expect(codeOnly).not.toMatch(/fetch\s*\(/);
    expect(codeOnly).not.toMatch(/XMLHttpRequest/);
    // 必须复用共享 onset-fx + three 的 import 路径，绝不硬编码内置 three。
    expect(withStrings).toMatch(/from\s+['"]three['"]/);
    expect(withStrings).toMatch(/from\s+['"]onset-fx\/materials\.js['"]/);
  });

  it('both HTML templates use offline importmap, zero CDN, zero clock, zero rAF', () => {
    for (const entry of catalog()) {
      const tmpl = path.join(assetsBase(), 'assets', 'plugins', 'pixel-worlds-styles', 'pixel-worlds', entry.template);
      const html = fs.readFileSync(tmpl, 'utf8');
      expect(html, entry.template).toContain('./vendor/three/three.module.js');
      expect(html, entry.template).toContain('./vendor/onset-fx/');
      expect(html, entry.template).toContain('./pixel-worlds/diorama-kit.js');
      expect(html, entry.template).toContain('data-no-timeline');
      expect(html, entry.template).not.toMatch(/https?:\/\//);
      expect(html, entry.template).not.toMatch(/\bMath\.random\s*\(/);
      expect(html, entry.template).not.toMatch(/\bDate\.now\s*\(/);
      expect(html, entry.template).not.toMatch(/\bperformance\.now\s*\(/);
      expect(html, entry.template).not.toMatch(/\brequestAnimationFrame\b/);
      expect(html, entry.template).toContain('stage.registerHero');
      expect(html, entry.template).toContain('stage.onSeek');
      if (entry.slug === 'diorama-pixel-3d') {
        expect(html).toContain('renderHook:');
        expect(renderSkillMD(entry)).toContain('renderHook: ({ scene, camera })');
        expect(renderSkillMD(entry)).not.toContain('务必接管 stage.render 入口');
      }
    }
  });

  it('passes check() offline and ships real JPEG posters for both styles', () => {
    expect(() => pixelWorldsSource.check({})).not.toThrow();
    for (const entry of catalog()) {
      const poster = pixelWorldsSource.poster({}, entry.slug);
      expect(fs.existsSync(poster), poster).toBe(true);
      const buf = fs.readFileSync(poster);
      expect(buf.length).toBeGreaterThan(5 * 1024);
      // JPEG SOI 魔数 FF D8 FF
      expect(buf[0]).toBe(0xff);
      expect(buf[1]).toBe(0xd8);
      expect(buf[2]).toBe(0xff);
    }
  });

  it('registers in filmstyle catalog with shared_runtimes = ["three","onset-fx"] and discovers via lookup', () => {
    for (const entry of catalog()) {
      const style = entryStyle(entry);
      expect(style.shared_runtimes).toEqual(['three', 'onset-fx']);
      const files = runtimeFilesFor(entry);
      expect(files.length).toBe(CoreRuntimeFiles.length + 1);
      for (const rel of files) {
        expect(rel).not.toContain('node_modules');
        expect(rel).not.toContain('three');
        expect(rel).not.toContain('audio');
      }
    }
  });
});

describe('pixel-worlds-styles install, shared runtime mounting, determinism & offline scan', () => {
  function setupSceneWithStyle(slug: 'diorama-cel-3d' | 'diorama-pixel-3d') {
    const project = tempDir();
    fs.writeFileSync(path.join(project, 'onset.conf'), '');
    fs.writeFileSync(
      path.join(project, 'frame.md'),
      '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
    );
    const entry = find(slug)!;
    const res = filmstyle.install({
      projectDir: project,
      style: entryStyle(entry),
      now: new Date('2026-12-23T00:00:00Z'),
    });
    const sceneDir = path.join(project, 'scenes', 'scene-001');
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'voice.srt'), '1\n00:00:00,000 --> 00:00:03,000\n浮岛立方体测试\n');
    fs.writeFileSync(
      path.join(sceneDir, 'scene.json'),
      JSON.stringify({
        id: 'scene-001',
        duration_seconds: 3,
        output: 'out.mp4',
        transcript: 'voice.srt',
        text: '浮岛立方体测试',
      }),
    );
    const s = loadScene(sceneDir);
    const resolved = resolveAllSkills('claude', sceneDir, {}, s);
    const mounted = prepareResources(s, resolved);
    return { project, sceneDir, entry, res, mounted };
  }

  it.each(['diorama-cel-3d', 'diorama-pixel-3d'] as const)(
    'installs %s with shared three runtime, no duplicated bundle, passes scan + threejs contract',
    (slug) => {
      const { project, sceneDir, entry, res, mounted } = setupSceneWithStyle(slug);
      expect(res.unchanged).toBe(false);
      expect(res.manifest).toMatchObject({ source: SourceID, slug, version: PinnedVersion });

      const styleDir = filmstyle.skillDir(project);
      const styleJSON = JSON.parse(fs.readFileSync(path.join(styleDir, 'style.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(styleJSON.license).toBe(LicenseName);
      expect(styleJSON.three_version).toBe(ThreeVersion);
      expect(styleJSON.shared_runtimes).toEqual(['three', 'onset-fx']);
      expect(styleJSON.upstream).toBe('aimrdy/pixel-worlds');
      expect(styleJSON.upstream_commit).toBe(PinnedCommit);
      // 风格目录本身不拷贝重型 three.module.js，全部经公共池软链挂载。
      expect(fs.existsSync(path.join(styleDir, 'vendor'))).toBe(false);
      // 全部辅助运行时与模板应已落盘。
      for (const rel of CoreRuntimeFiles) {
        expect(fs.existsSync(path.join(styleDir, rel)), rel).toBe(true);
      }
      expect(fs.existsSync(path.join(styleDir, 'pixel-worlds', entry.template))).toBe(true);
      expect(fs.existsSync(path.join(styleDir, 'LICENSE'))).toBe(true);

      // 镜头目录经公共池软链到 three 与 onset-fx。
      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'three', 'three.module.js'))).toBe(true);
      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'onset-fx', 'materials.js'))).toBe(true);
      expect(fs.existsSync(path.join(sceneDir, 'vendor', 'onset-fx', 'stage-host.js'))).toBe(true);
      expect(mounted['asset:vendor/three/three.module.js']).toMatch(/^[a-f0-9]{64}$/);
      expect(mounted['asset:vendor/onset-fx/stage-host.js']).toMatch(/^[a-f0-9]{64}$/);

      const html = fs
        .readFileSync(path.join(sceneDir, 'pixel-worlds', entry.template), 'utf8')
        .replaceAll('__W__', '1920')
        .replaceAll('__H__', '1080')
        .replaceAll('__DUR__', '3');
      fs.writeFileSync(path.join(sceneDir, 'index.html'), html);
      expect(html).not.toMatch(/https?:\/\//);

      const scan = determinism.scan(sceneDir);
      expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
      expect(scan.findings).toEqual([]);
      expect(scan.skipped ?? []).toContain('vendor/three/three.module.js');

      const contract = determinism.checkEngineContract(sceneDir, { files: scan.files });
      expect(contract.ok, JSON.stringify(contract.errors)).toBe(true);
      expect(contract.errors).toEqual([]);
      expect(contract.style_key).toBe(`${SourceID}/${slug}`);

      // 幂等性校验
      const second = filmstyle.install({ projectDir: project, style: entryStyle(entry) });
      expect(second.unchanged).toBe(true);
    },
  );

  it('all pixel-worlds runtime modules pass determinism.scan (zero clock/random/CDN)', () => {
    const dir = tempDir();
    for (const rel of CoreRuntimeFiles) {
      const source = path.join(assetsBase(), 'assets', 'plugins', 'pixel-worlds-styles', rel);
      fs.copyFileSync(source, path.join(dir, path.basename(rel)));
    }
    const imports = CoreRuntimeFiles.map((rel) => `import "./${path.basename(rel)}";`).join(' ');
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="module">${imports}</script>`);
    const scan = determinism.scan(dir);
    expect(scan.ok, JSON.stringify(scan.findings)).toBe(true);
    expect(scan.findings).toEqual([]);
  });

  it('contributes zero bytes to CompactCoreOps budget (style plugins do not register MCP tools)', () => {
    // 内置风格插件仅 ctx.filmStyleSource()，不注册任何 CLI 子命令或 MCP 工具。
    // 因此 eager CompactCoreOps schema 字节预算恒为 +0 B；这里在引擎侧再校验一次：
    // pixel-worlds-styles 不应出现在 plugin 工具操作表里。
    expect(pluginOps().filter((op) => op.owner === 'pixel-worlds-styles')).toEqual([]);
    const manifests = catalog();
    for (const entry of manifests) {
      expect(entry.engine_contract.required).toEqual(['threejs']);
      // 风格条目只暴露 catalog 数据，没有任何 MCP ops 字段。
      expect(entry as unknown as Record<string, unknown>).not.toHaveProperty('ops');
      expect(entry as unknown as Record<string, unknown>).not.toHaveProperty('mcp_tool');
      expect(entry as unknown as Record<string, unknown>).not.toHaveProperty('cli_command');
    }
  });
});
