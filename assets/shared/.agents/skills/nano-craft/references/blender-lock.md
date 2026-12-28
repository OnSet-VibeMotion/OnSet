# Blender Pre-Render Shot Lock Reference

Inspired by NVIDIA NVlabs/nanolize (Apache-2.0). Read only when authoring or auditing Blender (`.blend`) shots.

## Safe Headless Invocation

Always launch Blender headless with script hardening and strict Python error propagation:

```text
blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python <script.py>
```

- `--disable-autoexec` blocks untrusted embedded scripts when reopening a saved `.blend`.
- `--python-exit-code 1` ensures Python exceptions exit non-zero instead of silently returning `0`.

## Pre-Render `onset blender lock` Discipline

Before launching a long sequence render, lock and validate the saved `.blend` (`onset blender lock`):

1. Reopen the saved file with autoexec disabled so in-memory state matches disk.
2. Calibrate linear render timing using 4 (warmup), 16, and 48 samples (`use_persistent_data=False`, `use_adaptive_sampling=False`), compute per-sample cost `per = max((t48 - t16) / 32, 1e-3)` and fixed overhead `fixed = max(t16 - 16 * per, 0)`, and confirm reachable samples `reach >= 64` within the frame budget.
3. Verify hard shot contract rules: non-black frame, resolution, FPS, camera zone, subject NDC framing, DOF floor, lens tolerance, `must_see` visibility share, motion, and absence of unsafe scripted drivers.
4. Export up to 5 unscaled `<=960px` 1:1 local crops (center, left, right, bottom, subject) alongside the `blend_sha256` seal.

## Checkpoints, Views & Fallback

- Snapshot before destructive lighting or shader edits with `onset blender checkpoint save` and restore atomically if a pass regresses.
- Inspect silhouette and layout read-only via `onset blender views` (6-view contact sheet without modifying the source `.blend`).
- Keep `bpy` automation clean-room and generated at runtime; do not copy GPL scripts or third-party BVH/font packs into the repo.
- If Blender is not installed, fall back cleanly to the Three.js Cinema PBR template rather than failing the film.
