# Third-party notices

## EL4CTEO/blender-skills

- Upstream: https://github.com/EL4CTEO/blender-skills
- Curated at commit: `04fbfe6f4e93a9c9df623144e4ba64e43645a58b`
- Copyright (c) 2026 EL4CTEO
- License: MIT; the complete license is reproduced in `LICENSE`.

The four guides in this plugin are concise OnSet-specific adaptations of the upstream core workflow, hard-surface/PBR, lighting/camera, rendering/export and asset-QA guidance. The visual templates and integration code are original OnSet work. No upstream Python runner, Blender script, executable or model is bundled.

The built-in plugin intentionally curates two styles rather than duplicating the full upstream package. Installing the full `@el4cteo/blender-skills` package unlocks all **28 skills and 45 headless tools** automatically; the built-in guides and routing remain useful either way. Blender and that package are optional and retain their own requirements and licenses.

## Clean-room specialist craft and cutaway studies

The following upstream projects were used only as high-level mechanism references. The specialist guides, pose/contact mathematics, backend router, and browser runtime are original OnSet clean-room implementations; no upstream source, executable, model, texture, or other asset is copied or redistributed.

### arjun988/blender-skills

- Upstream: https://github.com/arjun988/blender-skills
- License: MIT, copyright the upstream contributors.
- Scope: specialist workflow topics and production-checklist organization.

### mromidev/claude-blender-skills

- Upstream: https://github.com/mromidev/claude-blender-skills
- License: MIT; Copyright (c) 2026 Mr omi.
- Scope: concise, on-demand Blender craft guidance and agent retrieval patterns.

### remi-kailli/blender-procedural-animation-skill

- Upstream: https://github.com/remi-kailli/blender-procedural-animation-skill
- License: MIT, copyright the upstream contributors.
- Scope: procedural acting, quaternion continuity, and contact-validation concepts.

### cyfcyfff/3d-cutaway-explainer

- Upstream: https://github.com/cyfcyfff/3d-cutaway-explainer
- License: MIT; Copyright (c) 2026 cyfcyfff.
- Scope: scientific cutaway presentation and explanatory callout concepts.

### Sandflow-ai/sand3d

- Upstream: https://github.com/Sandflow-ai/sand3d
- License: Apache License 2.0, copyright the upstream contributors.
- Scope: declarative 3D primitive construction concepts.

### viettranx/3dviz-pro-max

- Upstream: https://github.com/viettranx/3dviz-pro-max
- License: MIT; Copyright (c) 2026 Viettranx.
- Scope: projected visualization labels and interactive 3D explanation concepts.

### yuhwanjun/blender-ink

- Upstream: https://github.com/yuhwanjun/blender-ink
- License: MIT, copyright the upstream contributors.
- Scope: East Asian ink wash Grease Pencil, EEVEE tonal ramp, and procedural xuan paper concepts for `blender-ink-wash`.

### Somiona/OpenVibeModel

- Upstream: https://github.com/Somiona/OpenVibeModel
- License: MIT, copyright the upstream contributors.
- Scope: clean quad-mesh character topology rules and cheek/jawline turn-check concepts documented in `specialists/quad-mesh-character.md`.

### saturday06/VRM-Addon-for-Blender

- Upstream: https://github.com/saturday06/VRM-Addon-for-Blender
- License: MIT, copyright the upstream contributors.
- Scope: VRM 1.0/0.x import/export, BlendShape viseme, and SpringBone pipeline concepts documented in `specialists/vrm-avatar-pipeline.md`. The add-on itself is detected read-only when user-installed and is not bundled.

### Poly Haven (CC0-1.0)

- Catalog: https://polyhaven.com / https://api.polyhaven.com
- License: CC0-1.0 (public domain dedication).
- Scope: optional runtime asset search and content-addressed local cache client only; no Poly Haven assets are bundled or redistributed in OnSet.

## OnSet shared runtimes

The fallback templates import the single shared `three@0.187.0` bundle, `onset-fx`, and the Wave 14 Cinema PBR `stage` runtime from OnSet's offline runtime pool. They do not bundle another Three.js copy, download a CDN script, or require Blender to render. `assets/runtime/cutaway-callouts.js` likewise receives the host's existing THREE namespace and contains no Three.js bundle, imports, network requests, or new dependencies.
