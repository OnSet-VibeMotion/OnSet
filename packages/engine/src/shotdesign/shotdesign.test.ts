import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as audition from '../audition';
import * as memory from '../memory';
import * as scene from '../scene';
import { resourceFiles } from '../scene/resources';
import {
  brainstormShotDesigns,
  clearSceneShotDesign,
  decodeSketchDataUrl,
  deleteSceneSketch,
  FrozenShotDesignFile,
  FrozenShotDesignRefsDir,
  formatShotDesignCliCommand,
  formatShotDesignForPrompt,
  MaxSketchBytes,
  mapShotDesignMotion,
  readSceneShotDesign,
  readShotDesigns,
  recommendShotDesigns,
  renderAsciiWireframe,
  renderShotPreviewHtml,
  resolveEffectiveShotDesign,
  SHOWCASE_FX_CATALOG,
  ShotDesignsRelPath,
  ShotDesignValidationError,
  safeSketchFileName,
  saveSceneSketch,
  shotDesignDigest,
  shotDesignNeedsThree,
  shotDesignUsesShowcaseFx,
  stageSceneSketchFile,
  validateReferenceAsset,
  validateShotDesign,
  validateSketchPath,
  writeSceneShotDesign,
  writeSceneShotDesignWithSketch,
} from './index';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function makeProject(files: Record<string, string> = {}): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onset-shotdesign-')));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, 'utf8');
  }
  return root;
}

describe('shotdesign schema validation & atomic persistence', () => {
  it('validates fields, rejects typos with Did-you-mean suggestions, and blocks path traversal', () => {
    expect(SHOWCASE_FX_CATALOG).toHaveLength(10);

    expect(() => validateShotDesign({ sceneId: 'scene-001', cameraMove: 'pushin' })).toThrow(/Did you mean "push-in"/);

    expect(() => validateShotDesign({ sceneId: 'scene-001', pacingMood: 'hyper' })).toThrow(/Did you mean "hypercut"/);

    expect(() =>
      validateShotDesign({
        sceneId: 'scene-001',
        focusStart: { x: 0.7, y: 0.2, w: 0.5, h: 0.3 },
      }),
    ).toThrow(/超出画布范围/);

    for (const evil of ['../secret.png', '/etc/passwd', 'assets/../../etc/hosts', 'C:\\Windows\\win.ini', 'a\0b.png']) {
      expect(() => validateReferenceAsset(evil), evil).toThrow(ShotDesignValidationError);
    }
    expect(validateReferenceAsset('assets/ui/screen.png')).toBe('assets/ui/screen.png');
  });

  it('persists atomically to production/shot-designs.json and clears cleanly', () => {
    const root = makeProject();
    expect(readShotDesigns(root)).toEqual({ schema: 1, scenes: {} });
    expect(readSceneShotDesign(root, 'scene-001')).toBeNull();

    const saved = writeSceneShotDesign(root, {
      sceneId: 'scene-001',
      fxComponent: 'dolly-zoom-3d',
      subject: 'scene-3d',
      cameraMove: 'dolly-zoom',
      pacingMood: 'cinematic-breath',
      textDensity: 'minimal',
      transitionIn: 'match-cut',
      referenceAssets: ['assets/hero.png'],
      notes: '突出前景产品卡片',
    });

    expect(saved.updatedAt).toBeTruthy();
    expect(fs.existsSync(path.join(root, ShotDesignsRelPath))).toBe(true);
    expect(readSceneShotDesign(root, 'scene-001')?.fxComponent).toBe('dolly-zoom-3d');
    expect(shotDesignUsesShowcaseFx(root, 'scene-001')).toBe(true);
    expect(shotDesignNeedsThree(root, 'scene-001')).toBe(true);

    const cleared = clearSceneShotDesign(root, 'scene-001');
    expect(cleared.removed).toBe(true);
    expect(readSceneShotDesign(root, 'scene-001')).toBeNull();
    expect(clearSceneShotDesign(root, 'scene-001').removed).toBe(false);
  });
});

