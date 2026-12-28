---
name: nano-craft
description: "Low-turn deterministic craft workflow for OnSet scenes: declarative shot tables, single-stack on-demand references, contact-sheet look-dev, <=960px unscaled tile inspection, and findings closure."
---

# Nano Craft (On-Demand Low-Turn Skill)

Inspired by NVIDIA NVlabs/nanolize (Apache-2.0).

Multi-turn video runs spend **95%+ of total tokens on `turns × context_size`**, not code output. Optimize for **few turns, compact context, and zero quality loss**—never fake line-golf, never drop brief requirements, and never silently swallow errors.

## 1. Load Exactly One Stack Reference

Before writing or auditing code, read **only** the reference matching the active task. Never preload unrelated stacks.

| Task / Stack | Reference |
|---|---|
| Three.js / WebGL capture, shaders, fast readback | `references/threejs-capture.md` |
| Blender pre-render shot lock, timing calibration, checkpoints | `references/blender-lock.md` |
| Audio length parity, bounds, double-run determinism, peak ceiling | `references/audio-parity.md` |
| Contact-sheet look-dev, `<=960px` unscaled tiles, findings closure | `references/lookdev-sheet.md` |

## 2. Declarative Spec & Minimal Topology

1. **Read fixed specs once**: treat `frame.md` (`width_px`, `height_px`, `fps`) and `scene.json` (`duration_seconds`) as literal source of truth. Compute exact `N_FRAMES = Math.round(DUR * FPS)` and `N_SAMPLES = Math.round(DUR * SR)` (never rely on `-shortest` or `apad` to mask A/V drift).
2. **One table drives the piece**: express shots, camera zones, palettes, captions, and cues as a single declarative table (`SHOTS = [...]`, `PROPS = [...]`) rather than duplicating scripts or shaders per act.
3. **Reuse shared runtimes & helpers**: import OnSet's single shared `./vendor/three/three.module.js` and existing runtime kits; extract a shared helper on the second repetition. Keep source modules cohesive and strictly `<= 400` lines.
4. **No dead scaffolding**: keep previews and temp crops in scratch directories, remove unused imports/constants before final render, and leave CLI/MCP contracts untouched.

## 3. Selective Defensive Floor

Skip unreachable internal checks, but **always** enforce these four invariants:

1. **Determinism**: fixed PRNG seeds, pure `t`-driven `hf-seek` evaluation, no wall-clock calls, no `Math.random()`, no `requestAnimationFrame` in render paths.
2. **Audio bounds & exact parity**: clamp writes within `[0, N_SAMPLES)`, reject `NaN`/`Inf`, require non-silent peak and headroom below `-1.0 dBTP`.
3. **Loud failures**: surface shader compile errors, WebGL context loss, subprocess non-zero exit codes, and Blender `--python-exit-code 1` immediately.
4. **Zero silent skips**: an unmeasured, timed-out, or skipped check is recorded as `unverified` in `findings.json`, **never** treated as a pass.

## 4. Low-Turn Verification Loop

Follow this fixed sequence instead of inspecting 10+ solo frames across separate turns:

1. **One environment check**: verify required tools/paths once (Blender optional; fall back to Three.js when absent).
2. **Zero-render preflight**: run `onset review argus <dir>` (automatically invokes `cut-geometry` jump-cut / 180-degree axis / `must_see` checks and monotonic `readings` reversal checks via `plan-lint`).
3. **1–2 contact-sheet look-dev passes**: render 6–8 keyframes across acts into a single labeled contact sheet (`onset review lookdev <dir> --sheet-out review/sheet.png`), fix framing/occlusion/lighting defects in one batch, and inspect once more.
4. **Full-resolution `<=960px` tile inspection**: add `--tiles` (`--tiles-out review/tiles`) when auditing fine typography, shadows, contact seams, or PBR detail. Inspect balanced unscaled tiles (`edge <= 960px`) and track `seen_pixels / total_pixels`.
5. **Findings closure ledger**: log defects and gaps with `onset review findings add`, query open/unverified items with `onset review findings list`, and settle with `onset review findings settle` (`open -> note | repair | dismissed | explained | left` with append-only `history`).
6. **One full render, long waits, one final QA**: run the final render once, poll at long intervals (`90–120s`) rather than tight loops, then run final media probe + contact sheet + 1:1 text crop in a single verification step.

