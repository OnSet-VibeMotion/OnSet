# Render, export, and HyperFrames QA

Always prove the cheapest representative frames before a full sequence. This applies to Cycles, EEVEE, GLB re-import, and the no-Blender Three.js fallback.

## 1. Preview proof and cost estimate

Render first/middle/last plus the visually most expensive frame at the delivery aspect ratio. Use reduced resolution and samples for layout, then at least one final-size proof for noise, fine contours, and material review.

Record the engine, device, resolution, view transform, output files, and measured seconds per image. If the optional upstream runner returns fields such as `engine`, `device`, `res`, `view`, `files`, or `sec_per_image`, read those values from its result JSON. Before launching the full range:

```text
estimated_seconds = sec_per_image × number_of_frames
```

Report that estimate before a long CPU/GPU job. A low-resolution proof is not a valid final-cost multiplier without measuring a final-size representative frame. For animation, test several consecutive frames to reveal shader compilation, simulation caches, persistent-data behavior, flicker, and motion-dependent cost.

- **Cycles:** use for path-traced reflections/refraction, indirect light, volumes, and final product realism. CPU is a valid fallback; record the actual device.
- **EEVEE:** use for fast proofs and Shader-to-RGB cel/NPR. It still needs a graphics context in background mode. Inspect screen-space reflections and shadows in motion.
- **Workbench:** useful for shape/contact-sheet proofs only; it cannot approve final materials or lighting.

Prefer PNG/EXR sequences for long jobs so missing frames can be resumed. Verify contiguous numbering, dimensions, alpha, color transform, and decode of any encoded preview.

## 2. Mode A — GLB to Three.js Cinema PBR

Export only the required collection and apply the chosen modifiers on an export copy. Record source and output paths, evaluated triangles, texture sizes, and animation range.

Re-import the GLB into a clean Blender scene or the actual browser stage and compare:

| Check | Evidence |
|---|---|
| Geometry | evaluated triangle count, silhouette, normals, no unexpected modifiers or instances lost |
| UV/textures | UV0/UV1 presence, packing, padding, color space, normal orientation, no missing images |
| Transform | real-world dimensions, unit scale, pivots, hierarchy, orientation |
| Materials | Principled metal/rough parity, alpha mode, transmission fallback, material slot names |
| Motion | skin weights, clip range, sampled joints/vertices at first/middle/last and worst reported frame |

In the OnSet scene, mount the single shared Three.js runtime, import `stage/` and use `createCinemaStage`. Put long-form typography in HTML, retain the asymmetric safe area, and expose `window.__ONSET_STAGE__` plus the Cinema telemetry for lookdev QA. Run the AAA lookdev check before accepting the shot.

## 3. Mode B — direct Blender frames to HyperFrames

Render a numbered lossless sequence into the scene's project-local assets. Wrap it in an `index.html` that maps `hf-seek` time to exactly one frame and uses `event.detail.waitUntil(...)` for image decode. Do not play frames with `requestAnimationFrame`, wall-clock time, audio elements, or uncontrolled video playback.

The style's normal engine contract is Three.js because hybrid and fallback scenes share that pipeline. A direct Blender wrapper must declare the intentional deviation in its first 50 lines:

```js
// onset-engine-deviation: threejs -> blender-cycles | reason: path-traced final frames rendered by Blender
```

Use `blender-eevee` as the replacement for EEVEE/NPR instead. This records why the scene contains no Three.js rather than weakening the global contract. Keep text as crisp HTML overlay when possible.

## 4. Final acceptance

- Inspect first/middle/last and tightest safe-area frames at 100% delivery size.
- Verify contact shadows, highlights, glass, cel-band stability, contour occlusion, and typography contrast.
- Re-render nonsequential timestamps and require identical output for deterministic Three.js scenes.
- Check `scene_lint`, engine contract, media probe, frame count, dimensions, FPS, and silence.
- Save the preview proof, `sec_per_image` estimate, export/re-import QA, and final render settings next to the working artifacts so another operator can reproduce the decision.

If Blender is unavailable at any point, switch to `blender-3d/template-fallback.html` relative to the installed style root; never fail the user's film solely because the optional backend is absent.

## 5. Low-turn craft & pre-render shot lock

For minimal-turn, deterministic look-dev and QA discipline, load `.agents/skills/nano-craft/SKILL.md` on demand (read only the matching single-stack reference: `references/blender-lock.md` or `references/lookdev-sheet.md`).

- Before a long sequence render, lock and calibrate the saved `.blend` via `onset blender lock` (`--disable-autoexec`, 4/16/48 linear timing calibration with `reach >= 64`, contract rules, up to 5 unscaled `<=960px` 1:1 crops, and `blend_sha256` seal).
- Inspect full-resolution detail without downscaling via `onset review lookdev <dir> --tiles`, and track every open defect or skipped check explicitly (`unverified != pass`) in `findings.json` via `onset review findings list|add|settle`.