describe('narration-driven recommender & 3-option brainstormer', () => {
  it('ranks relevant patterns and showcase-fx from scene narration with ASCII wireframes', () => {
    const root = makeProject({
      'frame.md': '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
      'production/scene-plan.json': JSON.stringify({
        schema: 1,
        scenes: [
          {
            id: 'scene-001',
            dir: 'scenes/scene-001',
            summary: '终端命令行实时部署与代码 Diff 对比',
          },
        ],
      }),
      'scenes/scene-001/scene.json': JSON.stringify({
        id: 'scene-001',
        text: '开发者在 CLI 终端输入一行命令，自动跑完构建与代码差异对比',
      }),
    });

    const { context, recommendations } = recommendShotDesigns(root, 'scene-001', { top: 5 });
    expect(context.ratio).toBe('16:9');
    expect(recommendations.length).toBeGreaterThanOrEqual(3);
    expect(
      recommendations.some((r) => r.fxComponent === 'terminal-typer' || r.id.includes('code') || r.id.includes('cli')),
    ).toBe(true);
    for (const r of recommendations) {
      expect(r.asciiPreview).toContain('┌');
      expect(r.asciiPreview).toContain('└');
      expect(r.cliCommand).toContain('onset shot design scene-001');
      expect(r.rationale.zh.length).toBeGreaterThan(5);
      expect(r.rationale.en.length).toBeGreaterThan(5);
    }
  });

  it('brainstorms 3 maximally distinct ready-to-apply options', () => {
    const root = makeProject({
      'frame.md': '---\ncanvas:\n  width_px: 1080\n  height_px: 1920\n  fps: 30\n---\n',
      'scenes/scene-002/scene.json': JSON.stringify({
        id: 'scene-002',
        text: '全球 CDN 节点路由加速对比，吞吐量提升 3 倍',
      }),
    });

    const res = brainstormShotDesigns(root, 'scene-002');
    expect(res.ratio).toBe('9:16');
    expect(res.options).toHaveLength(3);
    expect(res.options.map((o) => o.index)).toEqual([1, 2, 3]);
    const keys = new Set(res.options.map((o) => o.design.patternId || o.design.fxComponent || o.design.subject));
    expect(keys.size).toBe(3);
    // Option 3 is always cinematic/FX metaphor
    expect(res.options[2]!.design.fxComponent).toBeTruthy();
  });
});