## 5. StageContract Spatial-Temporal Fields (Optional)

When authoring `stage.json` contracts for multi-shot consistency, opt into these backward-compatible fields:

- `must_see`: visible subject IDs (or objects with `mode`, `min_share`, `box`, `frames`) checked against frustum projection.
- `camera_zone`: allowed camera bounding box (`[min, max]` or `{ min, max, tolerance_m }`).
- `readings`: monotonic values (`run`, `from`, `to`, `order: up | down | any`, `unit`, `slack`, `reset`) preventing backwards clocks, counters, or gauges.
- `compose`: millimeter-level geometric relations (`clear | touch | slide` with optional `gap_mm`, `depth_mm`, `slide_mm`, `move_by`, `window`).

## 6. Quick CLI Commands

Run these directly in the project workspace (no custom wrappers needed):

```text
# 1) Zero-render preflight (cut-geometry + monotonic readings + determinism)
onset review argus <dir> --mode preflight

# 2) Contact-sheet look-dev + unscaled <=960px tiles
onset review lookdev <dir> --sheet-out review/sheet.png --tiles --tiles-out review/tiles

# 3) Findings closure ledger (explicitly record gaps instead of skipping)
onset review findings add --ledger findings.json --source qc --shot S1 --key flicker --text "Lamp flickers"
onset review findings add --ledger findings.json --source tile --shot S2 --key r0_c1 --text "Skipped tile" --unverified --why "timeout"
onset review findings list findings.json --state open
onset review findings settle qc:S1:flicker --ledger findings.json --state explained --by rule --why "planned strobe"
```

## 7. Anti-Patterns to Avoid

- Viewing 10+ full-size solo frames across separate turns instead of 1 labeled contact sheet plus targeted `<=960px` tiles.
- Relying on downscaled thumbnails alone to approve fine typography, contact shadows, specular seams, or hairlines.
- Using `-shortest`, `apad`, or silent `try/catch` blocks to hide A/V length drift, WebGL errors, or Blender Python failures.
- Treating a skipped, timed-out, or unmeasured check as `pass` instead of logging it as `unverified` in `findings.json`.
- Preloading unrelated stack references or duplicating `./vendor/three/three.module.js`.
- Tight-loop polling during long renders instead of `90–120s` intervals.

## Offline Render Budget (Anti-Self-Downgrade)

Inspired by `thesylenus/compute-belief` (MIT / CC BY 4.0). OnSet renders are **offline headless frame-by-frame encodes**, never real-time 60fps interactive apps on an assumed integrated GPU. Never silently degrade final render quality:

1. **Samples**: never slash Blender Cycles/EEVEE samples (`< 32` SPP) or disable denoising assuming CPU or integrated-GPU slowness.
2. **MSAA & resolution**: preserve full target resolution, `antialias: true`, and `4x–8x` HDR MSAA (`createCinemaStage`); never lower pixel ratio below `1` or downsample final frames.
3. **Shadows**: keep `shadowMap.enabled = true`, `PCFSoftShadowMap`, `>= 1024` shadow maps, and contact shadows; never disable shadows "to keep it light".
4. **PBR & IBL**: keep `MeshPhysicalMaterial` / `enforceScenePBR` and PMREM IBL; never swap in `MeshBasicMaterial` or `MeshLambertMaterial` as a performance fallback.
5. **Post-processing**: keep AgX/ACES tone mapping, subtle bloom, and cinematic DoF intact; use explicit `--preview` for fast drafts instead of weakening the final render path, and run `auditOfflineRenderQualitySource` to catch accidental downgrades.

## 8. Clean-Room Note

All guidance here adapts single-machine low-turn workflow discipline for OnSet. Do not vendor external fonts, mocap BVH files, binary asset packs, or GPL scripts into a project or repository.
