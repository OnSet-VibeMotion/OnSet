# Three-point cinema lighting with practicals and volumetric rays

Use for a readable cinematic key/fill/rim hierarchy, visible motivated practicals, and restrained world-volume god-rays. All light values below assume a 2–4 m hero scene and Cycles.

## Repeatable rig

```python
import bpy
from mathutils import Vector

def area(name, xyz, watts, size, rgb, target=(0, 0, 1)):
    data = bpy.data.lights.new(name, 'AREA')
    data.energy, data.shape, data.size, data.color = watts, 'DISK', size, rgb
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.location = xyz
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat('-Z', 'Y').to_euler()
    return obj

area('KEY_softbox', (-3, -4, 5), 900, 3.0, (1.0, 0.82, 0.66))
area('FILL_cool', (4, -2, 2.5), 180, 3.5, (0.62, 0.78, 1.0))
area('RIM_strip', (1.5, 3, 4), 1100, 2.0, (0.78, 0.88, 1.0))
```

Start with key:fill approximately 5:1, then adjust for the subject. The rim is for separation, not a second front key. Use a rectangular strip instead of DISK for product edges.

## Practical and god-ray motivation

- Give the visible practical mesh an emission strength of `3–6`; add a co-located POINT light at `20–60 W`, radius `0.03–0.08 m`. The mesh alone should not carry all scene illumination.
- Add one SPOT behind a doorway, slatted cutter, or off-camera flag. Start at `700 W`, spot size `35°`, blend `0.3`, shadow soft size `0.02 m`.
- God-rays need occlusion and a volume, not extra glare. Place the cutter outside the hero collection and confirm its shadow reaches the volume.

## World volume and AgX

Use a closed atmosphere cube for bounded interiors; use World volume only when an infinite haze is intentional. For a cube, add **Principled Volume** to its material Volume input: density `0.015`, color `(0.72,0.80,0.90)`, anisotropy `0.45`. For World volume, use **Volume Scatter** at density `0.004–0.010` and keep World surface strength near `0.12`.

```python
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 128
scene.cycles.use_denoising = True
scene.view_settings.view_transform = 'AgX'
scene.view_settings.look = 'AgX - Medium High Contrast'
scene.view_settings.exposure = -0.35
scene.view_settings.gamma = 1.0
```

Increase samples for the final proof, not volume density to hide noise. Compare first/middle/last animation frames for flicker. Protect practical color and rim detail with exposure; do not repair weak lighting by clipping everything to white.
