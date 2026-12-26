# AgX compositor film grade

Use for restrained halation, highlight glare, stable fine grain, and a subtle vignette after the lighting already works. Grade under the same view transform used for delivery.

## Blender 5.x node-group setup

Blender 5.x uses a compositing node group with an explicit group output:

```python
import bpy
scene = bpy.context.scene
scene.view_settings.view_transform = 'AgX'
scene.view_settings.look = 'AgX - Medium High Contrast'
scene.view_settings.exposure = -0.2
tree = bpy.data.node_groups.new('FilmGrade', 'CompositorNodeTree')
scene.compositing_node_group = tree
tree.interface.new_socket(name='Image', in_out='OUTPUT', socket_type='NodeSocketColor')
rl = tree.nodes.new('CompositorNodeRLayers')
rl.scene = scene
out = tree.nodes.new('NodeGroupOutput')
```

Do not add a legacy Composite output alongside the group output. Keep only one final output path.

## Deterministic chain

Connect **Render Layers → halation → glare → grain → vignette → Group Output**:

1. **Halation:** `CompositorNodeGlare`, `Type = 'Fog Glow'`, `Quality = 'High'`, `Threshold = 1.6`, `Size = 0.5`, `Strength = 0.06`. Tint only a deliberately separated highlight pass warm red-orange; never wash the entire frame orange.
2. **Glare:** a second Glare node, `Type = 'Streaks'`, `Threshold = 2.4`, `Streaks = 2`, `Streaks Angle = 0.785398`, `Fade = 0.90`, `Strength = 0.03`. Disable it for technical product shots where diffraction is not motivated.
3. **Grain:** create a `CLOUDS` texture named `Grain_17`, `noise_scale=0.003`, `noise_depth=0`, and a fixed offset `(0.17,0.31,0)`. Feed a Texture node to Mix RGB SOFT_LIGHT at factor `0.018–0.030`. Keep the texture fixed within a shot; animate offset only if deliberate fine temporal grain is required.
4. **Vignette:** Ellipse Mask (`width=0.92`, `height=0.86`) → Fast Gaussian Blur (`200–320 px` at 1080p) → Mix RGB MULTIPLY at factor `0.10–0.16`. Blur scale must be recomputed from delivery resolution, not copied between aspects.

```python
# Blender 5.x menu sockets take display names, not legacy enum identifiers.
glare = tree.nodes.new('CompositorNodeGlare')
glare.inputs['Type'].default_value = 'Fog Glow'
glare.inputs['Quality'].default_value = 'High'
glare.inputs['Threshold'].default_value = 1.6
glare.inputs['Strength'].default_value = 0.06
glare.inputs['Size'].default_value = 0.5
```

## QA

Inspect a neutral gray proof, a saturated practical, skin or product color, and the darkest frame. Halation must not erase small labels; grain must survive encoding without dancing in large blocks; vignette must not darken caption-safe margins. Save a before/after pair with identical exposure and camera.
