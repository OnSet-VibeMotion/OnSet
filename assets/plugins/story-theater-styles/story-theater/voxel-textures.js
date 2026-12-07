/**
 * voxel-textures.js — 100% 程序化离线 16×16 像素方块图集生成器（纯 ESM，零外链、零 Math.random）。
 *
 * 所有像素纹理均由确定性 seeded PRNG 与像素算法即时合成，不含任何 Mojang / Minecraft 官方版权素材；
 * 采用 THREE.NearestFilter 锐利采样，杜绝镜头运动时的像素闪烁与纹理糊边。
 */

export const TILE_SIZE = 16;

/** 确定性 Mulberry32 PRNG，返回 [0, 1) 浮点序列。 */
export function createSeededRng(seed = 1337) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 二维整数网格确定性哈希，返回 [0, 1)。 */
export function hash2d(x, y, seed = 1337) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 解析 #RRGGBB 色值为 [r, g, b]。 */
export function hexToRgb(hex) {
  const clean = String(hex || '#888888').replace('#', '');
  const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean.padEnd(6, '0').slice(0, 6);
  const n = Number.parseInt(full, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

export function shadeRgb(rgb, factor) {
  return [clampByte(rgb[0] * factor), clampByte(rgb[1] * factor), clampByte(rgb[2] * factor)];
}

export function mixRgb(a, b, k) {
  const t = Math.max(0, Math.min(1, k));
  return [
    clampByte(a[0] + (b[0] - a[0]) * t),
    clampByte(a[1] + (b[1] - a[1]) * t),
    clampByte(a[2] + (b[2] - a[2]) * t),
  ];
}

/** 24 种故事剧场高频体素方块定义（含三面独立贴图、透光与自发光标记）。 */
export const BLOCK_DEFS = Object.freeze({
  grass: { top: 'grass_top', side: 'grass_side', bottom: 'dirt', opaque: true },
  dirt: { top: 'dirt', side: 'dirt', bottom: 'dirt', opaque: true },
  stone: { top: 'stone', side: 'stone', bottom: 'stone', opaque: true },
  cobblestone: { top: 'cobblestone', side: 'cobblestone', bottom: 'cobblestone', opaque: true },
  stone_brick: { top: 'stone_brick', side: 'stone_brick', bottom: 'stone_brick', opaque: true },
  oak_log: { top: 'oak_log_top', side: 'oak_log_side', bottom: 'oak_log_top', opaque: true },
  oak_plank: { top: 'oak_plank', side: 'oak_plank', bottom: 'oak_plank', opaque: true },
  dark_plank: { top: 'dark_plank', side: 'dark_plank', bottom: 'dark_plank', opaque: true },
  leaves: { top: 'leaves', side: 'leaves', bottom: 'leaves', opaque: true },
  water: { top: 'water', side: 'water', bottom: 'water', opaque: false, translucent: true, animated: true },
  glass: { top: 'glass', side: 'glass', bottom: 'glass', opaque: false, translucent: true },
  bookshelf: { top: 'oak_plank', side: 'bookshelf_side', bottom: 'oak_plank', opaque: true },
  brick: { top: 'brick', side: 'brick', bottom: 'brick', opaque: true },
  snow: { top: 'snow', side: 'snow', bottom: 'snow', opaque: true },
  snow_grass: { top: 'snow', side: 'snow_side', bottom: 'dirt', opaque: true },
  sand: { top: 'sand', side: 'sand', bottom: 'sand', opaque: true },
  crate: { top: 'crate', side: 'crate', bottom: 'crate', opaque: true },
  campfire: { top: 'campfire_top', side: 'campfire_side', bottom: 'dark_plank', opaque: true, emissive: true },
  torch_glow: { top: 'lantern_top', side: 'lantern_side', bottom: 'lantern_top', opaque: true, emissive: true },
  wool_red: { top: 'wool_red', side: 'wool_red', bottom: 'wool_red', opaque: true },
  roof_slate: { top: 'roof_slate', side: 'roof_slate', bottom: 'roof_slate', opaque: true },
  path_gravel: { top: 'path_gravel', side: 'path_gravel', bottom: 'path_gravel', opaque: true },
  cloud: { top: 'cloud', side: 'cloud', bottom: 'cloud', opaque: true },
  star_sky: { top: 'star_sky', side: 'star_sky', bottom: 'star_sky', opaque: true, emissive: true },
});

export const BLOCK_IDS = Object.freeze(Object.keys(BLOCK_DEFS));

const TILE_ORDER = Object.freeze([
  'grass_top',
  'grass_side',
  'dirt',
  'stone',
  'cobblestone',
  'stone_brick',
  'oak_log_top',
  'oak_log_side',
  'oak_plank',
  'dark_plank',
  'leaves',
  'water',
  'glass',
  'bookshelf_side',
  'brick',
  'snow',
  'snow_side',
  'sand',
  'crate',
  'campfire_top',
  'campfire_side',
  'lantern_top',
  'lantern_side',
  'wool_red',
  'roof_slate',
  'path_gravel',
  'cloud',
  'star_sky',
]);

function setPx(buf, x, y, rgb, alpha = 255) {
  if (x < 0 || x >= TILE_SIZE || y < 0 || y >= TILE_SIZE) return;
  const idx = (y * TILE_SIZE + x) * 4;
  buf[idx] = clampByte(rgb[0]);
  buf[idx + 1] = clampByte(rgb[1]);
  buf[idx + 2] = clampByte(rgb[2]);
  buf[idx + 3] = clampByte(alpha);
}

function paintNoiseTile(buf, baseHex, darkHex, lightHex, seed, accentHex = null, accentChance = 0) {
  const base = hexToRgb(baseHex);
  const dark = hexToRgb(darkHex);
  const light = hexToRgb(lightHex);
  const accent = accentHex ? hexToRgb(accentHex) : null;
  for (let y = 0; y < TILE_SIZE; y++) {
    for (let x = 0; x < TILE_SIZE; x++) {
      const n = hash2d(x, y, seed);
      let c = base;
      if (accent && n > 1 - accentChance) c = accent;
      else if (n < 0.28) c = mixRgb(base, dark, 0.55 + n);
      else if (n > 0.72) c = mixRgb(base, light, (n - 0.72) * 2.6);
      setPx(buf, x, y, c);
    }
  }
}

function paintPlankTile(buf, baseHex, seamHex, lightHex, seed) {
  const base = hexToRgb(baseHex);
  const seam = hexToRgb(seamHex);
  const light = hexToRgb(lightHex);
  for (let y = 0; y < TILE_SIZE; y++) {
    const row = Math.floor(y / 4);
    const isHSeam = y % 4 === 0;
    const vSeamX = (row * 7 + 3) % 16;
    for (let x = 0; x < TILE_SIZE; x++) {
      if (isHSeam || x === vSeamX) {
        setPx(buf, x, y, seam);
        continue;
      }
      const grain = hash2d(x, row * 13 + (y % 4), seed);
      const streak = Math.sin(x * 0.65 + row * 1.9) * 0.06;
      const tone = y % 4 === 1 ? 1.07 : y % 4 === 3 ? 0.93 : 1.0;
      let c = shadeRgb(base, tone + streak + (grain - 0.5) * 0.12);
      if (y % 4 === 2 && (x === (vSeamX + 1) % 16 || x === (vSeamX + 15) % 16)) {
        c = mixRgb(c, seam, 0.45);
      } else if (grain > 0.88) {
        c = mixRgb(c, light, 0.35);
      }
      setPx(buf, x, y, c);
    }
  }
}

/** 合成单张 16×16 像素贴图（RGBA Uint8Array，1024 字节）。 */
export function generateBlockTilePixels(tileName, seed = 1337, time = 0) {
  const buf = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
  let s = (Number(seed) | 0) ^ 0x9e3779b9;
  for (let i = 0; i < tileName.length; i++) {
    s = (Math.imul(s, 31) + tileName.charCodeAt(i)) | 0;
  }
  s = (s ^ (Number(seed) | 0)) | 0;

  if (tileName === 'grass_top') {
    paintNoiseTile(buf, '#63a845', '#468232', '#89c95b', s, '#9fe06a', 0.08);
    return buf;
  }
  if (tileName === 'dirt') {
    paintNoiseTile(buf, '#875c3c', '#634028', '#a3724d', s, '#563928', 0.08);
    return buf;
  }
  if (tileName === 'grass_side' || tileName === 'snow_side') {
    const isSnow = tileName === 'snow_side';
    paintNoiseTile(buf, '#875c3c', '#634028', '#a3724d', s + 3);
    const capBase = hexToRgb(isSnow ? '#eef5fb' : '#63a845');
    const capShade = hexToRgb(isSnow ? '#c8dceb' : '#437c30');
    const capLight = hexToRgb(isSnow ? '#ffffff' : '#8fd060');
    for (let x = 0; x < TILE_SIZE; x++) {
      const overhang = 3 + Math.floor(hash2d(x, 0, s + 9) * 3.2);
      for (let y = 0; y < overhang; y++) {
        const n = hash2d(x, y, s + 17);
        const c = y === overhang - 1 ? capShade : n > 0.65 ? capLight : capBase;
        setPx(buf, x, y, c);
      }
      setPx(buf, x, overhang, hexToRgb('#593a24'));
    }
    return buf;
  }
  if (tileName === 'stone') {
    paintNoiseTile(buf, '#83888f', '#646970', '#a0a6ad', s, '#545960', 0.06);
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        if ((y === 5 && x >= 3 && x <= 10) || (y === 12 && x >= 6 && x <= 14)) {
          setPx(buf, x, y, hexToRgb('#676c74'));
        }
      }
    }
    return buf;
  }
  if (tileName === 'cobblestone') {
    paintNoiseTile(buf, '#7f848c', '#5e636b', '#9ea4ad', s);
    const mortar = hexToRgb('#474c54');
    const hi = hexToRgb('#aeb5bf');
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const cellX = (x + (Math.floor(y / 5) % 2) * 3) % 6;
        const cellY = y % 5;
        if (cellX === 0 || cellY === 0) setPx(buf, x, y, mortar);
        else if (cellX === 1 && cellY === 1) setPx(buf, x, y, hi);
      }
    }
    return buf;
  }
  if (tileName === 'stone_brick') {
    paintNoiseTile(buf, '#888e96', '#6d737b', '#a3a9b2', s);
    const mortar = hexToRgb('#4e545c');
    const bevel = hexToRgb('#b2b8c0');
    for (let y = 0; y < TILE_SIZE; y++) {
      const row = Math.floor(y / 8);
      const seamX = row === 0 ? 7 : 15;
      for (let x = 0; x < TILE_SIZE; x++) {
        if (y === 0 || y === 8 || x === seamX) setPx(buf, x, y, mortar);
        else if (y === 1 || y === 9) setPx(buf, x, y, bevel);
      }
    }
    return buf;
  }
  if (tileName === 'oak_log_top') {
    const bark = hexToRgb('#593f28');
    const ringA = hexToRgb('#c8a26a');
    const ringB = hexToRgb('#9d7544');
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const edge = x === 0 || x === 15 || y === 0 || y === 15;
        if (edge) {
          setPx(buf, x, y, shadeRgb(bark, 0.9 + hash2d(x, y, s) * 0.2));
        } else {
          const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
          const c = Math.floor(d) % 2 === 0 ? ringA : ringB;
          setPx(buf, x, y, shadeRgb(c, 0.94 + hash2d(x, y, s + 5) * 0.12));
        }
      }
    }
    return buf;
  }
  if (tileName === 'oak_log_side') {
    const base = hexToRgb('#6d4d30');
    const groove = hexToRgb('#4a331f');
    const ridge = hexToRgb('#87613e');
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const col = (x + Math.floor(hash2d(x, Math.floor(y / 4), s) * 2)) % 4;
        const n = hash2d(x, y, s + 11);
        const c = col === 0 ? groove : col === 2 ? ridge : base;
        setPx(buf, x, y, shadeRgb(c, 0.9 + n * 0.2));
      }
    }
    return buf;
  }
  if (tileName === 'oak_plank') {
    paintPlankTile(buf, '#b88952', '#7d5932', '#d2a66e', s);
    return buf;
  }
  if (tileName === 'dark_plank') {
    paintPlankTile(buf, '#573b27', '#352216', '#724f36', s);
    return buf;
  }
  if (tileName === 'leaves') {
    paintNoiseTile(buf, '#3f7f35', '#255221', '#67ad4c', s, '#82c85b', 0.12);
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        if (hash2d(x, y, s + 41) < 0.16) setPx(buf, x, y, hexToRgb('#1f431c'));
      }
    }
    return buf;
  }
  if (tileName === 'water') {
    const deep = hexToRgb('#246fa8');
    const mid = hexToRgb('#358ec9');
    const foam = hexToRgb('#8ad8f8');
    const shift = Math.floor(time * 4) % 16;
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const wx = (x + shift + ((y >> 2) % 2) * 5) % 16;
        const wy = (y + Math.floor(time * 2)) % 16;
        const wave = Math.sin((wx / 16) * Math.PI * 2 + wy * 0.45);
        const crest = wave > 0.72 && (y % 4 === 1);
        const c = crest ? foam : wave > 0.1 ? mid : deep;
        const n = hash2d(wx, wy, s);
        setPx(buf, x, y, shadeRgb(c, 0.94 + n * 0.12), 205);
      }
    }
    return buf;
  }
  if (tileName === 'glass') {
    const frame = hexToRgb('#b9dff0');
    const pane = hexToRgb('#d8f2ff');
    const glint = hexToRgb('#ffffff');
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const border = x === 0 || x === 15 || y === 0 || y === 15;
        const diag = (x + y === 6 && x >= 2 && x <= 5) || (x + y === 22 && x >= 10 && x <= 13);
        if (border) setPx(buf, x, y, frame, 235);
        else if (diag) setPx(buf, x, y, glint, 225);
        else setPx(buf, x, y, pane, 92);
      }
    }
    return buf;
  }
  if (tileName === 'bookshelf_side') {
    paintPlankTile(buf, '#b2834d', '#6e4d29', '#cfa16a', s);
    const spines = ['#b83838', '#2f6da8', '#3c8a52', '#c9932c', '#7c4c9c', '#c75a2e'];
    for (const shelfY of [2, 10]) {
      for (let x = 1; x < 15; x++) {
        const bookIdx = Math.floor(hash2d(x, shelfY, s + 23) * spines.length);
        const spineRgb = hexToRgb(spines[bookIdx]);
        const bookH = hash2d(x, shelfY + 99, s) > 0.35 ? 5 : 4;
        for (let dy = 0; dy < 5; dy++) {
          const py = shelfY + dy;
          if (dy < 5 - bookH) {
            setPx(buf, x, py, hexToRgb('#2d1e13'));
          } else {
            const band = dy === 2 ? mixRgb(spineRgb, [240, 220, 165], 0.45) : spineRgb;
            setPx(buf, x, py, shadeRgb(band, x % 2 === 0 ? 1.0 : 0.86));
          }
        }
      }
    }
    return buf;
  }
  if (tileName === 'brick') {
    const mortar = hexToRgb('#c8c1b6');
    const base = hexToRgb('#a64938');
    const dark = hexToRgb('#803226');
    const light = hexToRgb('#c25d49');
    for (let y = 0; y < TILE_SIZE; y++) {
      const row = Math.floor(y / 4);
      const offset = (row % 2) * 4;
      for (let x = 0; x < TILE_SIZE; x++) {
        if (y % 4 === 0 || (x + offset) % 8 === 0) {
          setPx(buf, x, y, mortar);
        } else {
          const brickId = Math.floor((x + offset) / 8) + row * 5;
          const n = hash2d(x, y, s + brickId);
          const c = n < 0.3 ? dark : n > 0.72 ? light : base;
          setPx(buf, x, y, c);
        }
      }
    }
    return buf;
  }
  if (tileName === 'snow') {
    paintNoiseTile(buf, '#eef5fb', '#d5e4f2', '#ffffff', s);
    return buf;
  }
  if (tileName === 'sand') {
    paintNoiseTile(buf, '#dfd09a', '#c4b175', '#f2e6b8', s, '#b89f63', 0.08);
    return buf;
  }
  if (tileName === 'crate') {
    paintPlankTile(buf, '#a87843', '#6e4c26', '#c6975e', s);
    const trim = hexToRgb('#6a4722');
    const iron = hexToRgb('#474c54');
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const border = x <= 1 || x >= 14 || y <= 1 || y >= 14;
        const corner = (x <= 2 || x >= 13) && (y <= 2 || y >= 13);
        const brace = Math.abs(x - y) <= 1 && x >= 2 && x <= 13;
        if (corner) setPx(buf, x, y, iron);
        else if (border || brace) setPx(buf, x, y, shadeRgb(trim, 0.92 + hash2d(x, y, s) * 0.16));
      }
    }
    return buf;
  }
  if (tileName === 'campfire_top') {
    paintNoiseTile(buf, '#38251a', '#21150e', '#523828', s);
    for (let y = 3; y <= 12; y++) {
      for (let x = 3; x <= 12; x++) {
        const d = Math.hypot(x - 7.5, y - 7.5);
        if (d < 2.6) setPx(buf, x, y, hexToRgb('#fff1a8'));
        else if (d < 4.5) setPx(buf, x, y, hexToRgb('#ff8a24'));
        else if (d < 6.0) setPx(buf, x, y, hexToRgb('#c93d18'));
      }
    }
    return buf;
  }
  if (tileName === 'campfire_side') {
    paintPlankTile(buf, '#4a3120', '#2b1b11', '#69462f', s);
    for (let y = 2; y <= 7; y++) {
      for (let x = 4; x <= 11; x++) {
        const glow = hash2d(x, y, s + 55);
        if (glow > 0.35) setPx(buf, x, y, glow > 0.72 ? hexToRgb('#ffe07d') : hexToRgb('#f97316'));
      }
    }
    return buf;
  }
  if (tileName === 'lantern_top') {
    paintNoiseTile(buf, '#353a44', '#22262e', '#4c5361', s);
    for (let y = 4; y <= 11; y++) {
      for (let x = 4; x <= 11; x++) setPx(buf, x, y, hexToRgb('#ffcf66'));
    }
    return buf;
  }
  if (tileName === 'lantern_side') {
    const iron = hexToRgb('#2d313b');
    const warm = hexToRgb('#ffbb4a');
    const core = hexToRgb('#fff4c2');
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const frame = x <= 1 || x >= 14 || y <= 1 || y >= 14 || x === 7 || x === 8;
        if (frame) setPx(buf, x, y, shadeRgb(iron, 0.92 + hash2d(x, y, s) * 0.16));
        else if (y >= 4 && y <= 11 && x >= 3 && x <= 12) setPx(buf, x, y, core);
        else setPx(buf, x, y, warm);
      }
    }
    return buf;
  }
  if (tileName === 'wool_red') {
    paintNoiseTile(buf, '#b8383f', '#8e262d', '#d45258', s);
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        if ((x + y) % 4 === 0) setPx(buf, x, y, hexToRgb('#9c2c33'));
      }
    }
    return buf;
  }
  if (tileName === 'roof_slate') {
    const base = hexToRgb('#40526d');
    const dark = hexToRgb('#2b384d');
    const light = hexToRgb('#596f8f');
    for (let y = 0; y < TILE_SIZE; y++) {
      const row = Math.floor(y / 4);
      const off = (row % 2) * 3;
      for (let x = 0; x < TILE_SIZE; x++) {
        if (y % 4 === 3) setPx(buf, x, y, dark);
        else if ((x + off) % 6 === 0) setPx(buf, x, y, dark);
        else setPx(buf, x, y, y % 4 === 0 ? light : shadeRgb(base, 0.94 + hash2d(x, y, s) * 0.12));
      }
    }
    return buf;
  }
  if (tileName === 'path_gravel') {
    paintNoiseTile(buf, '#b29b75', '#8c7654', '#cbb68f', s, '#776d62', 0.14);
    return buf;
  }
  if (tileName === 'cloud') {
    paintNoiseTile(buf, '#f6f8fc', '#e2e9f4', '#ffffff', s);
    return buf;
  }
  if (tileName === 'star_sky') {
    paintNoiseTile(buf, '#131b34', '#0c1124', '#1d294d', s, '#fff4b8', 0.08);
    return buf;
  }

  paintNoiseTile(buf, '#999999', '#777777', '#bbbbbb', s);
  return buf;
}

