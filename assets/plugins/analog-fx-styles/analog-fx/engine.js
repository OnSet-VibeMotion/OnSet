/**
 * analog-fx/engine.js — 统一离线 WebGL 2 多 Pass GLSL 后处理与转场引擎（带确定性 Canvas 2D 回退）。
 *
 * 特性：
 * - 严格按声明式滤镜链 DSL 驱动多 Pass Ping-Pong FBO 渲染（支持 SwiftShader 稳定运行与 gl.flush()）；
 * - WebGL 2 不可用时无缝回退至确定性 Canvas 2D 软件后处理管线（共用同一份 seeded 噪声表）；
 * - 原生适配 16:9（1920x1080）与 9:16（1080x1920）安全区布局；
 * - 零外网请求、零非确定性随机、零墙上时钟，完全由 HyperFrames hf-seek 时间与固定 seed 闭式驱动。
 */
import { ANALOG_FILTER_IDS, ANALOG_PRESET_CHAINS, formatFilterChain, parseFilterChain } from './dsl.js';
import { applyFallbackPasses, buildNoiseTable, mulberry32 } from './fallback2d.js';
import { ANALOG_FRAGMENT_SHADERS, FULLSCREEN_VERTEX_SHADER, PASSTHROUGH_FRAGMENT_SHADER } from './shaders.js';

export { ANALOG_FILTER_IDS, ANALOG_PRESET_CHAINS, buildNoiseTable, formatFilterChain, mulberry32, parseFilterChain };

/** 计算 16:9 / 9:16 安全区与画面网格参数（避让底部字幕区与竖屏右侧互动区）。 */
export function computeAnalogLayout(width, height) {
  const w = Math.max(64, Math.round(Number(width) || 1920));
  const h = Math.max(64, Math.round(Number(height) || 1080));
  const portrait = h > w;
  const padX = Math.round(w * (portrait ? 0.07 : 0.06));
  const padTop = Math.round(h * (portrait ? 0.08 : 0.07));
  const padRight = Math.round(w * (portrait ? 0.12 : 0.06));
  const padBottom = Math.round(h * (portrait ? 0.2 : 0.16));
  const safe = {
    x: padX,
    y: padTop,
    w: Math.max(32, w - padX - padRight),
    h: Math.max(32, h - padTop - padBottom),
  };
  return { width: w, height: h, portrait, aspect: w / h, safe };
}

function packPassParams(pass) {
  const p = pass.params;
  if (pass.id === 'vhs-tape') return [p.track, p.chroma, p.jitter, p.wear];
  if (pass.id === 'crt-tube') return [p.scanline, p.curvature, p.mask, p.vignette];
  if (pass.id === 'chroma-lens') return [p.aberration, p.distortion, p.falloff, 0];
  if (pass.id === 'film-grain') return [p.amount, p.size, p.halation, p.warmth];
  if (pass.id === 'scan-synth') return [p.displacement, p.density, p.phase, p.tint];
  if (pass.id === 'tape-glitch-wipe') return [p.progress, p.blocks, p.desync, 0];
  if (pass.id === 'signal-dropout') return [p.intensity, p.rate, p.streak, 0];
  if (pass.id === 'anamorphic-bloom') return [p.threshold, p.intensity, p.streak, p.tint];
  return [0, 0, 0, 0];
}

function compileShader(gl, type, source) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'unknown GLSL error';
    gl.deleteShader(sh);
    throw new Error(`analog-fx 着色器编译失败：${log}`);
  }
  return sh;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`analog-fx 着色器链接失败：${log}`);
  }
  return {
    program: prog,
    aPos: gl.getAttribLocation(prog, 'aPos'),
    uTex: gl.getUniformLocation(prog, 'uTex'),
    uNoiseTex: gl.getUniformLocation(prog, 'uNoiseTex'),
    uResolution: gl.getUniformLocation(prog, 'uResolution'),
    uTime: gl.getUniformLocation(prog, 'uTime'),
    uSeed: gl.getUniformLocation(prog, 'uSeed'),
    uParams: gl.getUniformLocation(prog, 'uParams'),
  };
}

