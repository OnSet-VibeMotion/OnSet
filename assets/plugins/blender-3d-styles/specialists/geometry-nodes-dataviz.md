# Geometry Nodes data visualization

Use for procedural bar/line/scatter charts, exact field arrays, and scrub-stable animated growth in Blender 5.x. Model in meters; keep data values separate from presentation scale.

## Deterministic point-array source

Create one point per datum and store values as a named float attribute. Never use random sampling for the primary data.

```python
import bpy
values = [0.18, 0.42, 0.31, 0.76, 0.58, 0.91]
mesh = bpy.data.meshes.new('ChartData')
mesh.from_pydata([(i * 0.16, 0, 0) for i in range(len(values))], [], [])
attr = mesh.attributes.new(name='value', type='FLOAT', domain='POINT')
attr.data.foreach_set('value', values)
chart = bpy.data.objects.new('ChartData', mesh)
bpy.context.collection.objects.link(chart)
```

Keep a second `FLOAT` attribute named `baseline` when negative values or a nonzero axis matter. Label strings belong in a separate deterministic text layout, not in numeric attributes.

## Bar-chart node recipe

Build this left-to-right in a Geometry Nodes group:

1. **Group Input Geometry → Realize Instances** (safe even when the input already contains points).
2. **Named Attribute** (`value`, FLOAT) → a **Math MULTIPLY** node whose second input is `height = 1.4`.
3. Multiply again by a Group input `growth` in `[0,1]`; keyframe `growth` at `0` on the reveal start and `1` on the reveal end. Use BEZIER with clamped handles or LINEAR for an exact count-up.
4. **Combine XYZ**: leave X/Y at zero and put the scaled value in Z. Feed it to **Set Position → Offset** so each bar grows from its baseline.
5. **Mesh Cube** (size `0.09, 0.09, 1`) → **Transform Geometry** (scale Z from the same scaled value; translation Z at half height) → **Instance on Points**.
6. Use the point index for stagger only: `Index × 0.07 s`, subtracted from **Scene Time → Seconds**, then **Map Range** clamped to `[0,1]`. This produces an exact delay without Python frame handlers.
7. **Realize Instances → Set Material → Group Output**. Realize before exporting GLB or measuring bounds.

For line charts, use **Mesh to Curve** on ordered points and **Curve to Mesh** with a small Circle profile. For scatter plots, map three named attributes through three Combine XYZ inputs and instance one shared sphere.

## Production checks

- Clamp negative heights deliberately; do not silently hide negative data.
- Put axis lines, units, and tick values in the scene at the same metric scale.
- Inspect first/middle/last reveal frames and the maximum-value frame. Ensure labels never scale with the bars.
- Export only after realizing instances; verify evaluated bounds and material slots in the target renderer.
