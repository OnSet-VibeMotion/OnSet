/**
 * Compile a story document into a deterministic Canvas2D HyperFrames bundle.
 * No GPU, no network, no clock, and no Math.random.
 * Inspired by Clara-Vale-Studio/2.5d-story-animation (Apache-2.0). No upstream source was copied.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshal, marshalIndent } from '../gojson';
import { layerShift, round6, StoryBonePairs, sampleCamera, sampleCharacterPose } from './joint-track';
import { parseStory25d, type Story25dDocument, type StoryAudioCue } from './types';

export interface Story25dFrame {
  t: number;
  camera: { x: number; y: number };
  layers: Array<{ id: string; color: string; depth: number; x: number; y: number; src?: string }>;
  characters: Array<{ id: string; joints: ReturnType<typeof sampleCharacterPose> }>;
}

export interface Story25dCompileResult {
  outDir: string;
  htmlPath: string;
  scenePath: string;
  jointsPath: string;
  audioPath: string;
  blenderPath?: string;
  frameCount: number;
  audioTracks: string[];
}

function groupAudio(cues: readonly StoryAudioCue[]): Record<string, StoryAudioCue[]> {
  const tracks: Record<string, StoryAudioCue[]> = {};
  const ordered = [...cues].sort((a, b) => a.t - b.t || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  for (const cue of ordered) (tracks[cue.track] ??= []).push(cue);
  return tracks;
}

export function bakeStory25d(document: Story25dDocument): Story25dFrame[] {
  const count = Math.max(1, Math.round(document.duration * document.fps));
  const canvas = { width: document.width, height: document.height };
  const frames: Story25dFrame[] = [];
  for (let index = 0; index < count; index++) {
    const t = round6(index / document.fps);
    const camera = sampleCamera(document.camera, t);
    frames.push({
      t,
      camera: { x: round6(camera.x), y: round6(camera.y) },
      layers: document.layers.map((layer) => {
        const shift = layerShift(layer.depth, layer.parallax, camera);
        return {
          id: layer.id,
          color: layer.color,
          depth: layer.depth,
          x: shift.x,
          y: shift.y,
          ...(layer.src ? { src: layer.src } : {}),
        };
      }),
      characters: document.characters.map((character) => ({
        id: character.id,
        joints: sampleCharacterPose(character, t, canvas),
      })),
    });
  }
  return frames;
}

function sceneHtml(document: Story25dDocument, frames: readonly Story25dFrame[]): string {
  const payload = {
    id: 'story25d',
    fps: document.fps,
    duration: document.duration,
    width: document.width,
    height: document.height,
    bones: StoryBonePairs,
    frames,
  };
  const data = marshal(payload);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<style>
  html, body { margin: 0; background: #121418; }
  #story25d { position: relative; overflow: hidden; width: ${document.width}px; height: ${document.height}px; }
  canvas { display: block; width: ${document.width}px; height: ${document.height}px; }
</style>
</head>
<body>
<div id="story25d" data-composition-id="story25d" data-start="0" data-duration="${document.duration}" data-width="${document.width}" data-height="${document.height}" style="position: relative; overflow: hidden">
<canvas id="stage" width="${document.width}" height="${document.height}"></canvas>
</div>
<script>
(() => {
  const PAYLOAD = ${data};
  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d');
  function paint(time) {
    const frames = PAYLOAD.frames;
    let index = Math.round(Number(time) * PAYLOAD.fps);
    if (index < 0) index = 0;
    if (index >= frames.length) index = frames.length - 1;
    const frame = frames[index];
    ctx.clearRect(0, 0, PAYLOAD.width, PAYLOAD.height);
    ctx.fillStyle = '#121418';
    ctx.fillRect(0, 0, PAYLOAD.width, PAYLOAD.height);
    for (const layer of frame.layers) {
      ctx.fillStyle = layer.color;
      ctx.fillRect(layer.x, layer.y, PAYLOAD.width, PAYLOAD.height);
    }
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#f4efe6';
    ctx.fillStyle = '#f7f1e6';
    for (const character of frame.characters) {
      for (const pair of PAYLOAD.bones) {
        const a = character.joints[pair[0]];
        const b = character.joints[pair[1]];
        if (!a || !b) continue;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      const names = Object.keys(character.joints);
      for (const name of names) {
        const joint = character.joints[name];
        ctx.beginPath();
        ctx.arc(joint.x, joint.y, 3 + joint.z * 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  window.__timelines = window.__timelines || {};
  window.__timelines[PAYLOAD.id] = { seek: function (time) { paint(time); } };
  window.addEventListener('hf-seek', function (event) {
    const detail = event && event.detail ? event.detail : {};
    paint(typeof detail.time === 'number' ? detail.time : 0);
  });
  paint(0);
})();
</script>
</body>
</html>
`;
}

/** Write the bundle. The same document always produces the same bytes. */
export function compileStory25d(
  value: unknown,
  options: { outDir: string; blenderBones?: boolean },
): Story25dCompileResult {
  const document = parseStory25d(value);
  const frames = bakeStory25d(document);
  const audioTracks = groupAudio(document.audio);
  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const htmlPath = path.join(outDir, 'index.html');
  const scenePath = path.join(outDir, 'scene.json');
  const jointsPath = path.join(outDir, 'joint-tracks.json');
  const audioPath = path.join(outDir, 'audio-cues.json');
  atomicWrite(htmlPath, sceneHtml(document, frames));
  atomicWrite(
    scenePath,
    `${marshalIndent({
      schemaVersion: 1,
      kind: 'onset-story25d-scene',
      fps: document.fps,
      durationSeconds: document.duration,
      width: document.width,
      height: document.height,
      entry: 'index.html',
      zeroGpu: true,
      renderer: 'canvas2d',
      characters: document.characters.map((character) => character.id),
      layers: document.layers.map((layer) => layer.id),
      audioTracks: Object.keys(audioTracks).sort(),
    })}\n`,
  );
  atomicWrite(
    jointsPath,
    `${marshalIndent({
      kind: 'onset-story25d-joints',
      fps: document.fps,
      frames: frames.map((frame) => ({ t: frame.t, characters: frame.characters })),
    })}\n`,
  );
  atomicWrite(audioPath, `${marshalIndent({ kind: 'onset-story25d-audio', tracks: audioTracks })}\n`);
  let blenderPath: string | undefined;
  if (options.blenderBones) {
    blenderPath = path.join(outDir, 'blender-bones.json');
    atomicWrite(
      blenderPath,
      `${marshalIndent({
        kind: 'onset-story25d-bones',
        fps: document.fps,
        duration: document.duration,
        characters: document.characters.map((character) => ({
          id: character.id,
          frames: frames.map((frame) => ({
            t: frame.t,
            joints: frame.characters.find((item) => item.id === character.id)?.joints ?? {},
          })),
        })),
      })}\n`,
    );
  }
  return {
    outDir,
    htmlPath,
    scenePath,
    jointsPath,
    audioPath,
    ...(blenderPath ? { blenderPath } : {}),
    frameCount: frames.length,
    audioTracks: Object.keys(audioTracks).sort(),
  };
}

