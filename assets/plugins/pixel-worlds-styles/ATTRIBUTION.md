# Attribution & License

This built-in style plugin adapts the floating 3D isometric diorama box concept
(cel-outline + 3D pixelart dual pipelines) from one MIT-licensed open-source
project, with a clean-room offline rewrite for OnSet HyperFrames:

1. **aimrdy/pixel-worlds**
   - Upstream: https://github.com/aimrdy/pixel-worlds
   - Version: `0.1.0` (skill `pixel-worlds`)
   - Pinned commit: `6a45cad2c6d171f6ebcdc3279285c9bfb8f9ff08`
   - License: MIT License (Copyright (c) 2026 aimrdy, see `LICENSE`)
   - Concepts studied read-only and re-implemented clean-room offline:
     - Floating isometric cutaway cube geometry: ~11.5–15 units wide × 4.25 tall,
       four distinct cross-section caves/rooms (one per side) plus a living top
       scene. Strata stack (grass / soil / rock / bedrock) with animated water
       fall and hanging vine/leaf dressing.
     - Cel-outline drawn look (`src/engine/cel/`): 3-band ramp shading, inverted
       hull ink outline, fresnel rim, halftone shadow dotting, stylized sparks.
     - Pixel look (`src/engine/post.js` + `pixelart` quantization): low-res
       pixel-render-target enlarged by integer device pixel scale, ordered
       Bayer dithering, palette snapping, post outline/ambient shading, glow
       and rays.
     - Procedural modules: water (`liquid.js`), foliage (`foliage.js`), grass
       wind sway, spark particles (`sparks.js`, shapes star/dot/ring/paper/
       petal/puff), studio-floor light rays, dollhouse-style shrinking walls.
   - Excluded (not bundled): upstream WebGPU/TSL pipeline (OnSet renders
     offline via WebGL 2 + `three@0.187.0` already in the shared runtime
     pool), upstream CLI/skill scripts (`scripts/*.mjs`), `references/*.md`,
     `starter/`, Tauri desktop wrapping, upstream example worlds
     (`lighthouse`, `garden`) and upstream cover art.
   - Local clean-room rewrites (see `pixel-worlds/diorama-kit.js`):
     - Re-implemented floating cutaway cube builder with all-four-side
       caves, layered strata, deterministic seeded decoration, water/foliage/
       spark emitters as closed-form `f(t)` functions (zero `Math.random()`,
       zero wall-clock reads) so out-of-order HyperFrames seek is bit-stable.
     - Implemented cel-outline pass on top of shared `onset-fx/materials.js`
       (`createCelMaterial`, `createOutlineMesh`) and pixelart quantization
       as a deterministic WebGL 2 fragment pass (Bayer 4×4 ordered dither +
       palette-snap) reusing shared `onset-fx/post.js`.
     - Both pipelines reuse the single shared offline `three.module.js`
       from `assets/runtime/three/`; no duplicate copy is bundled here.
     - All posters rendered clean-room locally from the offline runtime.

2. **OnSet `onset-fx` Runtime & `three` shared pool**
   - License: MIT (see `assets/runtime/three/LICENSE` and
     `assets/runtime/onset-fx/`).
   - Mounted into each scene via `shared_runtimes: ["three", "onset-fx"]`,
     exactly like `shader3d-styles` and `papercraft-styles` — single
     `three.module.js` invariant holds across the whole OnSet asset tree.
