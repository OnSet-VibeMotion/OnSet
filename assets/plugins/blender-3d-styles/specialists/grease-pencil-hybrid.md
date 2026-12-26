# Grease Pencil line art over 3D geometry

Use for 2D editorial contours, accents, and drawn annotations layered over real 3D meshes. Keep source geometry, generated ink, and hand-drawn accents in separate collections.

## Generated line-art stack

```python
import bpy
ink = bpy.data.grease_pencils.new('EditorialInk')
gp = bpy.data.objects.new('EditorialInk', ink)
bpy.context.collection.objects.link(gp)
line = gp.modifiers.new('Hero contours', 'LINEART')
line.source_type = 'OBJECT'
line.source_object = hero
line.target_layer = 'Hero'
line.radius = 0.0025  # Blender 5.x stroke radius, not legacy pixel thickness
line.opacity = 0.88
line.use_contour = True
line.use_crease = True
line.crease_threshold = 2.530727  # 145 degrees
```

Create the target layer before evaluating the modifier when required by the installed 5.x minor release. Keep exactly one Grease Pencil data block.

## Readability controls

- Start with silhouette and border lines; add crease/contour lines only where the 3D form becomes ambiguous.
- Use one source object or a named source collection. Exclude floor grids, cutters, lights, and hidden helpers from ink generation.
- Keep generated ink in Hero and Construction layers. Put manual arrows, circles, and accent strokes on an Overlay layer so a modifier rebuild cannot destroy them.
- Use flat, opaque dark ink for technical diagrams. Use a second warm/cool accent at roughly one-third the main visual weight, not a rainbow outline per part.
- Set GP material stroke and fill deliberately. Disable fill for pure contours and inspect stroke caps at delivery size.

## Camera and compositing

Lock the line-art camera before a hand-drawn pass. Generated ink is view-dependent: changing lens, shift, or camera pose changes occlusion and can make manual marks drift. Reproject annotations from world anchors when the camera must move.

For a strict 2D-over-3D finish, render the 3D scene and GP ink as separate view layers and composite ink last with Alpha Over. Keep AgX and exposure identical across layers; do not let a separate color transform make the ink unexpectedly gray.

## QA

Check first/middle/last camera frames at final resolution for silhouette breaks, ink around tiny bevels, accidental internal mesh lines, and occlusion pops. Export GLB for the 3D meshes only unless the target explicitly supports Grease Pencil; keep ink in the Blender render path or recreate it as deliberate browser geometry.