export function validateStory25dBundle(dir: string): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const read = (name: string): unknown => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      errors.push(`缺少 ${name}`);
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    } catch (error) {
      errors.push(`${name} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };
  const scene = read('scene.json') as { kind?: string; durationSeconds?: number; entry?: string } | null;
  const joints = read('joint-tracks.json') as { kind?: string } | null;
  const audio = read('audio-cues.json') as { kind?: string } | null;
  const htmlFile = path.join(dir, 'index.html');
  if (!fs.existsSync(htmlFile)) errors.push('缺少 index.html');
  else {
    const html = fs.readFileSync(htmlFile, 'utf8');
    for (const token of ['data-composition-id="story25d"', 'data-duration=', '__timelines', 'hf-seek', '<canvas']) {
      if (!html.includes(token)) errors.push(`index.html 缺少 ${token}`);
    }
    if (scene?.durationSeconds !== undefined && !html.includes(`data-duration="${scene.durationSeconds}"`)) {
      errors.push('index.html 的 data-duration 与 scene.json 不一致');
    }
  }
  if (scene && scene.kind !== 'onset-story25d-scene') errors.push('scene.json kind 不正确');
  if (joints && joints.kind !== 'onset-story25d-joints') errors.push('joint-tracks.json kind 不正确');
  if (audio && audio.kind !== 'onset-story25d-audio') errors.push('audio-cues.json kind 不正确');
  return { ok: errors.length === 0, errors };
}
