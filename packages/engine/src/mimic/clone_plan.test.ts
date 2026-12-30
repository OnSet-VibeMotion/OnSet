import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClonePlan } from './clone_plan';
import { parseClonePlan } from './clone_schema';
import { timeShots } from './clone_timing';
import { probeVideo, readStyleDNA } from './probe';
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
    expect(parsed.cues[0]?.words.map((word) => word.text)).toEqual(['alpha', 'beta', 'gamma']);
    expect(parsed.cues[0]?.words[0]).toMatchObject({ startSec: 0 });
    expect(parsed.cues[0]?.words.at(-1)).toMatchObject({ endSec: 2 });
    expect(() => parseSrt('1\n00:00:02,000 --> 00:00:01,000\nbad\n')).toThrow('结束时间');
  });

  it('uses the latest overlapping cue end and preserves non-ASCII whitespace', () => {
    const overlapping = parseSrt('1\n00:00:00,000 --> 00:00:10,000\nalpha\n\n2\n00:00:01,000 --> 00:00:02,000\nbeta\n');
    expect(overlapping.durationSec).toBe(10);
    expect(overlapping.anchors.at(-1)).toBe(10);
    const nbsp = parseSrt('1\n00:00:00,000 --> 00:00:02,000\nalpha\u00a0beta\n');
    expect(nbsp.cues[0]?.words.map((word) => word.text)).toEqual(['alpha\u00a0beta']);
    expect(nbsp.anchors).toEqual([0, 2]);
  });

  it('strips closed tags linearly and preserves unmatched angle brackets as text', () => {
    expect(parseSrt('1\n00:00:00,000 --> 00:00:01,000\n<b>alpha</b> beta\n').cues[0]?.text).toBe('alpha beta');
    const unmatched = '<'.repeat(64 * 1024);
    const parsed = parseSrt(`1\n00:00:00,000 --> 00:00:01,000\n${unmatched}\n`);
    expect(parsed.cues[0]?.text).toHaveLength(unmatched.length);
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
    expect(markdown).toContain('Narrative-Beat Visual Turn Contract (`cues.json`)');
    expect(markdown).toContain('linear shot progress bar');
    expect(markdown).toContain('onset mimic diff');
    const videoMd = fs.readFileSync(path.join(probeDir, 'VIDEO.md'), 'utf8');
    expect(videoMd).toContain('Narrative-beat visual turns (`cues.json`)');
    expect(videoMd).toContain('rigid linear progress bar');
    expect(fs.readdirSync(outDir).filter((file) => /\.(mp4|png)$/i.test(file))).toEqual([]);

    const firstJson = fs.readFileSync(first.clonePlanPath, 'utf8');
    const firstMarkdown = fs.readFileSync(first.cloneMDPath, 'utf8');
    const second = await createClonePlan(path.join(probeDir, 'style-dna.json'), { outDir });
    expect(second.plan).toEqual(first.plan);
    expect(fs.readFileSync(second.clonePlanPath, 'utf8')).toBe(firstJson);
    expect(fs.readFileSync(second.cloneMDPath, 'utf8')).toBe(firstMarkdown);
    const direct = await createClonePlan(reference, { outDir: path.join(root, 'direct-clone') });
    expect(direct.plan).toEqual(first.plan);
  }, 60_000);

  it('allows independent frame-time truncation and validates complete scene skeletons', async () => {
    const base = await createClonePlan(probeDir, { outDir: path.join(root, 'schema-base') });
    const fractional = structuredClone(base.plan);
    fractional.shots = fractional.shots.slice(0, 2);
    fractional.onsetSceneSkeletons = fractional.onsetSceneSkeletons.slice(0, 2);
    fractional.canvas.totalDurationSec = 2.133333;
    const times = [0, 1.066666, 2.133333];
    fractional.shots.forEach((shot, index) => {
      shot.startSec = times[index]!;
      shot.endSec = times[index + 1]!;
      shot.durationSec = 1.066666;
      const skeleton = fractional.onsetSceneSkeletons[index]!;
      skeleton.start_seconds = shot.startSec;
      skeleton.end_seconds = shot.endSec;
      skeleton.duration_seconds = shot.durationSec;
    });
    expect(() => parseClonePlan(fractional)).not.toThrow();
    const gap = structuredClone(fractional);
    gap.shots[1]!.startSec = 1.066676;
    expect(() => parseClonePlan(gap)).toThrow('时间轴不连续');

    const emptyText = structuredClone(base.plan);
    emptyText.onsetSceneSkeletons[0]!.text = '';
    expect(() => parseClonePlan(emptyText)).not.toThrow();
    const badEnd = structuredClone(base.plan);
    badEnd.onsetSceneSkeletons[0]!.end_seconds = -1;
    expect(() => parseClonePlan(badEnd)).toThrow('时间不一致');
    const missingText = structuredClone(base.plan);
    delete (missingText.onsetSceneSkeletons[0] as Partial<(typeof base.plan.onsetSceneSkeletons)[number]>).text;
    expect(() => parseClonePlan(missingText)).toThrow('.text');
    const badCanvas = structuredClone(base.plan);
    badCanvas.onsetSceneSkeletons[0]!.canvas = {} as (typeof base.plan.onsetSceneSkeletons)[number]['canvas'];
    expect(() => parseClonePlan(badCanvas)).toThrow('.canvas.width_px');
    const badDesign = structuredClone(base.plan);
    badDesign.onsetSceneSkeletons[0]!.design = {} as (typeof base.plan.onsetSceneSkeletons)[number]['design'];
    expect(() => parseClonePlan(badDesign)).toThrow('.design.palette');
  });

  it('allocates two script lines across four shots without duplicating either line', () => {
    const dna = readStyleDNA(probeDir);
    const four = {
      ...dna,
      shots: Array.from({ length: 4 }, (_, index) => ({ ...dna.shots[index % dna.shots.length]!, index })),
    };
    const timed = timeShots(four, 'remix', 'A\nB', undefined);
    expect(timed.map((shot) => shot.narrationText)).toEqual([undefined, 'A', undefined, 'B']);
    expect(timed.flatMap((shot) => shot.narrationText?.split(' ') ?? [])).toEqual(['A', 'B']);
  });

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

  it('allocates SRT words by interval and retains full text when a shot covers the cue', async () => {
    const srt = path.join(root, 'single-cue.srt');
    fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:03,000\none two six\n');
    const result = await createClonePlan(probeDir, {
      mode: 'remix',
      srtPath: srt,
      outDir: path.join(root, 'word-remix'),
    });
    expect(result.plan.shots.map((shot) => shot.narrationText)).toEqual(['one', 'two', 'six']);
    expect(result.plan.onsetSceneSkeletons.map((scene) => scene.text)).toEqual(['one', 'two', 'six']);
    const dna = readStyleDNA(probeDir);
    const full = timeShots({ ...dna, shots: [dna.shots[0]!] }, 'remix', '', parseSrt(fs.readFileSync(srt, 'utf8')));
    expect(full[0]?.narrationText).toBe('one two six');
  });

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
