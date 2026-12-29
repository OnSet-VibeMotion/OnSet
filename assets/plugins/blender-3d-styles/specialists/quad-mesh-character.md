# Quad-mesh character topology and cheek/jawline turn-check

Use when modeling, retopologizing, or auditing stylized and semi-realistic humanoid characters in Blender 4.2+/5.x before rigging or GLB/VRM export. Clean-room workflow inspired by MIT `Somiona/OpenVibeModel`; no upstream source or mesh is bundled.

## All-quad topology invariants

- **Face loops first:** wrap closed concentric loops around each eye orbit, the mouth barrel, and the nasolabial bridge from nose wing around the chin. Keep loops continuous across the midline mirror plane.
- **Joint bend density:** place at least three tightly spaced edge loops around every primary hinge (shoulder deltoid, elbow, wrist, hip crease, knee, ankle) so linear skinning holds volume through 90–130° bends without collapsing.
- **Pole placement:** keep 5-edge (E) and 3-edge (N) poles on low-deformation flat zones (cheekbone flank, temple, outer jaw), never directly inside eyelid folds, lip corners, or elbow creases.
- **Zero triangles or n-gons in deformation zones:** confine unavoidable transition triangles only to rigid hidden caps (inner mouth socket, ear canal interior, boot sole), never across cheeks, jawline, brow, or limbs.
- **Even quad aspect ratio:** aim for roughly `1:1` to `1:1.6` quad proportions across hero surfaces; long sliver quads create visible specular pinching under AgX and toon shading alike.

## Cheek and jawline turn-check protocol

Run a deterministic multi-angle turn-check before locking any head sculpt or handing the mesh to rigging:

1. Capture orthographic or 85 mm checks at `0°` (front), `35°` (three-quarter), `60°`, `90°` (profile), plus `±20°` pitch sweeps.
2. Inspect first under neutral clay matcap (no albedo), then with a single hard key orbiting `45°` around the silhouette.
3. Verify the **cheek plane:** highlight wraps smoothly from the zygomatic arch down toward the corner of the mouth with no vertical creasing or sunken triangle pinch.
4. Verify the **jawline arc:** the mandible silhouette reads as one continuous curve from ear base to chin across `35°` and `60°` angles—no flat shelf, double bump, or stair-stepped shading break.
5. Verify the **symmetry seam:** midline vertices sit within `1e-5 m` of `X = 0` with zero inverted normals along the center edge loop.

## Read-only Blender bmesh topology audit

```python
import bpy, bmesh, json

obj = bpy.data.objects.get("CharacterBody")
if obj and obj.type == "MESH":
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    tri = sum(1 for f in bm.faces if len(f.verts) == 3)
    quad = sum(1 for f in bm.faces if len(f.verts) == 4)
    ngon = sum(1 for f in bm.faces if len(f.verts) > 4)
    poles = sum(1 for v in bm.verts if len(v.link_edges) not in (4,) and not v.is_boundary)
    midline_group = obj.vertex_groups.get("Midline")
    if midline_group is not None:
        midline_x = [
            abs(v.co.x)
            for v in obj.data.vertices
            if any(g.group == midline_group.index and g.weight > 0.0 for g in v.groups)
        ]
    else:
        midline_x = []
    midline_err = round(max(midline_x), 6) if midline_x else None
    midline_check = "checked" if midline_x else "unavailable_missing_midline_group"
    non_manifold = sum(1 for e in bm.edges if not e.is_manifold)
    bm.free()
    print(json.dumps({
        "mesh": obj.name,
        "quads": quad,
        "tris": tri,
        "ngons": ngon,
        "interior_poles": poles,
        "non_manifold_edges": non_manifold,
        "midline_vert_count": len(midline_x),
        "max_midline_drift_m": midline_err,
        "midline_check": midline_check,
    }))
```

Always open the `.blend` read-only with `--background --factory-startup --disable-autoexec` when auditing; never save inside the audit script.

## Rigging and GLB handoff checklist

- Freeze scale to `(1, 1, 1)` in Blender internal coordinates (`+Z` up, typically `-Y` forward). During export, distinguish export coordinates explicitly: glTF 2.0 and VRM 0.x export `+Y` up, `-Z` forward; VRM 1.0 (`VRMC_vrm`) exports `+Y` up, `+Z` forward.
- Clear custom split normals only when smoothing artifacts persist; preserve intentional hard creases on armor or hair ribbons.
- Verify mirrored vertex-group names (`.L` / `.R`) and confirm zero unweighted vertices before running `onset blender rig-audit`.
- Keep clean quad source mesh in a `Source_Quad` collection separate from decimated LODs so BlendShape edits never lose loop flow.
