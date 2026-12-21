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

function normalizeSafeRect(raw, w, h) {
  if (!raw || typeof raw !== 'object') return null;
  if ('left_px' in raw || 'top_px' in raw || 'right_px' in raw || 'bottom_px' in raw) {
    const x = Math.max(0, Math.round(Number(raw.left_px ?? raw.left ?? 0)));
    const y = Math.max(0, Math.round(Number(raw.top_px ?? raw.top ?? 0)));
    const r = Math.max(0, Math.round(Number(raw.right_px ?? raw.right ?? 0)));
    const b = Math.max(0, Math.round(Number(raw.bottom_px ?? raw.bottom ?? 0)));
    return { x, y, w: Math.max(1, w - x - r), h: Math.max(1, h - y - b) };
  }
  const x = Math.max(0, Math.round(Number(raw.left ?? raw.x ?? 0)));
  const y = Math.max(0, Math.round(Number(raw.top ?? raw.y ?? 0)));
  const rw = raw.width ?? raw.w ?? (raw.right !== undefined ? Number(raw.right) - x : w - x);
  const rh = raw.height ?? raw.h ?? (raw.bottom !== undefined ? Number(raw.bottom) - y : h - y);
  return { x, y, w: Math.max(1, Math.round(Number(rw))), h: Math.max(1, Math.round(Number(rh))) };
}

/**
 * 读取项目 frame.md 的安全区布局（唯一事实来源：SceneKit.safeRect / ONSET_SCENE.safe_area 或显式传入）。
 * 未注入项目安全区时退回完整画布，不自行按比例重复定义留白。
 */
