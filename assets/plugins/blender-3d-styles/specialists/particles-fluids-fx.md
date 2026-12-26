# Deterministic particles and fluid FX caches

Use for repeatable bursts, spray, smoke, and liquid shots. Prefer procedural Geometry Nodes for short graphic bursts; use baked physics only when fluid detail is essential.

## Procedural burst without a physics cache

- Create emitter points once, in a fixed order. Store per-point `velocity`, `birth`, and `lifetime` attributes from an explicit seeded table.
- Use **Scene Time → Seconds**, subtract `birth`, divide by `lifetime`, and clamp to `[0,1]`.
- Position is `origin + velocity*t + 0.5*gravity*t²`; scale is `sin(pi*normalized_age)` for a clean birth/death envelope.
- Instance only while normalized age is between 0 and 1. Delete or scale expired points to zero.
- Set every random-looking value from a local deterministic integer hash of point Index and a documented shot seed. Never call unseeded Python `random` during render.

This route scrubs to any frame directly and needs no cache invalidation.

## Legacy particle burst

For a legacy emitter, set count, frame start/end, lifetime, physics, and `particle_systems[0].seed` explicitly. Use Newtonian physics with effector weights under control. Set the Point Cache frame range and bake it before rendering:

```python
scene = bpy.context.scene
scene.frame_start, scene.frame_end = 1, 96
scene.render.threads_mode = 'FIXED'
scene.render.threads = 8
ps = emitter.particle_systems[0]
ps.seed = 17
cache = ps.point_cache
cache.frame_start, cache.frame_end = 1, 96
with bpy.context.temp_override(scene=scene, object=emitter,
                             active_object=emitter, point_cache=cache):
    bpy.ops.ptcache.bake(bake=True)
bpy.ops.wm.save_mainfile()  # Persist the baked internal point cache in the .blend.
```

Save the `.blend` before baking to establish its path, then save it again immediately after baking as shown above. The internal cache is stored in that saved file; setting `cache.filepath` alone does not create a disk cache. Do not rename the emitter after the bake.

## Mantaflow liquid or smoke

1. Apply emitter scale; name flow, effector, and domain objects explicitly.
2. Set domain resolution, time scale, gravity, substeps, and every flow behavior before the final bake.
3. Set `cache_frame_start=1`, `cache_frame_end=96`, `cache_type='ALL'`, and `cache_directory='//cache/fluid_017'`.
4. Select and make the domain active, save the file, then run `bpy.ops.fluid.bake_all()` in background mode with `--python-exit-code 1`.
5. Reopen the saved file in a clean process and verify the final frame. A cache directory existing is not proof of a valid bake.

## Delivery invariants

Treat baked caches as immutable render inputs. Record Blender version, domain transform, resolution, seed/settings JSON, frame range, and a file digest manifest. Do not claim bit-identical fluid results across different Blender versions or hardware; verify the exact delivered cache visually and by digest.
