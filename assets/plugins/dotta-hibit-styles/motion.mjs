/* Original clean-room hi-bit motion kit. No upstream code or assets; deterministic time only. */
const TAU = Math.PI * 2;
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => { const t = clamp01(x); return t * t * (3 - 2 * t); };

function material(THREE, color, roughness = 0.65, metalness = 0.05) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness, flatShading: true });
}
function mesh(THREE, geometry, mat, parent, position = [0, 0, 0]) {
  const item = new THREE.Mesh(geometry, mat);
  item.position.set(...position);
  item.castShadow = true;
  item.receiveShadow = true;
  parent.add(item);
  return item;
}
function box(THREE, parent, mat, size, position) {
  return mesh(THREE, new THREE.BoxGeometry(...size), mat, parent, position);
}
function cylinder(THREE, parent, mat, radius, depth, position, sides = 12) {
  return mesh(THREE, new THREE.CylinderGeometry(radius, radius, depth, sides), mat, parent, position);
}
function outline(THREE, target, color = '#17212b') {
  const lines = new THREE.LineSegments(
    new THREE.EdgesGeometry(target.geometry, 24),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7 }),
  );
  target.add(lines);
  return lines;
}
function stepped(value, steps) { return Math.floor(value * steps) / steps; }

function mechanical(THREE, root) {
  const ink = material(THREE, '#17212b', 0.55, 0.5);
  const cream = material(THREE, '#e8e0cf', 0.5, 0.25);
  const orange = material(THREE, '#e56f3d', 0.52, 0.18);
  const base = box(THREE, root, ink, [4.8, 0.35, 3.4], [0, -1.5, 0]);
  outline(THREE, base);
  const body = box(THREE, root, cream, [2.5, 2.6, 1.8], [0, 0, 0]);
  outline(THREE, body);
  const head = box(THREE, root, orange, [2.1, 1.25, 1.65], [0, 2.0, 0]);
  outline(THREE, head);
  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(side * 1.65, 0.65, 0);
    root.add(arm);
    const limb = box(THREE, arm, ink, [0.45, 2.0, 0.55], [0, -0.75, 0]);
    outline(THREE, limb);
    arm.name = side < 0 ? 'arm-left' : 'arm-right';
    cylinder(THREE, root, orange, 0.35, 0.5, [side * 0.65, 2.0, 0.9], 8).rotation.x = Math.PI / 2;
  }
  for (const x of [-0.65, 0.65]) box(THREE, root, ink, [0.65, 1.0, 0.8], [x, -1.7, 0]);
  return (time) => {
    const tick = stepped(time, 12);
    root.rotation.y = -0.3 + Math.sin(tick * 0.7) * 0.13;
    head.rotation.y = Math.sin(tick * 1.4) * 0.09;
    for (const child of root.children) {
      if (child.name === 'arm-left') child.rotation.z = -0.15 + Math.sin(tick * 2) * 0.18;
      if (child.name === 'arm-right') child.rotation.z = 0.15 - Math.sin(tick * 2) * 0.18;
    }
  };
}