/** 将 RGBA 像素数组封装为浏览器 CanvasTexture 或无头 DataTexture（统一 NearestFilter）。 */
export function createPixelTexture(THREE, rgba, width, height) {
  let tex;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const cv = document.createElement('canvas');
    cv.width = width;
    cv.height = height;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const img = ctx.createImageData(width, height);
    img.data.set(rgba);
    ctx.putImageData(img, 0, 0);
    tex = new THREE.CanvasTexture(cv);
    tex._canvas = cv;
    tex._ctx = ctx;
  } else {
    tex = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
    tex.flipY = true;
  }
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  if ('SRGBColorSpace' in THREE) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** 构建完整的确定性 16×16 体素方块图集（24 种方块、28 块独立贴图）。 */
export function createVoxelAtlas(THREE, { seed = 1337 } = {}) {
  const cols = 8;
  const rows = Math.ceil(TILE_ORDER.length / cols);
  const width = cols * TILE_SIZE;
  const height = rows * TILE_SIZE;
  const pixels = new Uint8Array(width * height * 4);
  const tiles = {};

  TILE_ORDER.forEach((name, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    const tilePixels = generateBlockTilePixels(name, seed, 0);
    for (let py = 0; py < TILE_SIZE; py++) {
      const srcRow = py * TILE_SIZE * 4;
      const dstRow = ((row * TILE_SIZE + py) * width + col * TILE_SIZE) * 4;
      pixels.set(tilePixels.subarray(srcRow, srcRow + TILE_SIZE * 4), dstRow);
    }
    const epsU = 0.25 / width;
    const epsV = 0.25 / height;
    const u0 = col / cols + epsU;
    const u1 = (col + 1) / cols - epsU;
    const v1 = 1 - row / rows - epsV;
    const v0 = 1 - (row + 1) / rows + epsV;
    tiles[name] = { index, col, row, u0, v0, u1, v1 };
  });

  const texture = THREE ? createPixelTexture(THREE, pixels, width, height) : null;

  // 独立水面贴图支持按 t 确定性更新波纹（不干扰主图集）
  const waterPixels = generateBlockTilePixels('water', seed, 0);
  const waterTexture = THREE ? createPixelTexture(THREE, waterPixels, TILE_SIZE, TILE_SIZE) : null;

  const updateWater = (t = 0) => {
    const next = generateBlockTilePixels('water', seed, t);
    waterPixels.set(next);
    if (!waterTexture) return next;
    if (waterTexture._ctx) {
      const img = waterTexture._ctx.createImageData(TILE_SIZE, TILE_SIZE);
      img.data.set(next);
      waterTexture._ctx.putImageData(img, 0, 0);
    } else if (waterTexture.image && waterTexture.image.data) {
      waterTexture.image.data.set(next);
    }
    waterTexture.needsUpdate = true;
    return next;
  };

  const getTileUV = (tileName) => tiles[tileName] || tiles.stone;
  const getBlockFaceUV = (blockId, face = 'side') => {
    const def = BLOCK_DEFS[blockId] || BLOCK_DEFS.stone;
    const tileName = face === 'top' ? def.top : face === 'bottom' ? def.bottom : def.side;
    return getTileUV(tileName);
  };

  return {
    seed,
    tileSize: TILE_SIZE,
    cols,
    rows,
    width,
    height,
    pixels,
    tiles,
    blocks: BLOCK_DEFS,
    blockIds: BLOCK_IDS,
    texture,
    waterTexture,
    updateWater,
    getTileUV,
    getBlockFaceUV,
  };
}
