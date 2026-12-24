import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClonePlan } from './clone_plan';
import { parseClonePlan } from './clone_schema';
import { probeVideo } from './probe';
import { parseSrt } from './srt_anchor';
import { hasFfmpeg, multiShotVideo, tempDir } from './testutil';

const root = tempDir();
const reference = path.join(root, 'reference.mp4');
const probeDir = path.join(root, 'probe');

beforeAll(async () => {
  if (!hasFfmpeg) return;
  multiShotVideo(reference);
  await probeVideo(reference, { outDir: probeDir, maxShots: 6 });
}, 90_000);

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('SRT word anchors', () => {
  it('interpolates word boundaries inside cues and rejects reversed cues', () => {
    const parsed = parseSrt('1\n00:00:00,000 --> 00:00:02,000\nalpha beta gamma\n');
    expect(parsed.anchors).toHaveLength(4);
    expect(parsed.anchors[0]).toBe(0);
    expect(parsed.anchors.at(-1)).toBe(2);
    expect(parsed.anchors[1]!).toBeGreaterThan(0);
    expect(parsed.anchors[2]!).toBeLessThan(2);
    expect(parsed.durationSec).toBe(2);
    expect(() => parseSrt('1\n00:00:02,000 --> 00:00:01,000\nbad\n')).toThrow('结束时间');
  });
});

describe.skipIf(!hasFfmpeg)('clone plan real reference workflow', () => {
  it('writes deterministic schema-valid clone-plan.json and CLONE.md without source assets', async () => {
    const outDir = path.join(root, 'clone');
    const first = await createClonePlan(probeDir, { outDir });
    expect(first.plan.schemaVersion).toBe(1);
    expect(first.plan.mode).toBe('clone');
    expect(first.plan.source_assets_copied).toBe(false);
    expect(first.plan.canvas.totalDurationSec).toBe(3);
    expect(first.plan.shots).toHaveLength(3);
    expect(first.plan.shots.map((shot) => shot.startSec)).toEqual([0, 1, 2]);
    expect(first.plan.shots.every((shot) => shot.anchorType === 'frame')).toBe(true);
    expect(first.plan.onsetSceneSkeletons[0]).toMatchObject({
      id: 'mimic-001',
      duration_seconds: 1,
      output: 'out.mp4',
    });
    expect(parseClonePlan(JSON.parse(fs.readFileSync(first.clonePlanPath, 'utf8')))).toEqual(first.plan);
    const markdown = fs.readFileSync(first.cloneMDPath, 'utf8');
    expect(markdown).toContain('Anti-Cheesy Transition Contract');
    expect(markdown).toContain('onset mimic diff');
    expect(fs.readdirSync(outDir).filter((file) => /\.(mp4|png)$/i.test(file))).toEqual([]);

    const second = await createClonePlan(path.join(probeDir, 'style-dna.json'), { outDir });
    expect(second.plan).toEqual(first.plan);
    expect(fs.readFileSync(first.clonePlanPath, 'utf8')).toBe(fs.readFileSync(second.clonePlanPath, 'utf8'));
    const direct = await createClonePlan(reference, { outDir: path.join(root, 'direct-clone') });
    expect(direct.plan).toEqual(first.plan);
  }, 60_000);

  it('anchors remix shots to SRT cues and applies a WCAG-checked Brand Kit', async () => {
    const script = path.join(root, 'script.md');
    const srt = path.join(root, 'voice.srt');
    fs.writeFileSync(script, 'A new topic\nwith clean-room graphics\nand a new ending\n');
    fs.writeFileSync(
      srt,
      [
        '1\n00:00:00,000 --> 00:00:01,500\nAlpha one\n',
        '2\n00:00:01,500 --> 00:00:03,000\nBeta two\n',
        '3\n00:00:03,000 --> 00:00:04,500\nGamma three\n',
      ].join('\n'),
    );
    const result = await createClonePlan(probeDir, {
      mode: 'remix',
      scriptFile: script,
      srtPath: srt,
      brandKit: {
        background: '#f8f9fa',
        primary: '#1255cc',
        accent: '#cc4400',
        ink: '#f8f9fa',
        brandName: 'Clean Room',
        font: 'Local Sans',
      },
      outDir: path.join(root, 'remix'),
    });
    expect(result.plan.mode).toBe('remix');
    expect(result.plan.canvas.totalDurationSec).toBe(4.5);
    expect(result.plan.shots.map((shot) => shot.startSec)).toEqual([0, 1.5, 3]);
    expect(result.plan.shots.map((shot) => shot.srtCueRange)).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    expect(result.plan.shots.map((shot) => shot.narrationText)).toEqual(['Alpha one', 'Beta two', 'Gamma three']);
    expect(result.plan.shots.every((shot) => shot.anchorType === 'srt_cue')).toBe(true);
    expect(result.plan.palette.background).toBe('#f8f9fa');
    expect(result.plan.palette.ink).toBe('#000000');
    expect(result.plan.wcagContrast).toMatchObject({ passed: true, adjusted: true });
    expect(result.plan.brandKit).toEqual({ name: 'Clean Room', font: 'Local Sans' });
    expect(result.plan.timing).toMatchObject({ source: 'voice.srt', wordAnchored: true, cadenceScale: 1.5 });
    expect(fs.readFileSync(result.cloneMDPath, 'utf8')).toContain('Word-anchored voice.srt');
  }, 60_000);

  it('rejects clone Brand Kits and invalid colors before creating output', async () => {
    const outDir = path.join(root, 'invalid');
    await expect(createClonePlan(probeDir, { outDir, brandKit: { primary: '#ffffff' } })).rejects.toThrow(
      '仅用于 remix',
    );
    await expect(
      createClonePlan(probeDir, { mode: 'remix', outDir, brandKit: { primary: 'url(evil)' } }),
    ).rejects.toThrow('#rrggbb');
    expect(fs.existsSync(outDir)).toBe(false);
  });
});
