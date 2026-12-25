// Pixelcore v0.3.0 ANGLE D3D11 compatibility, applied only while compiling shaders.
// The pinned engine bundle remains byte-for-byte unchanged.

const patchedContexts = new WeakSet();
const RIM_GUARD = 'if (u_rimCol.a < 0.5 || z > Z_BEHIND || (u_rim.w < 0.5 && z < PLAY_Z_MIN)) return vec3(0.0);';
const SAFE_RIM_GUARD = 'if (z > Z_BEHIND || (u_rim.w < 0.5 && z < PLAY_Z_MIN)) return vec3(0.0);';

/**
 * Port the v0.3.0 issue #3 fix: callers gate rimLight on u_rimCol.a, so repeating
 * that compare in rimPlane/rimLight can recurse in ANGLE's FXC compiler. Also remove
 * the pinned fullscreen vertex shader's unused v_uv output; no bundled fragment reads it.
 */
export function pixelcoreShaderCompatibility(source) {
  if (typeof source !== 'string') return source;
  let next = source;
  for (const name of ['rimPlane', 'rimLight']) {
    const signature = `vec3 ${name}(ivec2 px, float z) {`;
    const start = next.indexOf(signature);
    if (start < 0) continue;
    const guardAt = next.indexOf(RIM_GUARD, start + signature.length);
    const nextFunction = next.indexOf('\nvec3 ', start + signature.length);
    if (guardAt >= 0 && (nextFunction < 0 || guardAt < nextFunction)) {
      next = next.slice(0, guardAt) + SAFE_RIM_GUARD + next.slice(guardAt + RIM_GUARD.length);
    }
  }
  if (next.includes('out vec2 v_uv;') && !next.includes('in vec2 v_uv;')) {
    next = next.replace('out vec2 v_uv;', '').replace(/^\s*v_uv = p;\s*$/m, '');
  }
  return next;
}

/** Install an idempotent shaderSource filter on a real WebGL2 context. */
export function installPixelcoreGLCompatibility(gl) {
  if (!gl || typeof gl.shaderSource !== 'function' || patchedContexts.has(gl)) return gl;
  const shaderSource = gl.shaderSource;
  gl.shaderSource = function compatibleShaderSource(shader, source) {
    return shaderSource.call(this, shader, pixelcoreShaderCompatibility(source));
  };
  patchedContexts.add(gl);
  return gl;
}

/** Wrap context acquisition only during renderer construction, then restore the canvas. */
export function createCompatiblePixelcoreRenderer(createRenderer, canvas, options) {
  if (!canvas || typeof canvas.getContext !== 'function') return createRenderer(canvas, options);
  const getContext = canvas.getContext;
  canvas.getContext = function compatibleContext(type, ...args) {
    const context = getContext.call(this, type, ...args);
    return type === 'webgl2' ? installPixelcoreGLCompatibility(context) : context;
  };
  try {
    return createRenderer(canvas, options);
  } finally {
    canvas.getContext = getContext;
  }
}
