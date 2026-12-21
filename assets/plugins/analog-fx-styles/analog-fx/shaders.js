/**
 * analog-fx/shaders.js — 物理信号链路建模的 WebGL 2 (#version 300 es) 多 Pass 后处理着色器组。
 *
 * 确定性与零重复守卫：
 * - 所有确定性颗粒/抖动/丢帧噪声均采样自 CPU mulberry32(seed) 生成的 256x256 RGBA 噪声纹理 uNoiseTex，
 *   实现跨 GPU 硬件、SwiftShader 与 Canvas2D 回退的逐像素一致性，且不重复拷贝 shader-lib 的 hash/noise/tone-map 片段。
 * - 支持 8 个物理滤镜与转场 Pass：
 *   vhs-tape / crt-tube / chroma-lens / film-grain / scan-synth / tape-glitch-wipe / signal-dropout / anamorphic-bloom
 */

export const FULLSCREEN_VERTEX_SHADER = /* glsl */ `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const PASSTHROUGH_FRAGMENT_SHADER = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(uTex, clamp(vUv, 0.0, 1.0));
}
`;

export const ANALOG_FRAGMENT_SHADERS = {
  // uParams = (track, chroma, jitter, wear)
  'vhs-tape': /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uNoiseTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uSeed;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float track = uParams.x;
  float chroma = uParams.y;
  float jitter = uParams.z;
  float wear = uParams.w;

  float frame = floor(uTime * 30.0);
  vec2 lineKey = vec2(fract(uSeed * 0.0137 + frame * 0.071), vUv.y * 0.75);
  vec4 nLine = texture(uNoiseTex, lineKey);
  vec4 nGrain = texture(uNoiseTex, vUv * vec2(2.4, 1.8) + vec2(fract(frame * 0.193), fract(uSeed * 0.031)));

  // 水平同步微抖动与底部磁头切换扭曲
  float headBand = 1.0 - smoothstep(0.0, 0.06, vUv.y);
  float rollPos = fract(uTime * 0.22 + uSeed * 0.017);
  float trackBand = exp(-pow((vUv.y - rollPos) * 18.0, 2.0)) * track;
  float lineJitter = (nLine.b - 0.5) * 0.0045 * jitter;
  float tearOffset = (nLine.r - 0.5) * 0.028 * trackBand + headBand * 0.018 * (0.4 + track);

  vec2 uv = vec2(clamp(vUv.x + lineJitter + tearOffset, 0.001, 0.999), vUv.y);

  // YIQ 色度亚采样串色：亮度保持清晰，色度向右侧低通滞后偏移
  vec3 center = texture(uTex, uv).rgb;
  float chromaShift = (0.002 + chroma * 0.011);
  vec3 cLeft = texture(uTex, vec2(clamp(uv.x - chromaShift, 0.001, 0.999), uv.y)).rgb;
  vec3 cRight = texture(uTex, vec2(clamp(uv.x + chromaShift * 1.4, 0.001, 0.999), uv.y)).rgb;
  vec3 blurred = cLeft * 0.3 + center * 0.4 + cRight * 0.3;

  float y = dot(center, vec3(0.299, 0.587, 0.114));
  float iCh = dot(blurred, vec3(0.5959, -0.2746, -0.3213));
  float qCh = dot(blurred, vec3(0.2115, -0.5227, 0.3112));

  // 色相微漂移与饱和略衰减
  float phase = sin(uTime * 1.3 + vUv.y * 12.0 + uSeed) * 0.08 * chroma;
  float cP = cos(phase);
  float sP = sin(phase);
  float iRot = iCh * cP - qCh * sP;
  float qRot = iCh * sP + qCh * cP;

  vec3 col = vec3(
    y + 0.956 * iRot + 0.621 * qRot,
    y - 0.272 * iRot - 0.647 * qRot,
    y - 1.106 * iRot + 1.703 * qRot
  );

  // 磁带跟踪雪花条纹 + 磁粉老化颗粒
  float snow = step(0.84 - trackBand * 0.38, nGrain.r) * trackBand * 0.55;
  col += vec3(snow);
  col += (nGrain.g - 0.5) * 0.08 * wear;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`,

  // uParams = (scanline, curvature, mask, vignette)
  'crt-tube': /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uNoiseTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uSeed;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float scanline = uParams.x;
  float curvature = uParams.y;
  float mask = uParams.z;
  float vignette = uParams.w;

  // 球面桶形畸变映射
  vec2 centered = vUv * 2.0 - 1.0;
  vec2 offset = centered.yx / (5.8 - curvature * 2.8);
  vec2 curved = centered + centered * offset * offset * (curvature * 1.85);
  vec2 uv = curved * 0.5 + 0.5;

  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    fragColor = vec4(0.015, 0.018, 0.025, 1.0);
    return;
  }

  // 轻度三色电子束会聚偏移 + 扫描线
  float beamOff = 0.0014 * (0.4 + mask);
  float r = texture(uTex, clamp(uv + vec2(beamOff, 0.0), 0.0, 1.0)).r;
  float g = texture(uTex, uv).g;
  float b = texture(uTex, clamp(uv - vec2(beamOff, 0.0), 0.0, 1.0)).b;
  vec3 col = vec3(r, g, b);

  float scanFreq = max(180.0, uResolution.y * 0.5);
  float scanWave = 0.5 + 0.5 * sin(uv.y * scanFreq * 3.14159265 + uTime * 2.0);
  float scanMul = 1.0 - scanline * 0.42 * (1.0 - scanWave);
  col *= scanMul;

  // Aperture Grille RGB 荧光粉三色点阵
  float triad = mod(floor(gl_FragCoord.x), 3.0);
  vec3 grille = vec3(
    triad < 0.5 ? 1.12 : 0.86,
    (triad >= 0.5 && triad < 1.5) ? 1.12 : 0.86,
    triad >= 1.5 ? 1.12 : 0.86
  );
  col *= mix(vec3(1.0), grille, mask * 0.72);

  // 显像管玻璃边角压暗与柔和边缘倒角
  vec2 edge = smoothstep(vec2(0.0), vec2(0.035), uv) * smoothstep(vec2(0.0), vec2(0.035), 1.0 - uv);
  float vig = 1.0 - dot(centered, centered) * 0.34 * vignette;
  float flicker = 1.0 + sin(uTime * 18.8495 + uSeed) * 0.012 * scanline;
  col *= clamp(vig, 0.25, 1.08) * edge.x * edge.y * flicker;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`,

  // uParams = (aberration, distortion, falloff, unused)
  'chroma-lens': /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uNoiseTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uSeed;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float aberration = uParams.x;
  float distortion = uParams.y;
  float falloff = uParams.z;

  vec2 d = vUv - 0.5;
  float r2 = dot(d, d);
  vec2 warped = 0.5 + d * (1.0 + distortion * r2 * 1.45);
  vec2 ca = d * (aberration * 0.022 * (0.45 + r2 * 2.2));

  float r = texture(uTex, clamp(warped + ca, 0.001, 0.999)).r;
  float g = texture(uTex, clamp(warped, 0.001, 0.999)).g;
  float b = texture(uTex, clamp(warped - ca, 0.001, 0.999)).b;
  vec3 col = vec3(r, g, b);

  // 余弦四次方镜头渐晕滚落
  float cosFalloff = pow(clamp(1.0 - r2 * 0.9, 0.25, 1.0), 1.0 + falloff * 2.4);
  col *= mix(1.0, cosFalloff, falloff);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`,

  // uParams = (amount, size, halation, warmth)
  'film-grain': /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uNoiseTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uSeed;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float amount = uParams.x;
  float grainSize = max(0.5, uParams.y);
  float halation = uParams.z;
  float warmth = uParams.w;

  vec3 col = texture(uTex, vUv).rgb;
  vec2 texel = 1.0 / max(uResolution, vec2(1.0));

  // 红橙高光片基反光 Halation
  if (halation > 0.005) {
    vec3 hAcc = vec3(0.0);
    float rad = 4.0 + halation * 6.0;
    hAcc += max(texture(uTex, clamp(vUv + vec2(texel.x * rad, 0.0), 0.0, 1.0)).rgb - 0.65, 0.0);
    hAcc += max(texture(uTex, clamp(vUv - vec2(texel.x * rad, 0.0), 0.0, 1.0)).rgb - 0.65, 0.0);
    hAcc += max(texture(uTex, clamp(vUv + vec2(0.0, texel.y * rad), 0.0, 1.0)).rgb - 0.65, 0.0);
    hAcc += max(texture(uTex, clamp(vUv - vec2(0.0, texel.y * rad), 0.0, 1.0)).rgb - 0.65, 0.0);
    col += hAcc * vec3(0.95, 0.32, 0.12) * (halation * 0.35);
  }

  // 24fps 电影胶片颗粒步进，中灰权重最高
  float frame24 = floor(uTime * 24.0);
  vec2 grainUv = (gl_FragCoord.xy / (256.0 * grainSize)) + vec2(fract(frame24 * 0.271 + uSeed * 0.013), fract(frame24 * 0.619));
  vec4 n = texture(uNoiseTex, grainUv);
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  float midWeight = 1.0 - abs(luma * 2.0 - 1.0) * 0.55;
  vec3 grain = vec3(n.r - 0.5, n.g - 0.5, n.b - 0.5) * (amount * 0.22 * midWeight);
  col += grain;

  // 胶片印片暖/冷色温微调 + 柔和暗部抬升
  col *= vec3(1.0 + warmth * 0.16, 1.0 + warmth * 0.03, 1.0 - warmth * 0.14);
  col = mix(vec3(0.025, 0.022, 0.03), col, 0.96);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`,

  // uParams = (displacement, density, phase, tint)
  'scan-synth': /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uNoiseTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uSeed;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float displacement = uParams.x;
  float density = uParams.y;
  float phase = uParams.z;
  float tint = uParams.w;

  vec3 base = texture(uTex, vUv).rgb;
  float luma = dot(base, vec3(0.299, 0.587, 0.114));

  // Rutt-Etra 风格：以亮度调制扫描线垂直偏转与载波纹
  float lines = 36.0 + density * 140.0;
  float carrier = sin(vUv.x * 18.0 + uTime * (1.5 + phase * 6.0) + uSeed) * 0.008 * phase;
  float dispY = clamp(vUv.y + (luma - 0.5) * 0.055 * displacement + carrier, 0.001, 0.999);
  vec3 displaced = texture(uTex, vec2(vUv.x, dispY)).rgb;
  float dispLuma = dot(displaced, vec3(0.299, 0.587, 0.114));

  float wave = 0.5 + 0.5 * cos((vUv.y + (dispLuma - 0.5) * 0.035 * displacement) * lines * 6.2831853);
  float beam = smoothstep(0.18, 0.92, wave);
  vec3 phosphor = mix(vec3(0.16, 0.88, 0.94), vec3(0.98, 0.72, 0.24), clamp(dispLuma, 0.0, 1.0));
  vec3 synthCol = mix(displaced, phosphor * (0.28 + dispLuma * 1.15), tint * 0.65);
  vec3 col = mix(displaced * 0.42, synthCol, 0.35 + beam * 0.65);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`,

  // uParams = (progress, blocks, desync, unused)
  'tape-glitch-wipe': /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uNoiseTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uSeed;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float progress = clamp(uParams.x, 0.0, 1.0);
  float blocks = uParams.y;
  float desync = uParams.z;

  // 在 progress = 0.5 时达到撕裂峰值，0 与 1 回到干净画面
  float env = sin(progress * 3.14159265);
  float frame = floor(uTime * 30.0);
  float rowId = floor(vUv.y * (10.0 + blocks * 26.0)) / 36.0;
  vec4 nRow = texture(uNoiseTex, vec2(fract(rowId + uSeed * 0.019), fract(frame * 0.137 + progress * 0.7)));

  float trigger = step(1.0 - (0.22 + blocks * 0.55) * env, nRow.r);
  float shift = (nRow.g - 0.5) * 0.26 * env * trigger;
  float rollBar = exp(-pow((vUv.y - progress) * 14.0, 2.0)) * env;

  vec2 uv = vec2(fract(vUv.x + shift + rollBar * (nRow.b - 0.5) * 0.08), vUv.y);
  float ca = (0.008 + desync * 0.028) * env * (0.35 + trigger * 0.65);
  float r = texture(uTex, vec2(clamp(uv.x + ca, 0.0, 1.0), uv.y)).r;
  float g = texture(uTex, uv).g;
  float b = texture(uTex, vec2(clamp(uv.x - ca, 0.0, 1.0), uv.y)).b;
  vec3 col = vec3(r, g, b);

  // 色副载波失步导致的短促单色闪断与跟踪亮线
  float mono = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(col, vec3(mono), desync * env * trigger * 0.65);
  col += vec3(0.88, 0.94, 1.0) * rollBar * (0.25 + nRow.a * 0.45);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`,

  // uParams = (intensity, rate, streak, unused)
  'signal-dropout': /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uNoiseTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uSeed;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float intensity = uParams.x;
  float rate = uParams.y;
  float streak = uParams.z;

  vec3 col = texture(uTex, vUv).rgb;
  float frame = floor(uTime * 30.0);
  float bandY = floor(vUv.y * 140.0) / 140.0;
  vec4 nBand = texture(uNoiseTex, vec2(fract(frame * 0.173 + uSeed * 0.023), bandY));
  vec4 nFine = texture(uNoiseTex, vec2(vUv.x * 3.0 + fract(frame * 0.31), vUv.y * 2.0));

  float activeRow = step(1.0 - rate * 0.14, nBand.r);
  float segStart = nBand.g * 0.72;
  float segLen = 0.06 + streak * 0.38 * nBand.b;
  float inSeg = step(segStart, vUv.x) * step(vUv.x, segStart + segLen);
  float mask = activeRow * inSeg;

  // 白/黑交替磁粉脱落脉冲 + 局部射频雪花
  float polarity = step(0.32, nBand.a);
  vec3 dropCol = mix(vec3(0.04), vec3(0.85 + nFine.r * 0.15), polarity);
  col = mix(col, dropCol, mask * intensity * 0.85);
  col += (nFine.g - 0.5) * 0.05 * intensity;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`,

  // uParams = (threshold, intensity, streak, tint)
  'anamorphic-bloom': /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uNoiseTex;
uniform vec2 uResolution;
uniform float uTime;
uniform float uSeed;
uniform vec4 uParams;
in vec2 vUv;
out vec4 fragColor;

void main() {
  float threshold = uParams.x;
  float intensity = uParams.y;
  float streak = uParams.z;
  float tint = uParams.w;

  vec3 base = texture(uTex, vUv).rgb;
  vec2 texel = 1.0 / max(uResolution, vec2(1.0));
  float stepX = texel.x * (3.5 + streak * 18.0);

  vec3 acc = vec3(0.0);
  float wSum = 0.0;
  for (int i = -4; i <= 4; i++) {
    float fi = float(i);
    float w = exp(-0.18 * fi * fi);
    vec2 sUv = vec2(clamp(vUv.x + fi * stepX, 0.001, 0.999), vUv.y);
    vec3 sCol = texture(uTex, sUv).rgb;
    float lum = max(sCol.r, max(sCol.g, sCol.b));
    float hi = smoothstep(threshold - 0.08, threshold + 0.14, lum);
    acc += sCol * hi * w;
    wSum += w;
  }
  vec3 flare = acc / max(wSum, 1e-4);
  vec3 coolTint = vec3(0.58, 0.86, 1.18);
  vec3 warmTint = vec3(1.18, 0.84, 0.54);
  vec3 tintCol = tint >= 0.0 ? mix(vec3(1.0), coolTint, tint) : mix(vec3(1.0), warmTint, -tint);

  vec3 col = base + flare * tintCol * intensity;
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`,
};
