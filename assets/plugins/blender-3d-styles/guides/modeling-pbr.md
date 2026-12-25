# Modeling, PBR, UVs, and baking

Use this guide for `blender-3d/blender-product-cycles`. It distills the MIT upstream hard-surface, retopology/UV, PBR, baking, optimization, and asset-QA skills into an OnSet delivery checklist.

## Hard-surface stack

Build the silhouette before surface noise. A useful mechanical stack is:

1. **Primary forms:** block the product at real scale, with meaningful named parts and a stable origin.
2. **Boolean cuts:** use simple cutters for vents, seams, sockets, and panels. Keep cutters in a hidden, named collection while iteration is likely.
3. **Bevel:** add a small width appropriate to scale and 2–4 segments. The bevel is what catches the softbox highlight; an unbeveled box is not a finished industrial product.
4. **Normals:** use weighted normals or an equivalent controlled-normal workflow after the bevel. Inspect curved transitions at delivery size rather than trusting solid view.
5. **Secondary detail:** screws, gaskets, labels, part gaps, and molded texture establish scale. Remove detail that cannot survive the final pixel budget.

Keep the editable source and export copy separate. Apply destructive modifiers only on the copy, then inspect the result. Preserve deliberate asymmetry and moving-part pivots for later Three.js animation.

## Principled BSDF PBR

Use Principled BSDF as the common interchange language:

- Set base color in sRGB-authored textures, and normal/roughness/metallic/AO data as non-color data.
- Reserve metallic for actual metals. Painted metal is usually a dielectric coating over a metal substrate, not a uniform metallic paint value.
- Use roughness variation, subtle bump/normal detail, edge wear, and decals to avoid perfect CG surfaces.
- Keep glass, transmission, IOR, clearcoat, and emission physically motivated. Verify alpha separately from transmission.
- Give every material a stable, unique name. Blender-to-GLB supports the core metal/rough workflow; exotic node graphs must be baked or rebuilt deliberately in Three.js.

For the fallback, use Wave 14 `createPBRMaterial` presets and the same albedo/roughness/normal intent. `createCinemaStage` supplies the shared AgX and IBL pipeline; do not create a second Three.js bundle.

## UVs and texel density

1. Mark seams around natural hidden boundaries and unwrap each export mesh.
2. Keep texel density consistent across similarly prominent parts; hero labels and touch surfaces may receive more.
3. Leave padding for mipmaps and baking dilation. Avoid unintended overlaps; deliberately repeated tiling UVs must be documented.
4. Check UV0 and any AO/lightmap UV1 separately. Ensure every exported mesh has the required UV set.
5. Inspect normal-map handedness after re-import, especially on mirrored parts.

## Baking

Bake from a named high-poly source to a named low-poly target with an explicit cage or ray distance. Bake normal, AO, curvature/ID, and packed roughness/metallic maps only when the target renderer needs them. Use sufficient texture resolution and padding, then read the baked maps back at delivery scale.

A bake is not successful merely because a file exists. Look for cage intersections, skewed normals, triangular artifacts, missing islands, color-space mistakes, and seams. Keep the source, cage settings, and map versions reproducible.

## Export QA budget

Before export, record evaluated triangle count, material count, texture dimensions, dimensions in meters, skin/motion requirements, and the intended Three.js draw-call budget. Re-import the GLB into a clean scene or browser and compare:

- silhouette and evaluated triangles;
- UV presence, orientation, and texture color space;
- pivots, hierarchy, scale, and transforms;
- material slots and transparency;
- skin weights and sampled animation when applicable.

Mode A may simplify geometry for WebGL. Mode B can retain expensive geometry for Cycles, but still needs preview-proof timing and framing QA.
