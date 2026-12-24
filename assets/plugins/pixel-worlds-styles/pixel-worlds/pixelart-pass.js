/** 低分辨率 Bayer 4×4 有序抖动 + Oklab 最近色量化后处理。 */
import * as THREE from 'three';

const PALETTE_CAPACITY = 16;

/** 与 shader 相同的 linear-sRGB → Oklab 变换，用于预先转换色板。 */
export function linearSrgbToOklab(r, g, b) {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const lRoot = Math.sign(l) * Math.abs(l) ** (1 / 3);
  const mRoot = Math.sign(m) * Math.abs(m) ** (1 / 3);
  const sRoot = Math.sign(s) * Math.abs(s) ** (1 / 3);
  return [
    0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot,
    1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot,
    0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot,
  ];
}

/**
 * 3D 像素艺术后处理：先在低分辨率目标采样，再按该目标的整数像素坐标抖动。
 * 色板与采样色在 Oklab 中比较，输出仍保留原色板中的 linear-sRGB 颜色。
 */
export function createPixelartPass(renderer, { pixelScale = 3, palette = [], ditherStrength = 0.5 } = {}) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RGBAFormat,
    colorSpace: THREE.SRGBColorSpace,
  });
  const paletteFlat = new Float32Array(PALETTE_CAPACITY * 3);
  const paletteLabFlat = new Float32Array(PALETTE_CAPACITY * 3);
  const fallback = ['#0d1b2a', '#1b263b', '#415a77', '#778da9', '#e0e1dd', '#f25f76', '#ffe07d', '#74c67a'];
  const src = palette.length > 0 ? palette : fallback;
  for (let i = 0; i < PALETTE_CAPACITY; i++) {
    const c = new THREE.Color(src[i % src.length]);
    paletteFlat.set([c.r, c.g, c.b], i * 3);
    paletteLabFlat.set(linearSrgbToOklab(c.r, c.g, c.b), i * 3);
  }

  const material = new THREE.ShaderMaterial({
    uniforms: {
      tDiffuse: { value: target.texture },
      uPalette: { value: paletteFlat },
      uPaletteLab: { value: paletteLabFlat },
      uPaletteSize: { value: Math.min(PALETTE_CAPACITY, src.length) },
      uDitherStrength: { value: ditherStrength },
      uLowResolution: { value: new THREE.Vector2(1, 1) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      uniform sampler2D tDiffuse;
      uniform vec3 uPalette[16];
      uniform vec3 uPaletteLab[16];
      uniform int uPaletteSize;
      uniform float uDitherStrength;
      uniform vec2 uLowResolution;

      float bayer4(vec2 p) {
        int x = int(mod(p.x, 4.0));
        int y = int(mod(p.y, 4.0));
        int i = y * 4 + x;
        float m[16];
        m[0]=0.0;   m[1]=8.0;   m[2]=2.0;   m[3]=10.0;
        m[4]=12.0;  m[5]=4.0;   m[6]=14.0;  m[7]=6.0;
        m[8]=3.0;   m[9]=11.0;  m[10]=1.0;  m[11]=9.0;
        m[12]=15.0; m[13]=7.0;  m[14]=13.0; m[15]=5.0;
        for (int k = 0; k < 16; k++) {
          if (k == i) return m[k] / 16.0 - 0.5;
        }
        return 0.0;
      }

      vec3 linearToOklab(vec3 c) {
        float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
        float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
        float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
        vec3 root = sign(vec3(l, m, s)) * pow(abs(vec3(l, m, s)), vec3(1.0 / 3.0));
        return vec3(
          0.2104542553 * root.x + 0.7936177850 * root.y - 0.0040720468 * root.z,
          1.9779984951 * root.x - 2.4285922050 * root.y + 0.4505937099 * root.z,
          0.0259040371 * root.x + 0.7827717662 * root.y - 0.8086757660 * root.z
        );
      }

      void main() {
        vec3 col = texture2D(tDiffuse, vUv).rgb;
        float dither = bayer4(floor(vUv * uLowResolution)) * uDitherStrength * 0.06;
        col = clamp(col + dither, 0.0, 1.0);
        vec3 lab = linearToOklab(col);
        float best = 1e9;
        vec3 snap = col;
        for (int i = 0; i < 16; i++) {
          if (i >= uPaletteSize) break;
          vec3 delta = lab - uPaletteLab[i];
          float dist = dot(delta, delta);
          if (dist < best) {
            best = dist;
            snap = uPalette[i];
          }
        }
        gl_FragColor = vec4(snap, 1.0);
      }
    `,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  const quadScene = new THREE.Scene();
  quadScene.add(quad);
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  return {
    target,
    material,
    setSize(width, height) {
      const w = Math.max(1, Math.floor(width / pixelScale));
      const h = Math.max(1, Math.floor(height / pixelScale));
      target.setSize(w, h);
      material.uniforms.uLowResolution.value.set(w, h);
    },
    render(scene, camera) {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.render(quadScene, quadCam);
    },
    dispose() {
      target.dispose();
      quad.geometry.dispose();
      material.dispose();
    },
  };
}