function createTexture(gl, width, height, data = null, wrap = gl.CLAMP_TO_EDGE) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  return tex;
}

function createFBO(gl, width, height) {
  const tex = createTexture(gl, width, height, null, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex };
}

/**
 * 创建统一离线多 Pass 模拟后处理管线（优先 WebGL 2，不可用时自动切换 Canvas 2D 确定性回退）。
 */
export function createAnalogPipeline(canvas, { chain = 'retro-vhs-tape', seed = 1337, forceFallback = false } = {}) {
  const width = Math.max(64, Math.round(canvas?.width || 1920));
  const height = Math.max(64, Math.round(canvas?.height || 1080));
  const noiseTable = buildNoiseTable(seed);
  let parsed = parseFilterChain(chain);

  const sourceCanvas =
    typeof document !== 'undefined' && typeof document.createElement === 'function'
      ? document.createElement('canvas')
      : null;
  if (sourceCanvas) {
    sourceCanvas.width = width;
    sourceCanvas.height = height;
  }
  const sourceCtx = sourceCanvas ? sourceCanvas.getContext('2d', { willReadFrequently: true }) : null;

  const gl =
    !forceFallback && canvas && typeof canvas.getContext === 'function'
      ? canvas.getContext('webgl2', {
          alpha: false,
          antialias: false,
          depth: false,
          stencil: false,
          preserveDrawingBuffer: true,
        })
      : null;

  let backend = gl ? 'webgl2' : 'canvas2d';
  let glState = null;

  if (gl) {
    try {
      const quadBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

      const srcTex = createTexture(gl, width, height, null, gl.CLAMP_TO_EDGE);
      const noiseTex = createTexture(gl, noiseTable.size, noiseTable.size, noiseTable.data, gl.REPEAT);
      const ping = createFBO(gl, width, height);
      const pong = createFBO(gl, width, height);
      const programs = new Map();
      programs.set('__passthrough', createProgram(gl, FULLSCREEN_VERTEX_SHADER, PASSTHROUGH_FRAGMENT_SHADER));
      for (const [id, frag] of Object.entries(ANALOG_FRAGMENT_SHADERS)) {
        programs.set(id, createProgram(gl, FULLSCREEN_VERTEX_SHADER, frag));
      }
      glState = { quadBuf, srcTex, noiseTex, ping, pong, programs };
    } catch {
      backend = 'canvas2d';
      glState = null;
    }
  }

  const outCtx = backend === 'canvas2d' && canvas && typeof canvas.getContext === 'function'
    ? canvas.getContext('2d', { willReadFrequently: true })
    : null;

  function setChain(nextDsl) {
    parsed = parseFilterChain(nextDsl);
    return parsed;
  }

  function renderWebGL(inputSource, timeSeconds, overrides = null) {
    const passes = overrides ? parseFilterChain(overrides).passes : parsed.passes;
    const { quadBuf, srcTex, noiseTex, ping, pong, programs } = glState;

    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, inputSource);

    gl.viewport(0, 0, width, height);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);

    let readTex = srcTex;
    for (let i = 0; i < passes.length; i++) {
      const pass = passes[i];
      const isLast = i === passes.length - 1;
      const target = isLast ? null : i % 2 === 0 ? ping : pong;
      const prog = programs.get(pass.id) || programs.get('__passthrough');

      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
      gl.useProgram(prog.program);
      gl.enableVertexAttribArray(prog.aPos);
      gl.vertexAttribPointer(prog.aPos, 2, gl.FLOAT, false, 0, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, readTex);
      gl.uniform1i(prog.uTex, 0);

      if (prog.uNoiseTex) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, noiseTex);
        gl.uniform1i(prog.uNoiseTex, 1);
      }
      if (prog.uResolution) gl.uniform2f(prog.uResolution, width, height);
      if (prog.uTime) gl.uniform1f(prog.uTime, Number(timeSeconds) || 0);
      if (prog.uSeed) gl.uniform1f(prog.uSeed, Number(seed) || 0);
      if (prog.uParams) {
        const packed = packPassParams(pass);
        gl.uniform4f(prog.uParams, packed[0], packed[1], packed[2], packed[3]);
      }

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (target) readTex = target.tex;
    }

    gl.flush();
  }

  function render(timeSeconds = 0, { drawSource = null, dslOverride = null, rgbaInput = null } = {}) {
    const t = Math.max(0, Number(timeSeconds) || 0);
    const activePasses = dslOverride ? parseFilterChain(dslOverride).passes : parsed.passes;
    const layout = computeAnalogLayout(width, height);

    if (drawSource && sourceCtx) {
      sourceCtx.save();
      sourceCtx.setTransform(1, 0, 0, 1, 0, 0);
      sourceCtx.clearRect(0, 0, width, height);
      drawSource(sourceCtx, t, layout);
      sourceCtx.restore();
    }

    if (backend === 'webgl2' && glState && sourceCanvas) {
      renderWebGL(sourceCanvas, t, dslOverride);
      return { backend, width, height, passes: activePasses };
    }

    // 确定性 Canvas 2D 软件回退（也支持无 DOM 的纯 Node RGBA 缓冲区冒烟测试）
    let inputRgba = rgbaInput;
    if (!inputRgba && sourceCtx) {
      inputRgba = sourceCtx.getImageData(0, 0, width, height).data;
    }
    if (!inputRgba) {
      inputRgba = new Uint8ClampedArray(width * height * 4);
    }
    const outputRgba = applyFallbackPasses(inputRgba, width, height, activePasses, {
      time: t,
      seed,
      noiseTable,
    });
    if (outCtx && typeof ImageData !== 'undefined') {
      outCtx.putImageData(new ImageData(outputRgba, width, height), 0, 0);
    }
    return { backend, width, height, passes: activePasses, rgba: outputRgba };
  }

  function dispose() {
    if (!gl || !glState) return;
    gl.deleteBuffer(glState.quadBuf);
    gl.deleteTexture(glState.srcTex);
    gl.deleteTexture(glState.noiseTex);
    gl.deleteTexture(glState.ping.tex);
    gl.deleteFramebuffer(glState.ping.fbo);
    gl.deleteTexture(glState.pong.tex);
    gl.deleteFramebuffer(glState.pong.fbo);
    for (const p of glState.programs.values()) gl.deleteProgram(p.program);
    glState = null;
  }

  return {
    get backend() {
      return backend;
    },
    get passes() {
      return parsed.passes;
    },
    width,
    height,
    seed,
    setChain,
    render,
    dispose,
  };
}

/**
 * 将离线模拟后处理管线绑定到片场 HyperFrames `hf-seek` 时钟与 `window.__hf.buildReady`。
 */
export function bindAnalogStage(canvas, options, drawSource) {
  const pipe = createAnalogPipeline(canvas, options);
  const drawAt = (timeSeconds) => {
    const t = Math.max(0, Number(timeSeconds) || 0);
    const dslOverride =
      typeof options?.dynamicChain === 'function' ? options.dynamicChain(t, pipe.passes) : null;
    pipe.render(t, { drawSource, dslOverride });
  };

  drawAt(0);
  if (typeof window !== 'undefined') {
    window.__hf = window.__hf || {};
    window.__hf.buildReady = window.__hf.buildReady || {};
    window.__hf.buildReady.analogFx = true;
    window.addEventListener('hf-seek', (ev) => {
      const sec = ev?.detail?.time ?? ev?.detail?.currentTime ?? 0;
      drawAt(sec);
    });
    if (window.ONSET_SCENE && typeof window.ONSET_SCENE.onSeek === 'function') {
      window.ONSET_SCENE.onSeek((sec) => drawAt(sec));
    }
  }
  return { pipeline: pipe, seek: drawAt, dispose: () => pipe.dispose() };
}
