# Geometry Nodes data visualization

Use for procedural bar/line/scatter charts, exact field arrays, and scrub-stable animated growth in Blender 5.x. Model in meters; keep data values separate from presentation scale.

## Deterministic point-array source

Create one point per datum and store values as a named float attribute. Never use random sampling for the primary data.

```python
import bpy
values = [0.18, 0.42, 0.31, 0.76, 0.58, 0.91]
mesh = bpy.data.meshes.new('ChartData')
points = [(i * 0.16, 0, 0) for i in range(len(values))]
edges = [(i, i + 1) for i in range(len(values) - 1)]
mesh.from_pydata(points, edges, [])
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
4. Keep the data points at their baseline. Put the scaled height `h` in a **Combine XYZ** Z input with X/Y set to `1`, then feed that vector to **Instance on Points → Scale**. This evaluates `h` separately on the point domain.
5. **Mesh Cube** (size `0.09, 0.09, 1`) → **Transform Geometry** with a constant **Translation Z = 0.5** and unchanged scale → **Instance on Points → Instance**. The shared cube therefore spans `[0,1]` before instancing and `[0,h]` afterward; do not offset the instance points by `h`.
6. Use the point index for stagger only: `Index × 0.07 s`, subtracted from **Scene Time → Seconds**, then **Map Range** clamped to `[0,1]`. This produces an exact delay without Python frame handlers.
7. **Realize Instances → Set Material → Group Output**. Realize before exporting GLB or measuring bounds.

For line charts, use the ordered adjacent edges created above: position each vertex from its `value`, then use **Mesh to Curve** and **Curve to Mesh** with a small Circle profile. The edges are required; a vertex-only mesh produces an empty curve. For scatter plots, map three named attributes through three Combine XYZ inputs and instance one shared sphere.

## Production checks

- Clamp negative heights deliberately; do not silently hide negative data.
- Put axis lines, units, and tick values in the scene at the same metric scale.
- Inspect first/middle/last reveal frames and the maximum-value frame. Ensure labels never scale with the bars.
- Export only after realizing instances; verify evaluated bounds and material slots in the target renderer.
