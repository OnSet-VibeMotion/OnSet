# Attribution & License — OnSet Klipp Multi-Camera Runtime

- **Upstream**: `@pmndrs/klipp@0.19.0` (`https://github.com/pmndrs/klipp`), MIT License, Copyright (c) 2026 Łukasz Kwas.
- **Bundled Math Dependency**: `math@0.0.0-canary-20261026-7c55d752` (`https://github.com/pmndrs/math`), MIT License, Copyright (c) 2026 Isaac Mason.
- **Packaging Notes**:
  - `klipp-three.module.js` bundles `@pmndrs/klipp` core and `@pmndrs/klipp/three` only (no React / R3F / Vue / Tres).
  - Keeps `three` as an external bare module import resolved via the scene `importmap` to OnSet's single shared `vendor/three/three.module.js`.
  - Patched two non-deterministic fallbacks (`BasicMultiChannelPerlinNoise` default seed `0` instead of `Math.random()`, and `impulses` fallback clock `0` instead of `performance.now()`) to preserve strict offline `hf-seek` determinism.
- **OnSet Cutscene Director**: `cutscene-director.js` (MIT License) adds deterministic fixed-timestep `hf-seek` stepping, declarative virtual camera rigs, and `ClearShot` raycast obstacle-avoidance camera groups on top of `KlippThree`.
