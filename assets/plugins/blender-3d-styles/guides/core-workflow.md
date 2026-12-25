# Blender core workflow for OnSet

Curated from `EL4CTEO/blender-skills` (MIT). Blender is optional: if it is absent, use `templates/template-fallback.html` and the Three.js Cinema PBR path instead of blocking the film.

## 1. Probe before routing

```bash
onset blender check --json
```

Choose Blender only when the probe reports a usable binary and version. Set `BLENDER_EXE` when the application is not on `PATH`. Do not treat the presence of the npm skills package as proof that Blender itself works.

- **Mode A — hybrid:** model and export GLB in Blender, then animate the asset in Three.js Cinema PBR with HTML typography.
- **Mode B — direct:** render Cycles/EEVEE frames in Blender, then wrap the frames as a HyperFrames scene.
- **Fallback:** with no Blender, build the scene using the bundled offline Three.js template and `createCinemaStage`.

## 2. Headless run contract

The OnSet adapter exposes `onset blender run`; the upstream full package exposes its `run_in_blender.py` runner. Both preserve the same important ideas: inspect the result JSON as well as the process status, use a new process for each invocation, and pass the returned saved file to the next step.

```bash
onset blender run --empty --script scene.py
onset blender run --blend input.blend --script edit.py --save output.blend
```

- `--empty` starts without factory startup objects.
- `--blend input.blend` opens an existing scene; never overwrite the only source copy.
- `--save output.blend` persists edits. Later commands must open that returned file because prior process memory is gone.
- Keep runner flags before the tool/script argument separator when using the full upstream runner; consult the tool's own JSON schema after the separator.

| Exit | Meaning | Action |
|---|---|---|
| `0` | Blender ran and returned a result | Read fields such as `pass`, `files`, `saved`, `device`, and `sec_per_image`; success is not implicit QA. |
| `1` | Script, Blender, or required output failed | Read the error and missing artifact; fix before rendering more frames. |
| `2` | Request could not be resolved or Blender could not start | Check `BLENDER_EXE`, arguments, installation, and headless graphics support. |
| `3` | `--require-pass` received a result without `pass=true` | Inspect the reported failed frames/checks; do not convert it into a generic launch error. |

## 3. Full upstream interoperability

Install the complete MIT package when the task needs more than the two curated styles:

```bash
npx @el4cteo/blender-skills --project .
```

That package provides 28 skills and 45 headless tools, including sculpting, retopology, Geometry Nodes, rigs, animation, simulation, compositing, camera framing, rendering, export pipelines, and asset QA. Its documentation and version support matrix remain authoritative. OnSet's `blender-3d-styles` guides, saved `.blend` files, GLB assets, PNG/EXR sequences, and QA reports are ordinary interoperable artifacts; there is no private scene format.

## 4. Scene hygiene

1. Record the delivery resolution, FPS, frame range, camera, unit scale, and source `.blend` path before editing.
2. Use descriptive collections and object names. Keep cameras, lights, helpers, products, and environments separate.
3. Apply transforms deliberately; do not flatten modifiers that still need art direction.
4. Pack textures or use project-relative paths. Keep credentials out of Python, scenes, logs, and renders.
5. Save a new checkpoint before destructive retopology, simulation baking, or export optimization.
6. Check both the JSON result and the actual artifact. An old PNG or GLB already on disk is not evidence of a successful new run.
