/**
 * Clean-room long-stack smoke for ship funnels, factory chimneys and locomotives.
 * Absolute-time, seeded volume evaluation; no flame core, sparks, textures or wall-clock state.
 */
import * as THREE from 'three';
import { createFireFx } from './fire-fx.js';

export const stackKinds = Object.freeze(['coal', 'oil', 'steam']);

const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const vector = (value, fallback) => Array.isArray(value) && value.length >= 3
  ? value.slice(0, 3).map((entry, index) => finite(entry, fallback[index]))
  : [...fallback];

function normalizeKind(kind) {
  if (kind === 'warm-steam') return 'steam';
  return stackKinds.includes(kind) ? kind : 'coal';
}

/**
 * Create one or more oval-mouthed stacks. `object` follows the vehicle; wind is relative air speed.
 * The API mirrors FireyJS PR #3 while retaining OnSet's synchronous, dependency-free construction.
 */
export function createStackPlume(options = {}) {
  const kind = normalizeKind(options.kind);
  const seed = Math.floor(finite(options.seed, 1337)) >>> 0;
  const density = clamp(finite(options.density, 1), 0, 4);
  const life = clamp(finite(options.life, 45), 1, 180);
  const rise = clamp(finite(options.rise, 1), 0, 4);
  const wind = vector(options.wind, [11, 0, 1]);
  const source = Array.isArray(options.stacks) && options.stacks.length ? options.stacks : [{}];
  const group = new THREE.Group();
  group.name = `onset_stack_plume_${kind}`;
  group.position.set(...vector(options.position, [0, 0, 0]));
  let timeSeconds = 0;
  let currentDensity = density;
  const currentWind = [...wind];

  const rigs = source.map((stack, index) => {
    const width = clamp(Math.abs(finite(stack.width, 7.5)), 0.05, 100);
    const depth = clamp(Math.abs(finite(stack.depth, width * 0.8)), 0.05, 100);
    const height = clamp(Math.hypot(...currentWind) * life * 0.55 + rise * life, 20, 1000);
    const strength = clamp(finite(stack.strength, 1), 0, 4);
    const rig = createFireFx({
      variant: kind,
      seed: (seed + index * 101) >>> 0,
      intensity: currentDensity * strength,
      size: [width, height, depth],
      position: vector(stack.position, [0, 0, 0]),
      wind: currentWind,
      emberCount: 0,
      palette: options.tint != null ? [options.tint, options.tint, options.tint] : undefined,
    });
    rig.group.rotation.y = finite(stack.heading, 0);
    rig.group.userData.stack = { width, depth, height, strength, index };
    group.add(rig.group);
    return rig;
  });

  const getState = () => ({
    kind,
    seed,
    timeSeconds,
    density: currentDensity,
    wind: [...currentWind],
    stackCount: rigs.length,
  });

  const seek = (seconds = 0) => {
    timeSeconds = Math.max(0, finite(seconds, 0));
    for (const rig of rigs) rig.seek(timeSeconds);
    return getState();
  };

  const update = (seconds = 0, camera) => {
    const state = seek(seconds);
    if (camera?.getWorldPosition) {
      const cameraPosition = camera.getWorldPosition(new THREE.Vector3());
      const distances = rigs.map((rig, index) => ({
        rig,
        index,
        distance: rig.group.getWorldPosition(new THREE.Vector3()).distanceToSquared(cameraPosition),
      }));
      distances.sort((a, b) => b.distance - a.distance || a.index - b.index);
      for (const entry of distances) group.add(entry.rig.group);
    }
    return state;
  };

  const set = (next = {}) => {
    if (next.wind != null) currentWind.splice(0, 3, ...vector(next.wind, currentWind));
    if (next.density != null) currentDensity = clamp(finite(next.density, currentDensity), 0, 4);
    for (const rig of rigs) {
      const strength = rig.group.userData.stack.strength;
      rig.materials[0].uniforms.uIntensity.value = clamp(currentDensity * strength, 0, 4);
      rig.materials[0].uniforms.uWind.value.set(currentWind[0] * 0.035, currentWind[2] * 0.035);
      if (next.tint != null) {
        const tint = new THREE.Color(next.tint);
        rig.materials[0].uniforms.uEdge.value.copy(tint);
        rig.materials[0].uniforms.uBody.value.copy(tint);
        rig.materials[0].uniforms.uCore.value.copy(tint);
      }
    }
    return getState();
  };

  const dispose = () => {
    for (const rig of rigs) rig.dispose();
    group.clear();
  };

  seek(options.timeSeconds ?? 0);
  return {
    object: group,
    group,
    rigs,
    materials: rigs.map((rig) => rig.materials[0]),
    set,
    seek,
    update,
    reset: () => seek(0),
    getState,
    dispose,
  };
}
