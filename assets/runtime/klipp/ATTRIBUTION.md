# Attribution & License — OnSet Klipp Multi-Camera Runtime

- **Upstream**: `@pmndrs/klipp@0.20.1` (`https://github.com/pmndrs/klipp`), MIT License, Copyright (c) 2026 Łukasz Kwas.
- **Bundled Math Dependency**: `math@0.0.0-canary-20261203-14f51529` (`https://github.com/pmndrs/math`), MIT License, Copyright (c) 2026 Isaac Mason.
- **Packaging Notes**:
  - `klipp-three.module.js` bundles `@pmndrs/klipp` core and `@pmndrs/klipp/three` only (no React / R3F / Vue / Tres), including `v0.20.0` Line-of-Sight primitives (`MeshObstaclesThree`, `DeoccluderExtension`, `DecolliderExtension`, `ShotQualityEvaluatorExtension`, `ClearShot`, `combineObstacles`) and `v0.20.1` velocity-continuous moving camera blends.
  - Keeps `three` as an external bare module import resolved via the scene `importmap` to OnSet's single shared `vendor/three/three.module.js`.
  - Patched two non-deterministic fallbacks (`BasicMultiChannelPerlinNoise` default seed `0` instead of `Math.random()`, and `impulses` fallback clock `0` instead of `performance.now()`) to preserve strict offline `hf-seek` determinism; `CutsceneDirector` binds an explicit deterministic simulation clock to its `ImpulseField`.
- **OnSet Cutscene Director**: `cutscene-director.js` (MIT License) adds deterministic fixed-timestep `hf-seek` stepping, declarative virtual camera rigs, native `MeshObstaclesThree` + `DeoccluderExtension` / `DecolliderExtension` / `ShotQualityEvaluatorExtension` / `ClearShot` Line-of-Sight avoidance, and structured occlusion telemetry on top of `KlippThree`.
