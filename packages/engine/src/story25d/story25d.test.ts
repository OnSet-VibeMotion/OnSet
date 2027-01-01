import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { preflightHyperFramesScene } from '../hyperframes/preflight';
import { sampleCharacterPose } from './joint-track';
import { bakeStory25d, compileStory25d, validateStory25dBundle } from './stage-compiler';
import { parseStory25d, validateStory25d } from './types';

const document = {
  schemaVersion: 1,
  fps: 10,
  duration: 1,
  width: 640,
  height: 360,
  camera: [
    { t: 0, x: 0, y: 0 },
    { t: 1, x: 100, y: 0 },
  ],
  characters: [
    {
      id: 'hero',
      origin: [320, 260],
      gestures: [{ name: 'wave', t: 0.1, duration: 0.4 }],
      gaze: [{ t: 0, duration: 1, target: { x: 600, y: 40 } }],
      posture: [{ t: 0, name: 'crouch' }],
    },
  ],
  layers: [
    { id: 'sky', depth: 0.2, parallax: 1, color: '#8fb8d6' },
    { id: 'ground', depth: 1, parallax: 1, color: '#6e8b74' },
  ],
  audio: [
    { track: 'foley', t: 0.2, duration: 0.3, label: 'step' },
    { track: 'foley', t: 0.6, duration: 0.2, label: 'cloth' },
    { track: 'ambience', t: 0, duration: 1, label: 'room' },
  ],
};

describe('story25d joint tracks', () => {
  it('applies crouch, wave, and gaze without a GPU mesh', () => {
    const parsed = parseStory25d(document);
    const canvas = { width: 640, height: 360 };
    // t=0.15 is mid-rise of the 4-cycle wave (u=0.125). t=0.3 is a sine zero, so the wrist x would match.
    const crouched = sampleCharacterPose(parsed.characters[0]!, 0.15, canvas);
    const standing = sampleCharacterPose(
      { ...parsed.characters[0]!, posture: [{ t: 0, name: 'stand' }], gestures: [], gaze: [] },
      0.15,
      canvas,
    );
    expect(crouched.pelvis!.y).toBeGreaterThan(standing.pelvis!.y);
    expect(crouched.wristR!.x).not.toBeCloseTo(standing.wristR!.x, 3);
    expect(crouched.eyeL!.x).toBeGreaterThan(standing.eyeL!.x);
    const frames = bakeStory25d(parsed);
    const mid = frames[5]!;
    expect(mid.t).toBeCloseTo(0.5, 6);
    expect(mid.layers.find((layer) => layer.id === 'ground')!.x).toBeCloseTo(-50, 4);
    expect(mid.layers.find((layer) => layer.id === 'sky')!.x).toBeCloseTo(-10, 4);
  });
});

describe('story25d bundle', () => {
  it('writes a deterministic HyperFrames canvas bundle and optional bone JSON', () => {
    const left = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-story25d-a-'));
    const right = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-story25d-b-'));
    const first = compileStory25d(document, { outDir: left, blenderBones: true });
    const second = compileStory25d(document, { outDir: right, blenderBones: true });
    expect(fs.readFileSync(first.htmlPath, 'utf8')).toBe(fs.readFileSync(second.htmlPath, 'utf8'));
    const html = fs.readFileSync(first.htmlPath, 'utf8');
    expect(html).toContain('data-composition-id="story25d"');
    expect(html).not.toContain('webgl');
    const preflight = preflightHyperFramesScene(left);
    expect(preflight.ok, JSON.stringify(preflight.errors)).toBe(true);
    const audio = JSON.parse(fs.readFileSync(first.audioPath, 'utf8')) as {
      tracks: { foley: unknown[]; ambience: unknown[] };
    };
    expect(audio.tracks.foley).toHaveLength(2);
    expect(audio.tracks.ambience).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(first.blenderPath!, 'utf8')).kind).toBe('onset-story25d-bones');
    expect(validateStory25dBundle(left).ok).toBe(true);
    expect(first.frameCount).toBe(10);
  });

  it('rejects a document that cannot be compiled', () => {
    const result = validateStory25d({ ...document, fps: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toContain('fps');
  });
});
