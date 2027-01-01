# 8GB Cycles tuning and the three-state cut-through

Use before a long Cycles render on an 8GB GPU, and when a mechanism shot must move from a finished beauty frame through clay into wireframe. Clean-room workflow inspired by MIT `Hash-7777/frontier_blender_skill`; no upstream source is copied.

`onset blender render --vram-profile 8gb` applies the same ceilings from the engine preset. `16gb` raises them. `auto` leaves the scene untouched.

## 8GB memory ceilings

| Knob | 8GB | 16GB | Why |
|---|---|---|---|
| Adaptive sampling | on, threshold `0.01` | on, threshold `0.005` | Stop samples once the tile is quiet |
| Tiling | `use_tiling` or `use_auto_tile`, tile `256` | tile `512` | Keep the working set inside VRAM |
| Persistent data | off | leave unchanged | Avoid a RAM spike between frames |
| Total bounces | `8` (diffuse/glossy `3`, transmission `4`, volume `1`) | `12` | Indirect light is the usual memory leak |
| Texture limit | viewport and final render `1024`, Simplify on | `2048`, Simplify on | Cap 4K/8K maps before the final render. Other Simplify knobs stay at full quality |
| Denoiser | OptiX when that backend is active, otherwise OIDN | same pairing | A paired denoiser lets the sample count stay low |

```python
scene.cycles.use_adaptive_sampling = True
scene.cycles.adaptive_threshold = 0.01
scene.cycles.max_bounces = 8
scene.cycles.diffuse_bounces = 3
scene.cycles.glossy_bounces = 3
scene.cycles.transmission_bounces = 4
scene.cycles.volume_bounces = 1
scene.cycles.texture_limit = '1024'
scene.cycles.texture_limit_render = '1024'
scene.render.use_simplify = True
scene.render.simplify_subdivision_render = 6
scene.render.simplify_child_particles_render = 1.0
scene.render.simplify_volumes = 1.0
scene.cycles.tile_size = 256
scene.render.use_persistent_data = False
```

Set the device first (`optix`, `cuda`, `metal`, or CPU fallback), then the VRAM profile. Do not turn persistent data back on to "speed up" an 8GB preview; the next frame is what runs out of memory. If the beauty frame still swaps, drop the render to 75% and keep the 1024 texture limit rather than raising samples.

## Live / beauty, clay, wireframe

Build one camera and one light rig. The three states are material overrides, not three scenes.

1. **Live / beauty (hold 24 frames).** Approved Principled materials, AgX view transform, and the final exposure. This is the state a reviewer must accept before the cut-through starts.
2. **Clay (12-frame mix, then hold 18).** Add a single clay material, base color `(0.72, 0.70, 0.66)`, roughness `0.55`, specular `0.25`. Drive a Mix Shader factor from `0` to `1` with AUTO_CLAMPED Bezier keys. Keep the same lights so form reads the same as the beauty frame.
3. **Wireframe (12-frame mix, then hold).** Prefer a Viewport Display wire overlay or a Wireframe modifier at thickness `0.002` that is shown only in the third state. Do not switch the camera or the world background during the mix.

Name the markers `CUT TO beauty`, `CUT TO clay`, and `CUT TO wire` so `onset blender audit-cameras` samples those frames. Run the audit at the default `2.0 m` clearance before the beauty render; a wall inside that distance will not become easier to read in clay or wire.

## Photographer-angle critic

Check the beauty, clay, and wire states at the same three angles before rendering the full range:

- **Establishing:** the whole mechanism fits with margin, and the cut plane does not clip the label or the hero joint.
- **Three-quarter:** the key light still explains the silhouette after the clay override. If the clay frame goes flat, move the fill, do not raise the roughness further.
- **Profile / section:** the cut face is one clean plane. Wire thickness stays thinner than the smallest part, and the wire does not crawl across the cut edge.
- **Exposure:** AgX highlight on the beauty frame is below clipping. The clay frame uses the same exposure; do not auto-expose between states.
- **Continuity:** focal length, camera transform, and world strength are identical across the three states. Animate only the mix factor and the wire visibility.
- **Memory:** the 8GB preset is still on for the beauty frame. Clay and wire can use the same preset; they are not an excuse to disable the texture limit.

Reject the shot if any state hides the part the narration is naming, if the wireframe changes the camera, or if the beauty frame required persistent data to finish.
