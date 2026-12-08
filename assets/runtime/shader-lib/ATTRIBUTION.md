# Attribution & License — OnSet Offline GLSL Shader Library

- **Primary Inspiration & Curated Source**: `gokayfem/shader-skills` (`https://github.com/gokayfem/shader-skills`), MIT License, Copyright (c) 2026 gokayfem.
- **Mathematical Provenance** (all compatible MIT / public domain formulations):
  - SDF primitives & polynomial smooth boolean ops: Inigo Quilez formulations as adapted in `gokayfem/shader-skills` (MIT).
  - Portable sin-free float hashes (`hash12`, `hash22`, `hash33`): Dave Hoskins "Hash without Sine" (MIT).
  - 2D & 3D Simplex noise (`simplexNoise2`, `simplexNoise3`): Ashima Arts / Stefan Gustavson (MIT).
  - Sky gradient, exponential/height fog, dielectric Fresnel, and water wave dispersion: adapted from `gokayfem/shader-skills` (MIT).
  - Toon/cel shading, Fresnel rim lighting, and Bayer 4x4 ordered dithering: OnSet `onset-fx` / `shader-lib` (MIT).
- **Compatibility**: Every snippet is pure GLSL ES 1.00 / 3.00 compatible (works in both WebGL1 Three.js `ShaderMaterial` and WebGL2 `#version 300 es`), zero `sin()` hashes, and zero external dependencies.