function disassembly(THREE, root) {
  const dark = material(THREE, '#26354a', 0.7);
  const paper = material(THREE, '#f3dfb5', 0.8);
  const coral = material(THREE, '#ee7965', 0.7);
  const teal = material(THREE, '#5bb4ad', 0.7);
  const parts = [];
  const specs = [
    [[3.6, 0.45, 2.8], [0, -1.25, 0], dark],
    [[2.5, 1.7, 1.8], [0, 0, 0], paper],
    [[1.3, 1.3, 1.3], [0, 1.65, 0], coral],
    [[0.5, 2.4, 0.5], [-1.75, 0, 0], teal],
    [[0.5, 2.4, 0.5], [1.75, 0, 0], teal],
  ];
  specs.forEach(([size, position, mat], index) => {
    const part = box(THREE, root, mat, size, position);
    outline(THREE, part);
    part.userData.home = part.position.clone();
    part.userData.direction = new THREE.Vector3((index - 2) * 0.45, index * 0.35, index % 2 ? 0.6 : -0.4);
    parts.push(part);
  });
  const ring = mesh(THREE, new THREE.TorusGeometry(2.8, 0.035, 5, 48), dark, root, [0, 0, -1]);
  ring.rotation.x = Math.PI / 2;
  return (time) => {
    const phase = (time % 6) / 6;
    const amount = smooth(phase < 0.5 ? phase * 2 : (1 - phase) * 2);
    parts.forEach((part, index) => {
      part.position.copy(part.userData.home).addScaledVector(part.userData.direction, amount);
      part.rotation.y = (index - 2) * amount * 0.12;
    });
    root.rotation.y = -0.45 + stepped(time, 12) * 0.08;
    ring.rotation.z = stepped(time, 12) * 0.18;
  };
}

function lowpoly(THREE, root) {
  const yellow = material(THREE, '#f0bf58', 0.9);
  const blue = material(THREE, '#497b96', 0.85);
  const red = material(THREE, '#c95f50', 0.85);
  const green = material(THREE, '#668b68', 0.9);
  const base = cylinder(THREE, root, green, 3.2, 0.4, [0, -1.4, 0], 7);
  outline(THREE, base, '#314b45');
  const prop = new THREE.Group();
  root.add(prop);
  const body = mesh(THREE, new THREE.DodecahedronGeometry(1.45, 0), yellow, prop, [0, 0.3, 0]);
  outline(THREE, body);
  const cap = mesh(THREE, new THREE.ConeGeometry(1.1, 1.3, 6), red, prop, [0, 1.85, 0]);
  outline(THREE, cap);
  for (const side of [-1, 1]) {
    const wing = mesh(THREE, new THREE.ConeGeometry(0.65, 1.8, 4), blue, prop, [side * 1.55, 0.2, 0]);
    wing.rotation.z = side * -Math.PI / 2;
    outline(THREE, wing);
  }
  for (let i = 0; i < 7; i++) {
    const rock = mesh(THREE, new THREE.IcosahedronGeometry(0.22 + (i % 3) * 0.08, 0), i % 2 ? blue : red, root);
    rock.position.set(Math.cos(i * TAU / 7) * 2.5, -1.0, Math.sin(i * TAU / 7) * 2.1);
  }
  return (time) => {
    const tick = stepped(time, 12);
    prop.position.y = Math.sin(tick * TAU / 3) * 0.18;
    prop.rotation.y = tick * 0.3;
    body.rotation.x = Math.sin(tick * 0.5) * 0.04;
  };
}

/** Create one of three styles. tick(timeSeconds) is pure and safe for frame seeking. */
export function createHibitStyle(THREE, scene, style = 'hibit-mechanical-pixel') {
  if (!THREE || !scene) throw new Error('createHibitStyle 需要 THREE 与 scene');
  const root = new THREE.Group();
  root.name = style;
  scene.add(root);
  const builders = { 'hibit-mechanical-pixel': mechanical, 'hibit-disassembly-cel': disassembly, 'hibit-lowpoly-prop': lowpoly };
  const build = builders[style];
  if (!build) { scene.remove(root); throw new Error(`未知 hi-bit 风格：${style}`); }
  const tick = build(THREE, root);
  return {
    root,
    tick(timeSeconds) { if (Number.isFinite(timeSeconds)) tick(Math.max(0, timeSeconds)); },
    dispose() {
      scene.remove(root);
      const geometries = new Set(); const materials = new Set();
      root.traverse((item) => {
        if (item.geometry) geometries.add(item.geometry);
        if (item.material) (Array.isArray(item.material) ? item.material : [item.material]).forEach((mat) => materials.add(mat));
      });
      geometries.forEach((item) => item.dispose()); materials.forEach((item) => item.dispose());
    },
  };
}
