import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';

const root = path.join(assetsBase(), 'assets', 'plugins', 'dotta-hibit-styles');
const files = [
  'onset-station.json',
  'README.md',
  'LICENSE',
  'ATTRIBUTION.md',
  'THIRD_PARTY_NOTICES.md',
  'motion.mjs',
  'templates/template-mechanical-pixel.html',
  'templates/template-disassembly-cel.html',
  'templates/template-lowpoly-prop.html',
  'posters/hibit-mechanical-pixel.svg',
  'posters/hibit-disassembly-cel.svg',
  'posters/hibit-lowpoly-prop.svg',
];

describe('dotta hi-bit clean-room built-in assets', () => {
  it('ships three complete offline styles and license notices', () => {
    for (const relative of files) expect(fs.statSync(path.join(root, relative)).size).toBeGreaterThan(20);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'onset-station.json'), 'utf8'));
    expect(manifest).toMatchObject({ id: 'dotta-hibit-styles', version: '1' });
    expect(fs.readFileSync(path.join(root, 'ATTRIBUTION.md'), 'utf8')).toContain(
      '723a16424dc9f146b3f53aeacc255a2e074b400f',
    );
    expect(fs.readFileSync(path.join(root, 'LICENSE'), 'utf8')).toContain('MIT License');
  });

  it('contains no network, random, wall-clock, or duplicate Three.js runtime', () => {
    for (const relative of files.filter((name) => /\.(?:html|mjs|svg)$/.test(name))) {
      const text = fs.readFileSync(path.join(root, relative), 'utf8');
      expect(text.replaceAll('http://www.w3.org/2000/svg', ''), relative).not.toMatch(/https?:\/\//);
      expect(text, relative).not.toContain('Math.random');
      expect(text, relative).not.toContain('Date.now');
      expect(text, relative).not.toContain('requestAnimationFrame');
    }
    const motion = fs.readFileSync(path.join(root, 'motion.mjs'), 'utf8');
    expect(motion).not.toMatch(/^\s*import\s/m);
    expect(fs.existsSync(path.join(root, 'node_modules'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'vendor'))).toBe(false);
  });

  it('documents scene-local assembly and lights every standard-material template', () => {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    for (const required of ['motion.mjs', 'vendor/three', 'vendor/onset-fx', 'onset-scene.js', 'scene-kit.js'])
      expect(readme).toContain(required);
    for (const relative of files.filter((name) => name.endsWith('.html'))) {
      const template = fs.readFileSync(path.join(root, relative), 'utf8');
      expect(template, relative).toContain("from './motion.mjs'");
      expect(template.match(/new THREE\.DirectionalLight/g), relative).toHaveLength(2);
      expect(template, relative).toContain('new THREE.HemisphereLight');
      expect(template, relative).toContain('stage.scene.add(ambient, key, fill)');
    }
  });

  it('builds and deterministically seeks all styles with the shared Three.js runtime', async () => {
    const threeURL = pathToFileURL(path.join(assetsBase(), 'assets', 'runtime', 'three', 'three.module.js')).href;
    const THREE = await import(threeURL);
    const { createHibitStyle } = await import(pathToFileURL(path.join(root, 'motion.mjs')).href);
    for (const style of ['hibit-mechanical-pixel', 'hibit-disassembly-cel', 'hibit-lowpoly-prop']) {
      const scene = new THREE.Scene();
      const actor = createHibitStyle(THREE, scene, style);
      actor.tick(1.25);
      const first = actor.root.children.map((child: any) => child.matrix.toArray());
      actor.root.updateMatrixWorld(true);
      const matrix = actor.root.children.map((child: any) => child.matrix.toArray());
      actor.tick(4);
      actor.tick(1.25);
      actor.root.updateMatrixWorld(true);
      expect(actor.root.children.map((child: any) => child.matrix.toArray())).toEqual(matrix);
      expect(first.length).toBeGreaterThan(2);
      actor.dispose();
      expect(scene.children).toHaveLength(0);
    }
  });
});