describe('Disney 12 motion mapping, prompt compilation & 0-token HTML preview', () => {
  it('maps pacingMood + cameraMove to quantitative Disney 12 parameters', () => {
    const crisp = mapShotDesignMotion({ sceneId: 's1', pacingMood: 'crisp-explainer', cameraMove: 'focus-zoom' });
    const hyper = mapShotDesignMotion({ sceneId: 's1', pacingMood: 'hypercut', cameraMove: 'dolly-zoom' });
    const breath = mapShotDesignMotion({ sceneId: 's1', pacingMood: 'cinematic-breath', cameraMove: 'orbit' });
    const spring = mapShotDesignMotion({ sceneId: 's1', pacingMood: 'playful-spring', cameraMove: 'push-in' });

    expect(hyper.staggerMs).toBeLessThan(crisp.staggerMs);
    expect(crisp.holdFloorMs).toBeLessThan(breath.holdFloorMs);
    expect(spring.overshoot).toBeGreaterThan(breath.overshoot);
    expect(hyper.cameraGuide).toContain('d * tan(fov/2)');
  });

  it('compiles prompt section and injects into scene.buildPrompt only when saved', () => {
    const root = makeProject({
      'onset.conf': 'CANVAS=landscape-16x9\n',
      'frame.md': '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
      'scenes/scene-001/scene.json': JSON.stringify({
        id: 'scene-001',
        duration_seconds: 4,
        output: 'scene-001.mp4',
        transcript: 'transcription.srt',
        text: '测试口播',
      }),
      'scenes/scene-001/transcription.srt': '1\n00:00:00,000 --> 00:00:04,000\n测试口播\n',
    });

    const sc = scene.load(path.join(root, 'scenes', 'scene-001'));
    const before = scene.buildPrompt(sc, null);
    expect(before).not.toContain('镜头视觉设计契约');

    const saved = writeSceneShotDesign(root, {
      sceneId: 'scene-001',
      fxComponent: 'fisheye-focus',
      subject: 'ui-focus',
      cameraMove: 'focus-zoom',
      pacingMood: 'crisp-explainer',
      textDensity: 'minimal',
      focusStart: { x: 0.08, y: 0.1, w: 0.84, h: 0.8 },
      focusEnd: { x: 0.2, y: 0.2, w: 0.45, h: 0.45 },
      referenceAssets: ['assets/app-ui.png'],
      notes: '突出左上角按钮',
    });

    const compiled = formatShotDesignForPrompt(saved);
    expect(compiled).toContain('./vendor/showcase-fx/fisheye-focus.js');
    expect(compiled).toContain('Disney 12 定量节奏参数');
    expect(compiled).toContain('assets/app-ui.png');
    expect(compiled).toContain('突出左上角按钮');

    const after = scene.buildPrompt(sc, null);
    expect(after).toContain('镜头视觉设计契约');
    expect(after).toContain('fisheye-focus');
  });

  it('renders deterministic offline HTML wireframe preview with XSS escaping', () => {
    const html = renderShotPreviewHtml(
      {
        sceneId: 'scene-001',
        subject: 'split-compare',
        cameraMove: 'dolly-zoom',
        pacingMood: 'hypercut',
        notes: '<script>alert(1)</script>',
      },
      { ratio: '9:16', title: 'Test <Title>' },
    );
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('viewBox="0 0 360 640"');
    expect(html).toContain('<g transform="translate(');
    expect(html).toContain('<g class="blk" data-delay=');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toMatch(/https?:\/\//);

    const ascii = renderAsciiWireframe({ subject: 'data-chart' }, '16:9');
    expect(ascii).toContain('G');
  });

  it('preserves malformed entries of unrelated scenes when writing or clearing another scene', () => {
    const root = makeProject({
      [ShotDesignsRelPath]: JSON.stringify({
        schema: 1,
        scenes: {
          'scene-bad': { sceneId: 'scene-bad', cameraMove: 'not-a-real-move', notes: 'keep me recoverable' },
          'scene-001': { sceneId: 'scene-001', cameraMove: 'static' },
        },
      }),
    });
    expect(readShotDesigns(root).scenes['scene-bad']).toBeUndefined();
    writeSceneShotDesign(root, { sceneId: 'scene-002', cameraMove: 'push-in' });
    const rawAfterWrite = JSON.parse(fs.readFileSync(path.join(root, ShotDesignsRelPath), 'utf8'));
    expect(rawAfterWrite.scenes['scene-bad']).toEqual({
      sceneId: 'scene-bad',
      cameraMove: 'not-a-real-move',
      notes: 'keep me recoverable',
    });
    expect(rawAfterWrite.scenes['scene-002'].cameraMove).toBe('push-in');
  });

  it('resolves showcase-fx skill and mounts showcase-fx + three when ONLY saved ShotDesign requests globe-arcs-3d', () => {
    const root = makeProject({
      'onset.conf': 'CANVAS=landscape-16x9\n',
      'frame.md': '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
      '.agents/skills/showcase-fx/SKILL.md': '# showcase-fx\n',
      'scenes/scene-001/scene.json': JSON.stringify({
        id: 'scene-001',
        duration_seconds: 4,
        output: 'scene-001.mp4',
        transcript: 'transcription.srt',
        text: '纯口播不含特效关键词',
      }),
      'scenes/scene-001/prompt.md': '# 普通描述\n\n展示一个简单观点。\n',
      'scenes/scene-001/transcription.srt': '1\n00:00:00,000 --> 00:00:04,000\n纯口播\n',
    });

    const sceneDir = path.join(root, 'scenes', 'scene-001');
    const sc = scene.load(sceneDir);
    expect(scene.resolveAllSkills('claude', sceneDir, {}, sc)[scene.ShowcaseFxSkillName]).toBeUndefined();

    writeSceneShotDesign(root, { sceneId: 'scene-001', fxComponent: 'globe-arcs-3d', cameraMove: 'orbit' });
    const resolved = scene.resolveAllSkills('claude', sceneDir, {}, sc);
    expect(resolved[scene.ShowcaseFxSkillName]).toBeTruthy();

    const resources = resourceFiles(sc, resolved).map((r) => r.path);
    expect(resources.some((r) => r.startsWith('vendor/showcase-fx/'))).toBe(true);
    expect(resources.some((r) => r.startsWith('vendor/three/'))).toBe(true);
  });

  it('freezes ShotDesign (and unconfigured null state) for auditions and includes it in audition inputDigest', () => {
    const root = makeProject({
      'onset.conf': 'CANVAS=landscape-16x9\n',
      'frame.md': '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
      'scenes/scene-001/scene.json': JSON.stringify({
        id: 'scene-001',
        duration_seconds: 4,
        output: 'scene-001.mp4',
        transcript: 'transcription.srt',
        text: '试镜测试',
      }),
      'scenes/scene-001/transcription.srt': '1\n00:00:00,000 --> 00:00:04,000\n试镜测试\n',
    });
    const sc = scene.load(path.join(root, 'scenes', 'scene-001'));

    // Freeze when unconfigured (null), then add a live design later: frozen dir stays null
    const contestantUnconfigured = path.join(root, 'production', 'studio', 'auditions', 'a0', 'A');
    memory.freezeInput(sc, contestantUnconfigured);
    expect(fs.existsSync(path.join(contestantUnconfigured, FrozenShotDesignFile))).toBe(true);

    const digestBefore = audition.inputDigest(sc);
    writeSceneShotDesign(root, { sceneId: 'scene-001', cameraMove: 'static' });
    const digestStatic = audition.inputDigest(sc);
    expect(digestStatic).not.toBe(digestBefore);
    expect(resolveEffectiveShotDesign(contestantUnconfigured, 'scene-001')).toBeNull();

    // Freeze with static design, then mutate live design to push-in: contestant stays static & digest changes
    const contestantStatic = path.join(root, 'production', 'studio', 'auditions', 'a1', 'A');
    memory.freezeInput(sc, contestantStatic);
    writeSceneShotDesign(root, { sceneId: 'scene-001', cameraMove: 'push-in' });
    expect(resolveEffectiveShotDesign(contestantStatic, 'scene-001')?.cameraMove).toBe('static');
    expect(audition.inputDigest(sc)).not.toBe(digestStatic);
  });

  it('preserves fractional box precision in prompt/digest and hashes + materializes referenceAssets for auditions', () => {
    const root = makeProject({
      'onset.conf': 'CANVAS=landscape-16x9\n',
      'frame.md': '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
      'assets/ref.png': 'image-v1',
      'scenes/scene-001/scene.json': JSON.stringify({
        id: 'scene-001',
        duration_seconds: 4,
        output: 'scene-001.mp4',
        transcript: 'transcription.srt',
        text: '参考素材测试',
      }),
      'scenes/scene-001/transcription.srt': '1\n00:00:00,000 --> 00:00:04,000\n参考素材测试\n',
    });
    const sceneDir = path.join(root, 'scenes', 'scene-001');
    const sc = scene.load(sceneDir);

    const d1 = writeSceneShotDesign(root, {
      sceneId: 'scene-001',
      focusStart: { x: 0.201, y: 0.1, w: 0.004, h: 0.2 },
      referenceAssets: ['assets/ref.png'],
    });
    expect(formatShotDesignForPrompt(d1)).toContain('x=20.1%');
    expect(formatShotDesignForPrompt(d1)).toContain('w=0.4%');
    const hash1 = shotDesignDigest(sceneDir, 'scene-001');

    // Fine coordinate change changes digest
    writeSceneShotDesign(root, {
      sceneId: 'scene-001',
      focusStart: { x: 0.204, y: 0.1, w: 0.004, h: 0.2 },
      referenceAssets: ['assets/ref.png'],
    });
    const hash2 = shotDesignDigest(sceneDir, 'scene-001');
    expect(hash2).not.toBe(hash1);

    // Freeze materializes assets/ref.png into contestant's .onset-shot-refs/assets/ref.png
    const contestant = path.join(root, 'production', 'studio', 'auditions', 'a2', 'A');
    memory.freezeInput(sc, contestant);
    expect(fs.readFileSync(path.join(contestant, FrozenShotDesignRefsDir, 'assets', 'ref.png'), 'utf8')).toBe(
      'image-v1',
    );
    expect(resolveEffectiveShotDesign(contestant, 'scene-001')?.referenceAssets).toEqual([
      `${FrozenShotDesignRefsDir}/assets/ref.png`,
    ]);

    // Modifying live asset bytes changes live digest & audition inputDigest while frozen contestant stays on v1
    const digestBeforeEdit = audition.inputDigest(sc);
    fs.writeFileSync(path.join(root, 'assets', 'ref.png'), 'image-v2');
    expect(shotDesignDigest(sceneDir, 'scene-001')).not.toBe(hash2);
    expect(audition.inputDigest(sc)).not.toBe(digestBeforeEdit);
    expect(fs.readFileSync(path.join(contestant, FrozenShotDesignRefsDir, 'assets', 'ref.png'), 'utf8')).toBe(
      'image-v1',
    );
  });

  it('validates PNG sketch magic bytes, size cap, path traversal, prompt inclusion, and freeze/digest tracking', () => {
    const validPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const validPng2 = Buffer.concat([validPng, Buffer.from([0x00, 0x01])]);
    const validDataUrl = `data:image/png;base64,${validPng.toString('base64')}`;

    expect(decodeSketchDataUrl(validDataUrl).equals(validPng)).toBe(true);

    const fakeJpeg = `data:image/png;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]).toString('base64')}`;
    expect(() => decodeSketchDataUrl(fakeJpeg)).toThrow(ShotDesignValidationError);
    expect(() => decodeSketchDataUrl('data:image/jpeg;base64,AAAA')).toThrow(ShotDesignValidationError);
    const oversized = Buffer.concat([validPng.subarray(0, 8), Buffer.alloc(MaxSketchBytes + 1)]);
    expect(() => decodeSketchDataUrl(`data:image/png;base64,${oversized.toString('base64')}`)).toThrow(/超限/);

    for (const badPath of [
      '../outside.png',
      '/etc/passwd.png',
      'assets/sketch.png',
      'production/shot-sketches/nested/a.png',
      'production/shot-sketches/a.jpg',
      'production/shot-sketches/.hidden.png',
    ]) {
      expect(() => validateSketchPath(badPath), badPath).toThrow(ShotDesignValidationError);
      expect(() => validateShotDesign({ sceneId: 'scene-001', sketchPath: badPath }), badPath).toThrow(
        ShotDesignValidationError,
      );
    }

    const root = makeProject({
      'onset.conf': 'CANVAS=landscape-16x9\n',
      'frame.md': '---\ncanvas:\n  width_px: 1920\n  height_px: 1080\n  fps: 30\n---\n',
      'scenes/scene-001/scene.json': JSON.stringify({
        id: 'scene-001',
        duration_seconds: 4,
        output: 'scene-001.mp4',
        transcript: 'transcription.srt',
        text: '草图测试',
      }),
      'scenes/scene-001/transcription.srt': '1\n00:00:00,000 --> 00:00:04,000\n草图测试\n',
    });
    const sceneDir = path.join(root, 'scenes', 'scene-001');
    const sc = scene.load(sceneDir);

    const saved = saveSceneSketch(root, 'scene-001', validPng);
    expect(saved.sketchPath).toBe('production/shot-sketches/scene-001.png');
    expect(fs.existsSync(path.join(root, saved.sketchPath))).toBe(true);
    const prompt = formatShotDesignForPrompt(saved.design);
    expect(prompt).toContain('production/shot-sketches/scene-001.png');
    expect(prompt).toContain('手绘构图草图');
    expect(formatShotDesignCliCommand(saved.design)).toContain('--sketch production/shot-sketches/scene-001.png');

    const digestV1 = shotDesignDigest(sceneDir, 'scene-001');
    const contestant = path.join(root, 'production', 'studio', 'auditions', 'a3', 'A');
    memory.freezeInput(sc, contestant);
    expect(
      fs.existsSync(path.join(contestant, FrozenShotDesignRefsDir, 'production', 'shot-sketches', 'scene-001.png')),
    ).toBe(true);
    expect(resolveEffectiveShotDesign(contestant, 'scene-001')?.sketchPath).toBe(
      `${FrozenShotDesignRefsDir}/production/shot-sketches/scene-001.png`,
    );

    saveSceneSketch(root, 'scene-001', validPng2);
    expect(shotDesignDigest(sceneDir, 'scene-001')).not.toBe(digestV1);

    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'assets', 'user-rough.png'), validPng);
    expect(stageSceneSketchFile(root, 'scene-001', 'assets/user-rough.png')).toBe(
      'production/shot-sketches/scene-001.png',
    );
    expect(() => stageSceneSketchFile(root, 'scene-001', '../escape.png')).toThrow(ShotDesignValidationError);

    const delRes = deleteSceneSketch(root, 'scene-001');
    expect(delRes.removed).toBe(true);
    expect(delRes.design?.sketchPath).toBeUndefined();
    expect(fs.existsSync(path.join(root, 'production', 'shot-sketches', 'scene-001.png'))).toBe(false);
  });

  it('prevents sketch filename collisions, preserves prior PNG on validation failure, and guards shared/corrupt deletes', () => {
    const names = new Set([
      safeSketchFileName('scene-001'),
      safeSketchFileName('scene 001'),
      safeSketchFileName('scene_001'),
      safeSketchFileName('h_scene-001'),
      safeSketchFileName('镜头一'),
      safeSketchFileName('镜头二'),
    ]);
    expect(names.size).toBe(6);

    const validPngA = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const validPngB = Buffer.concat([validPngA, Buffer.from([0xde, 0xad, 0xbe, 0xef])]);
    const root = makeProject({
      'onset.conf': 'CANVAS=landscape-16x9\n',
    });
    fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(root, 'assets', 'a.png'), validPngA);
    fs.writeFileSync(path.join(root, 'assets', 'b.png'), validPngB);

    writeSceneShotDesignWithSketch(root, { sceneId: 'scene-001', cameraMove: 'push-in' }, 'assets/a.png');
    const sketchAbs = path.join(root, 'production', 'shot-sketches', 'scene-001.png');
    expect(fs.readFileSync(sketchAbs).equals(validPngA)).toBe(true);

    expect(() =>
      writeSceneShotDesignWithSketch(root, { sceneId: 'scene-001', cameraMove: 'not-a-move' as never }, 'assets/b.png'),
    ).toThrow(ShotDesignValidationError);
    expect(fs.readFileSync(sketchAbs).equals(validPngA)).toBe(true);

    const designsFile = path.join(root, ShotDesignsRelPath);
    const raw = JSON.parse(fs.readFileSync(designsFile, 'utf8')) as { schema: 1; scenes: Record<string, unknown> };
    raw.scenes['scene-001'] = {
      sceneId: 'scene-001',
      subject: 'corrupt-subject-value',
      sketchPath: 'production/shot-sketches/scene-001.png',
    };
    raw.scenes['scene-002'] = {
      sceneId: 'scene-002',
      sketchPath: 'production/shot-sketches/scene-001.png',
    };
    fs.writeFileSync(designsFile, JSON.stringify(raw, null, 2));

    const delCorrupt = deleteSceneSketch(root, 'scene-001');
    expect(delCorrupt.removed).toBe(true);
    expect(fs.existsSync(sketchAbs)).toBe(true);
    const afterRaw = JSON.parse(fs.readFileSync(designsFile, 'utf8')) as {
      scenes: Record<string, Record<string, unknown>>;
    };
    expect(afterRaw.scenes['scene-001']?.sketchPath).toBeUndefined();
  });
});
