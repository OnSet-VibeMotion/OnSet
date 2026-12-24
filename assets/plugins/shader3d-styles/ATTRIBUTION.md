# Attribution & License

This built-in style plugin ships two original offline 3D shader styles powered by OnSet's shared runtime pool:

1. **OnSet `onset-fx` Runtime & `shader3d-styles` Templates**
   - Author: OnSet Contributors
   - License: MIT License (see `LICENSE`)
   - Modules: `assets/runtime/onset-fx/{materials.js, post.js, vfx.js, stage-host.js, budget-guard.js, texture-cache.js}`
   - Templates: `templates/template-cel-3d.html`, `templates/template-iso-dither-3d.html`

2. **three.js & Curated ESM Addons**
   - Upstream: https://github.com/mrdoob/three.js
   - Version: `0.187.0`
   - License: MIT License (see `assets/runtime/three/LICENSE`)
   - Served from OnSet's single shared offline pool (`assets/runtime/three/`) and mounted via `shared_runtimes: ["three", "onset-fx"]` into scene `vendor/three/` and `vendor/onset-fx/`.

3. **Wave 12 Clean-Room Mechanism Studies**
   - `kajukabla/three-cinematic-dof`: optical CoC, aperture and anamorphic bokeh mechanisms; copyright 2026 kajukabla, MIT.
   - `maxliebscher/FireyJS`: object-local thermal volumes, advected combustion and exhaust mechanisms; copyright 2026 Max Liebscher and FireyJS contributors, MIT.
   - No upstream source, shader, texture, model or additional Three.js copy is bundled. Full notices: `assets/runtime/onset-fx/THIRD_PARTY_NOTICES.md`.
