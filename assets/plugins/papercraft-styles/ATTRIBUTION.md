# Attribution & License

This built-in style plugin bundles adapted runtime libraries from two MIT-licensed open-source projects:

1. **xikhar/papercraft**
   - Upstream: https://github.com/xikhar/papercraft
   - Version: `0.8.1` (2026-12-20)
   - Pinned commit: `0419b9c66057f4aa0a2a6e32846393755433b123`
   - License: MIT License (Copyright (c) 2026 Shikhar, see `LICENSE`)
   - Kept: `paperkit-2d.js`, `paperkit-3d.js`, `paper-motion.js`, `paper-life.js`, `lights.json`
   - Removed: `paper-sound.js`, `paper-music.js` (OnSet scene outputs are strictly silent; audio is handled by OnSet's voice/SFX/mix pipeline), gallery JPEGs, and Python capture scripts.
   - Local modifications:
     - Removed two optional `performance.now()` profiling calls inside `printCard()` in `paperkit-2d.js` so static determinism verification passes with zero real-clock reads.
     - Enhanced `paper-life.js` `reset()` to restore initial `night` state and added zero-dt `sync()` so out-of-order `seek(0)` refreshes frame-0 `InstancedMesh` transforms and counts without advancing simulation time.
     - Added the 2026-12-20 gallery guidance, six sound-paired film transitions, sightline review and loop-seam helpers in `paper-transitions.js` / `paper-review.js`; audio remains metadata for OnSet's offline mix pipeline.
     - Added deterministic HyperFrames seek adapters (`onset-papercraft-2d.js`, `onset-papercraft-3d.js`) and relative-path scene templates (`template-2d.html`, `template-3d.html`).

2. **three.js**
   - Upstream: https://github.com/mrdoob/three.js
   - Version: `0.187.0`
   - License: MIT License (see `assets/runtime/three/LICENSE`)
   - Served from OnSet's shared offline runtime pool (`assets/runtime/three/three.module.js`, single ESM file combining `build/three.module.js` and `build/three.core.js`) and mounted into 3D scenes at `papercraft/vendor/three/` via `shared_runtimes`, guaranteeing zero-CDN offline rendering with a single bundled copy across all 3D style plugins.
