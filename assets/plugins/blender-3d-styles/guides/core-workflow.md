# Blender core workflow for OnSet

Curated from `EL4CTEO/blender-skills` (MIT). Paths in this guide are relative to the installed style root. Blender is optional: if it is absent, use `blender-3d/template-fallback.html` and the Three.js Cinema PBR path instead of blocking the film.

## 1. Probe before routing

```bash
blender --version
```

Use `blender` when it is on `PATH`; otherwise invoke the installed executable directly. The optional Desktop setup card discovers standard install locations and honors `BLENDER_EXE`, but a terminal probe still runs that executable's own `--version` command. Choose Blender only after this check succeeds. Do not treat the presence of the npm skills package as proof that Blender itself works.

- **Mode A — hybrid:** model and export GLB in Blender, then animate the asset in Three.js Cinema PBR with HTML typography.
- **Mode B — direct:** render Cycles/EEVEE frames in Blender, then wrap the frames as a HyperFrames scene.
- **Fallback:** with no Blender, build the scene using the bundled offline Three.js template and `createCinemaStage`.

## 2. Headless run contract

The built-in integration uses Blender's own command line; no OnSet-specific adapter is required. The optional upstream full package also exposes its `run_in_blender.py` runner. In either workflow, inspect output as well as process status, use a new process for each invocation, and open the newly saved file in the next step.

```bash
blender --background --factory-startup --python-exit-code 1 --python scene.py
blender --background input.blend --python-exit-code 1 --python edit.py
```

- `--background` runs without opening Blender's UI; EEVEE still needs a working headless graphics context.
- `--python-exit-code 1` must precede `--python` so a Python exception exits nonzero instead of looking like a successful render.
- `--factory-startup` bypasses customized startup state. Have `scene.py` clear default objects when the scene must start empty.
- `input.blend` opens an existing scene; never overwrite the only source copy.
- Each Python script must save its own output with `bpy.ops.wm.save_as_mainfile(filepath=...)`. Later commands must open that saved file because prior process memory is gone.
- When using the full upstream runner, keep its options before the tool/script argument separator and consult its own JSON schema for arguments after the separator.

Check the process exit code, stdout/stderr, and the actual new artifact. When using the upstream runner, also inspect its result JSON and only the fields that runner actually returns. A zero exit code or an old PNG/GLB already on disk is not evidence of successful QA.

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
