# Studio lighting, AgX, and editorial camera framing

This guide applies to both built-in styles, with different finish targets: photographic Cycles for `blender-product-cycles`, and EEVEE/Grease Pencil NPR for `blender-npr-grease-pencil`.

## HDRI softbox lookdev

Start with a neutral studio rig and change one variable at a time:

1. **Environment:** use a known HDRI or a procedural studio environment for broad reflections. Rotate it to reveal the product's defining edge.
2. **Key softbox:** large relative to the subject, positioned to describe the main planes. Bigger sources make gentler gradients; smaller sources make harder edge highlights.
3. **Fill:** preserve dark-side material information without flattening the key-to-fill ratio.
4. **Rim/strip:** separate the silhouette from the backdrop and reveal bevels. Do not use bloom to repair a weak lighting design.
5. **Ground:** use a cyclorama or real floor with contact shadows. Keep unwanted helper cards out of camera and QA subject collections.

For metal and glass, the reflected card shapes are the image. Inspect them in a Cycles proof rather than evaluating only material nodes. EEVEE previews need a separate check for reflection probes, shadow stability, and screen-space limitations.

## Color management

- Prefer **AgX** for photographic highlight roll-off, saturated practical lights, and product cinematography.
- Match view transform, look, exposure, and output color space across preview and final. Do not approve a preview under Standard and switch to AgX only for delivery.
- Set exposure after lighting is coherent. Retain highlight color and shadow separation; avoid broad clipped white patches.
- Use denoising conservatively and inspect small labels, bevels, hairline contours, and motion for smearing.
- Three.js Mode A uses `createCinemaStage` with AgX, shared IBL, restrained selective bloom, and the same overall light direction. It is a visual continuation, not a claim to reproduce Cycles path tracing.

## Asymmetric safe-area camera

Editorial framing reserves empty space before the render, not after typography is placed. Define the subject collection separately from floors, lights, cameras, and helpers.

### 16:9 headline layout

A common product composition keeps the subject in the left 58–64% and reserves the right 30–36% for a headline. In normalized left/bottom/right/top coordinates, a starting subject safe rectangle is:

```text
L=0.06  B=0.10  R=0.64  T=0.90
```

Use a 60–85 mm product lens for restrained perspective, or an orthographic camera for technical elevations. Fit against all representative animation frames, including rotating parts and camera moves. The title zone needs low-detail background and sufficient contrast, not merely an absence of geometry.

### 9:16 headline/caption layout

Keep the product in the middle band, reserve the upper area for the headline and the lower 15–22% for captions. A starting subject rectangle is:

```text
L=0.08  B=0.22  R=0.92  T=0.68
```

Do not crop a landscape render to make portrait. Refit the camera to the delivery aspect and inspect the tightest frames. Use lens shift or a separate portrait camera when the source composition cannot be preserved.

## Camera and NPR checks

- Audit near/far clipping, projected bounds, behind-camera points, minimum subject fill, occlusion, and render-only geometry.
- For rotating products, render first, last, and frames closest to each safe-area edge.
- Keep typography in HTML/ HyperFrames overlays when it must remain crisp and editable; do not bake long captions into textures.
- For NPR, use EEVEE Shader-to-RGB for cel bands and Grease Pencil Line Art for contours. Tune line selection, thickness, and occlusion at delivery resolution; avoid ink around every tiny bevel.
- Preserve a clean editorial hierarchy: one focal silhouette, restrained cel bands, selective contour ink, and typography outside the busy geometry.
