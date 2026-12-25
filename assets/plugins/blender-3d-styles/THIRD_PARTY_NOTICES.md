# Third-party notices

## EL4CTEO/blender-skills

- Upstream: https://github.com/EL4CTEO/blender-skills
- Curated at commit: `04fbfe6f4e93a9c9df623144e4ba64e43645a58b`
- Copyright (c) 2026 EL4CTEO
- License: MIT; the complete license is reproduced in `LICENSE`.

The four guides in this plugin are concise OnSet-specific adaptations of the upstream core workflow, hard-surface/PBR, lighting/camera, rendering/export and asset-QA guidance. The visual templates and integration code are original OnSet work. No upstream Python runner, Blender script, executable or model is bundled.

The built-in plugin intentionally curates two styles rather than duplicating the full upstream package. Installing the full `@el4cteo/blender-skills` package unlocks all **28 skills and 45 headless tools** automatically; the built-in guides and routing remain useful either way. Blender and that package are optional and retain their own requirements and licenses.

## OnSet shared runtimes

The fallback templates import the single shared `three@0.187.0` bundle, `onset-fx`, and the Wave 14 Cinema PBR `stage` runtime from OnSet's offline runtime pool. They do not bundle another Three.js copy, download a CDN script, or require Blender to render.
