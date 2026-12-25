# Attribution & License

This built-in style plugin bundles an adapted offline runtime and reference posters from one MIT-licensed open-source project:

1. **xikhar/pixelcore**
   - Upstream: https://github.com/xikhar/pixelcore
   - Version: `0.3.0`
   - Pinned commit: `8c77ab403d5a7bcc9e23e34b65d0e24f82d043ac`
   - License: MIT License (Copyright (c) 2026 Shikhar, see `LICENSE`)
   - Kept (bundled into `pixelcore/pixelcore-engine.js`): `core/{scale,period,rng,math,events}`, `gfx/*` (WebGL2 deferred 2D lighting pipeline, G-buffer, sun/cast shadow, GI, shafts, bloom, reflection, Oklab palette LUT), `world/*`, `paint/*`, `live/*`, `fxkit/*`, `anim/*`, `ui/{font,ui}`, `phys/{particles,verlet}`.
   - Excluded: `audio/*` (OnSet scene outputs are strictly silent; audio is handled by OnSet's voice/SFX/mix pipeline), `core/loop.js`, `core/input.js`, `app/app.js`, `app/debug.js`, `ui/uimock.js`, game-only platformer physics, and upstream Playwright/Node capture scripts.
   - Local modifications:
     - Patched `gfx/gl.js` to request `preserveDrawingBuffer: true` and `desynchronized: false` so headless Chromium frame capture never reads cleared WebGL2 backbuffers.
     - Replaced all wall-clock `performance.now()` / `Date.now()` profiling and default timer calls in `gfx/renderer.js`, `gfx/palette.js`, and `world/bake.js` with deterministic `0` / explicit frame time so static determinism verification passes with zero real-clock reads.
     - Backported the v0.3.0 issue #3 ANGLE D3D11 composite fix through `pixelcore/pixelcore-compat.js`: callers retain rim-color gating while duplicate `rimPlane` / `rimLight` guards and the unused fullscreen varying are removed at shader compilation. The optimized engine bundle itself is unchanged.
     - Added deterministic OnSet HyperFrames seek adapter with WebGL2 + Canvas2D software fallback (`pixelcore/onset-pixelcore.js`, `pixelcore/canvas2d-fallback.js`) and two runnable offline scene templates (`pixelcore/template-diorama.html`, `pixelcore/template-stage.html`).
     - Adapted two MIT-licensed upstream engine renders (`clocktower-interior-dusk@2x.png`, `glasshouse-afternoon@2x.png`) as 960x540 JPEG style posters (`posters/lit-diorama.jpg`, `posters/pixel-stage.jpg`).
     - Ported palette-fit / color-quantization and background lighting stability (rigidity) QA metrics from upstream `scripts/look.mjs` and `scripts/rigid.mjs` into `packages/engine/src/plugins/pixelcore-styles/qa.ts`.
