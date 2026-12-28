# Three.js & WebGL Fast-Capture Reference

Inspired by NVIDIA NVlabs/nanolize (Apache-2.0). Read only when working on Three.js / WebGL scenes.

## Contract & Shared Runtime

- Import the single shared runtime via importmap: `"three": "./vendor/three/three.module.js"`. Never duplicate or vendor a second copy of Three.js.
- Expose `window.__ONSET_STAGE__ = { scene, camera, renderer, target }` so headless look-dev probes can inspect materials, shadows, IBL, tone mapping, and optional orbit views without mutating the scene camera.
- Drive animation purely from `hf-seek` time `t` (`event.detail.waitUntil(...)`). Call `renderer.render(scene, camera)` explicitly on each seek.
- Set `postQuad.frustumCulled = false` on fullscreen post-processing quads to prevent black frames on camera turns.

## Declarative Structure & Shaders

- Keep a single `SHOTS` table for timings, camera poses, targets, FOV, and transitions.
- Share GLSL headers and use `#define SCENE` variants when one shader serves multiple acts instead of cloning near-identical fragment files.
- Keep all dimensions parameterized by the passed `width, height` so half-resolution previews never require patching scene code.

## Capture Throughput Discipline

- Preferred fast path for raw WebGL scenes: double-buffered `gl.readPixels` ping-pong + `Blob` loopback transfer piped straight to FFmpeg (`rawvideo rgba`, `-vf vflip`, BT.709 `tv` color metadata) to avoid per-frame PNG encode/base64 overhead.
- Under Chromium headless, pass `--js-flags=--expose-gc` and collect periodically (e.g., every 16 frames) to avoid `ERR_BLOB_OUT_OF_MEMORY` on long captures.
- Use platform-appropriate ANGLE/GPU flags with automatic CDP screenshot fallback when hardware acceleration or WebGL context fails.
- Fail fast on short frames, `gl.isContextLost()`, non-zero `gl.getError()`, console/page errors, or non-zero FFmpeg exit.

## Look-Dev First

- Capture 6–8 cross-act keyframes into one contact sheet before committing to a full-length encode.
- Verify text legibility and fine specular/shadow seams with unscaled `<=960px` tiles (`onset review lookdev <dir> --tiles`).
