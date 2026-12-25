// Deterministic Canvas2D fallback for the pinned offline Pixelcore engine.
// Engine functions are injected by the adapter so content-addressed resource symlinks
// never need to resolve a second relative module from .onset/resources/<sha256>.

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

function linearToSrgbByte(v) {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v;
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clampByte(s * 255);
}

function srgbByteToLinear(b) {
  const c = b / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Deterministic Canvas2D software fallback compositor used only when WebGL2 is unavailable.
 * Composites baked PixelBuf layers back-to-front with integer parallax, directional key + point
 * lighting from per-pixel normals, depth haze, and Oklab palette LUT snapping.
 */
export function createCanvas2DFallback(canvas, opts = {}, engine = {}) {
  const { getPalette, getPaletteLUT, hexToLinear } = engine;
  const W = Math.max(32, Math.round(Number(opts.width) || 480));
  const H = Math.max(32, Math.round(Number(opts.height) || 270));
  let env = {};
  let layers = [];
  let lights = [];
  let lastCamera = { x: 0, y: 0 };
  let lastTime = 0;
  let lastRGBA = new Uint8ClampedArray(W * H * 4);
  let lastDepth = new Float32Array(W * H).fill(1);
  let paletteRef = null;

  const offscreen =
    typeof document !== 'undefined' && typeof document.createElement === 'function'
      ? document.createElement('canvas')
      : null;
  if (offscreen) {
    offscreen.width = W;
    offscreen.height = H;
  }

  const noopBatch = {
    clear() { return this; },
    resetStyle() { return this; },
    style() { return this; },
    rect() {},
    disc() {},
    line() {},
    tri() {},
    pixel() {},
    sprite() {},
    text() {},
  };

  function resolvePaletteLUT() {
    const ref = env.palette ?? paletteRef;
    if (!ref) return null;
    try {
      if (typeof ref === 'string') {
        const colors = getPalette(ref);
        return colors ? getPaletteLUT(ref) : null;
      }
      if (Array.isArray(ref) && ref.length > 0) return getPaletteLUT(ref);
    } catch {
      return null;
    }
    return null;
  }

  function renderSoftware() {
    const out = new Uint8ClampedArray(W * H * 4);
    const depth = new Float32Array(W * H).fill(1);

    const skyTop = env.sky?.top ?? hexToLinear(0x161b2e);
    const skyBot = env.sky?.bottom ?? hexToLinear(0x2d3a54);
    const skyGain = env.sky?.gain ?? 1;
    for (let y = 0; y < H; y++) {
      const t = H > 1 ? y / (H - 1) : 0;
      const r = linearToSrgbByte((skyTop[0] + (skyBot[0] - skyTop[0]) * t) * skyGain);
      const g = linearToSrgbByte((skyTop[1] + (skyBot[1] - skyTop[1]) * t) * skyGain);
      const b = linearToSrgbByte((skyTop[2] + (skyBot[2] - skyTop[2]) * t) * skyGain);
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4;
        out[p] = r;
        out[p + 1] = g;
        out[p + 2] = b;
        out[p + 3] = 255;
      }
    }

    const sunDir = env.sun?.dir ?? [-0.6, 0.75];
    const sunLen = Math.hypot(sunDir[0], sunDir[1]) || 1;
    const lx = -sunDir[0] / sunLen;
    const ly = -sunDir[1] / sunLen;
    const lz = 0.55;
    const sunColor = env.sun?.color ?? [1, 0.94, 0.84];
    const sunInt = env.sun?.intensity ?? 1;
    const ambColor = env.ambient?.color ?? [0.22, 0.26, 0.36];
    const ambInt = env.ambient?.intensity ?? 0.45;
    const fogColor = env.fog?.color ?? skyBot;
    const fogDensity = env.fog?.density ?? 0.35;

    const sorted = [...layers].sort((a, b) => (b.z ?? 0.5) - (a.z ?? 0.5));
    for (const L of sorted) {
      if (!L || !L.albedo || !L.aux) continue;
      const lw = L.width | 0;
      const lh = L.height | 0;
      const px = Array.isArray(L.parallax) ? Number(L.parallax[0]) : Number(L.parallax ?? 1);
      const py = Array.isArray(L.parallax) ? Number(L.parallax[1] ?? px) : px;
      const ox = Math.floor(lastCamera.x * px) - (L.x | 0);
      const oy = Math.floor(lastCamera.y * py) - (L.y | 0);
      const layerZ = Number.isFinite(L.z) ? L.z : 0.5;
      const isFar = px < 1 && layerZ > 0.6;
      const hazeShare = isFar ? Math.min(0.7, Math.max(0, (layerZ - 0.55) * fogDensity * 2.2)) : 0;

      for (let y = 0; y < H; y++) {
        const sy = y + oy;
        if (sy < 0 || sy >= lh) continue;
        for (let x = 0; x < W; x++) {
          const sx = x + ox;
          if (sx < 0 || sx >= lw) continue;
          const si = (sy * lw + sx) * 4;
          const zb = L.aux[si];
          if (zb === 0) continue;
          const z = zb / 255;
          const di = y * W + x;
          if (z > depth[di]) continue;
          depth[di] = z;

          const ar = srgbByteToLinear(L.albedo[si]);
          const ag = srgbByteToLinear(L.albedo[si + 1]);
          const ab = srgbByteToLinear(L.albedo[si + 2]);
          const emis = L.aux[si + 1] / 255;

          const nx = L.normal ? (L.normal[si] / 127.5) - 1 : 0;
          const ny = L.normal ? (L.normal[si + 1] / 127.5) - 1 : 0;
          const nz = Math.sqrt(Math.max(0.04, 1 - Math.min(0.96, nx * nx + ny * ny)));
          const ndl = Math.max(0, (nx * lx + ny * ly + nz * lz + 0.35) / 1.35);

          let lr = ambColor[0] * ambInt + sunColor[0] * sunInt * ndl;
          let lg = ambColor[1] * ambInt + sunColor[1] * sunInt * ndl;
          let lb = ambColor[2] * ambInt + sunColor[2] * sunInt * ndl;

          if (!isFar) {
            const wx = x + Math.floor(lastCamera.x);
            const wy = y + Math.floor(lastCamera.y);
            for (let k = 0; k < lights.length; k++) {
              const l = lights[k];
              const rad = Math.max(1, Number(l.radius) || 64);
              const dx = wx - (l.x || 0);
              const dy = wy - (l.y || 0);
              const d2 = dx * dx + dy * dy;
              if (d2 >= rad * rad) continue;
              const att = Math.pow(1 - Math.sqrt(d2) / rad, 1.8) * (l.intensity ?? 1);
              const lc = l.color ?? [1, 0.8, 0.5];
              lr += lc[0] * att;
              lg += lc[1] * att;
              lb += lc[2] * att;
            }
          }

          let cr = ar * lr + ar * emis * 1.6;
          let cg = ag * lg + ag * emis * 1.6;
          let cb = ab * lb + ab * emis * 1.6;
          if (hazeShare > 0) {
            cr = cr * (1 - hazeShare) + fogColor[0] * hazeShare;
            cg = cg * (1 - hazeShare) + fogColor[1] * hazeShare;
            cb = cb * (1 - hazeShare) + fogColor[2] * hazeShare;
          }
          const dp = di * 4;
          out[dp] = linearToSrgbByte(cr);
          out[dp + 1] = linearToSrgbByte(cg);
          out[dp + 2] = linearToSrgbByte(cb);
          out[dp + 3] = 255;
        }
      }
    }

    const lut = resolvePaletteLUT();
    if (lut) {
      const N = lut.size;
      const scale = (N - 1) / 255;
      for (let p = 0; p < out.length; p += 4) {
        const ri = Math.round(out[p] * scale);
        const gi = Math.round(out[p + 1] * scale);
        const bi = Math.round(out[p + 2] * scale);
        const idx = lut.data[(ri + N * (gi + N * bi)) * 4] * 4;
        out[p] = lut.palette[idx];
        out[p + 1] = lut.palette[idx + 1];
        out[p + 2] = lut.palette[idx + 2];
      }
    }

    lastRGBA = out;
    lastDepth = depth;

    if (canvas && typeof canvas.getContext === 'function') {
      const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx2d && offscreen) {
        const octx = offscreen.getContext('2d', { willReadFrequently: true });
        if (octx && typeof ImageData !== 'undefined') {
          octx.putImageData(new ImageData(out, W, H), 0, 0);
          ctx2d.imageSmoothingEnabled = false;
          ctx2d.clearRect(0, 0, canvas.width, canvas.height);
          ctx2d.drawImage(offscreen, 0, 0, canvas.width, canvas.height);
        }
      }
    }
  }

  return {
    isFallback: true,
    width: W,
    height: H,
    camera: lastCamera,
    time: 0,
    batch: noopBatch,
    fx: noopBatch,
    ui: noopBatch,
    setEnvironment(nextEnv) { env = nextEnv || {}; },
    preloadPalette(nameOrColors) {
      paletteRef = nameOrColors;
      if (typeof nameOrColors === 'string' && getPalette(nameOrColors)) getPaletteLUT(nameOrColors);
      else if (Array.isArray(nameOrColors) && nameOrColors.length > 0) getPaletteLUT(nameOrColors);
    },
    setLayers(baked) {
      layers = Array.isArray(baked) ? baked : Array.isArray(baked?.layers) ? baked.layers : [];
    },
    begin(cam, t = 0) {
      lastCamera = { x: Number(cam?.x) || 0, y: Number(cam?.y) || 0 };
      lastTime = Number(t) || 0;
      this.camera = lastCamera;
      this.time = lastTime;
      lights = [];
    },
    addLight(light) {
      if (light) lights.push(light);
    },
    end() { renderSoftware(); },
    settle() {},
    capture(view = 'final') {
      if (view === 'depth') {
        const data = new Uint8Array(W * H * 4);
        for (let i = 0; i < W * H; i++) {
          const g = clampByte((1 - lastDepth[i]) * 255);
          data[i * 4] = g;
          data[i * 4 + 1] = g;
          data[i * 4 + 2] = g;
          data[i * 4 + 3] = 255;
        }
        return { width: W, height: H, data };
      }
      return { width: W, height: H, data: new Uint8Array(lastRGBA) };
    },
    dispose() {},
  };
}
