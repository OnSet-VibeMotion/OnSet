# Attribution & License

This built-in style plugin ships four original, 100% offline deterministic story-theater styles:

1. **OnSet Story Theater Runtimes & Templates (`story-theater-styles`)**
   - Author: OnSet Contributors
   - License: MIT License (see `LICENSE`)
   - Runtimes:
     - `story-theater/voxel-textures.js`, `voxel-character.js`, `voxel-world.js`, `onset-voxel-kit.js`
     - `story-theater/onset-clay-kit.js`
     - `story-theater/onset-noir-comic.js`
     - `story-theater/onset-watercolor-kit.js`
   - Templates:
     - `story-theater/template-voxel-3d.html`
     - `story-theater/template-clay-3d.html`
     - `story-theater/template-noir-2d.html`
     - `story-theater/template-watercolor-2d.html`
   - Asset Originality: All 16×16 block textures, 64×64 character skins, clay bump maps, halftone patterns, and watercolor paper textures are **100% procedurally generated offline** using deterministic seeded PRNG. No Mojang / Minecraft or other copyrighted third-party textures, fonts, audio, or models are included.

2. **Shared Offline 3D Runtimes (Mounted Only for 3D Styles)**
   - `three@0.187.0` + curated ESM addons (MIT License, `assets/runtime/three/LICENSE`)
   - `onset-fx` (MIT License, `assets/runtime/onset-fx/`)
   - `@pmndrs/klipp` / OnSet `CutsceneDirector` (MIT License, `assets/runtime/klipp/LICENSE`)
   - Served from OnSet's single shared runtime pool so only one `three.module.js` exists across the entire package and 2D styles carry zero 3D runtime overhead.

3. **Open-Source Algorithmic References**
   - See `THIRD_PARTY_NOTICES.md` for MIT-licensed open-source reference projects whose skeletal proportions, voxel face culling / AO algorithms, and watercolor edge-bloom techniques informed these original clean-room implementations.