export function computeAnalogLayout(width, height, options = {}) {
  const w = Math.max(1, Math.round(Number(width) || 1920));
  const h = Math.max(1, Math.round(Number(height) || 1080));
  const portrait = h > w;
  const areaName = typeof options?.safeArea === 'string' && options.safeArea ? options.safeArea : 'main_content';

  let safe = null;
  if (options?.safeRect) {
    safe = normalizeSafeRect(options.safeRect, w, h);
  } else if (options?.safeArea && typeof options.safeArea === 'object') {
    safe = normalizeSafeRect(options.safeArea, w, h);
  } else if (typeof globalThis !== 'undefined') {
    const sc = globalThis.ONSET_SCENE;
    if (globalThis.SceneKit?.safeRect && sc?.safe_area?.[areaName]) {
      safe = normalizeSafeRect(globalThis.SceneKit.safeRect(areaName), w, h);
    } else if (sc?.safe_area?.[areaName]) {
      safe = normalizeSafeRect(sc.safe_area[areaName], w, h);
    }
  }
  if (!safe) safe = { x: 0, y: 0, w, h };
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
export function createAnalogPipeline(
  canvas,
  { chain = 'retro-vhs-tape', seed = 1337, forceFallback = false, safeArea = 'main_content', safeRect = null } = {},
) {
  const width = Math.max(1, Math.round(Number(canvas?.width) || 1920));
  const height = Math.max(1, Math.round(Number(canvas?.height) || 1080));
  const noiseTable = buildNoiseTable(seed);
  let parsed = parseFilterChain(chain);
  let activeCanvas = canvas;

  const sourceCanvas =
    typeof document !== 'undefined' && typeof document.createElement === 'function'
      ? document.createElement('canvas')
      : null;
  if (sourceCanvas) {
    sourceCanvas.width = width;
    sourceCanvas.height = height;
  }
  const sourceCtx = sourceCanvas ? sourceCanvas.getContext('2d', { willReadFrequently: true }) : null;

  const hasDomContextAPI = Boolean(activeCanvas && typeof activeCanvas.getContext === 'function');
  const gl =
    !forceFallback && hasDomContextAPI
      ? activeCanvas.getContext('webgl2', {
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
    let quadBuf = null;
    let srcTex = null;
    let noiseTex = null;
    let ping = null;
    let pong = null;
    const programs = new Map();
    try {
      quadBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

      srcTex = createTexture(gl, width, height, null, gl.CLAMP_TO_EDGE);
      noiseTex = createTexture(gl, noiseTable.size, noiseTable.size, noiseTable.data, gl.REPEAT);
      ping = createFBO(gl, width, height);
      pong = createFBO(gl, width, height);
      programs.set('__passthrough', createProgram(gl, FULLSCREEN_VERTEX_SHADER, PASSTHROUGH_FRAGMENT_SHADER));
      for (const [id, frag] of Object.entries(ANALOG_FRAGMENT_SHADERS)) {
        programs.set(id, createProgram(gl, FULLSCREEN_VERTEX_SHADER, frag));
      }
      glState = { quadBuf, srcTex, noiseTex, ping, pong, programs };
    } catch (initErr) {
      try {
        if (quadBuf) gl.deleteBuffer(quadBuf);
        if (srcTex) gl.deleteTexture(srcTex);
        if (noiseTex) gl.deleteTexture(noiseTex);
        if (ping) {
          gl.deleteTexture(ping.tex);
          gl.deleteFramebuffer(ping.fbo);
        }
        if (pong) {
          gl.deleteTexture(pong.tex);
          gl.deleteFramebuffer(pong.fbo);
        }
        for (const p of programs.values()) gl.deleteProgram(p.program);
      } catch {
        // ignore cleanup error on broken GL context
      }
      backend = 'canvas2d';
      glState = null;
      // 已绑定 webgl2 的同一 canvas 依 WHATWG 规范无法再取 2d 上下文，需重建替换输出画布。
      if (activeCanvas?.parentNode && typeof document !== 'undefined' && typeof document.createElement === 'function') {
        const replacement = document.createElement('canvas');
        replacement.width = width;
        replacement.height = height;
        if (activeCanvas.id) replacement.id = activeCanvas.id;
        if (activeCanvas.className) replacement.className = activeCanvas.className;
        if (activeCanvas.style?.cssText && replacement.style) replacement.style.cssText = activeCanvas.style.cssText;
        activeCanvas.parentNode.replaceChild(replacement, activeCanvas);
        activeCanvas = replacement;
      } else {
        throw new Error(`analog-fx WebGL2 初始化失败且无法替换输出画布恢复 Canvas 2D：${initErr?.message || initErr}`);
      }
    }
  }

  const outCtx =
    backend === 'canvas2d' && activeCanvas && typeof activeCanvas.getContext === 'function'
      ? activeCanvas.getContext('2d', { willReadFrequently: true })
      : null;
  if (backend === 'canvas2d' && hasDomContextAPI && !outCtx) {
    throw new Error('analog-fx 无法获取可用的 Canvas 2D 回退上下文');
  }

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
    const layout = computeAnalogLayout(width, height, { safeArea, safeRect });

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
    const expectedBytes = width * height * 4;
    let inputRgba = rgbaInput;
    if (inputRgba !== null && inputRgba !== undefined) {
      if (inputRgba.length !== expectedBytes) {
        throw new Error(
          `analog-fx RGBA 缓冲长度不匹配：收到 ${inputRgba.length}，期望 ${expectedBytes}（${width}x${height}x4）`,
        );
      }
    } else if (sourceCtx) {
      inputRgba = sourceCtx.getImageData(0, 0, width, height).data;
    } else {
      inputRgba = new Uint8ClampedArray(expectedBytes);
    }
    const outputRgba = applyFallbackPasses(inputRgba, width, height, activePasses, {
      time: t,
      seed,
      noiseTable,
    });
    if (outCtx) {
      if (typeof ImageData !== 'undefined') {
        outCtx.putImageData(new ImageData(outputRgba, width, height), 0, 0);
      } else if (typeof outCtx.createImageData === 'function') {
        const img = outCtx.createImageData(width, height);
        img.data.set(outputRgba);
        outCtx.putImageData(img, 0, 0);
      }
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
    get canvas() {
      return activeCanvas;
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
