# Realistic product shaders and bevel catchlights

Use for anisotropic machined metal, frosted glass, subsurface molded plastics, and scale-correct edge highlights. Work in meters and proof materials under the final light rig.

## Principled starting points

| Material | Key settings |
|---|---|
| Brushed aluminum | Base `(0.62,0.66,0.70)`, Metallic `1`, Roughness `0.27`, Anisotropic IOR Level `0.65` |
| Frosted glass | Base near white, Metallic `0`, Roughness `0.16–0.24`, Transmission Weight `1`, IOR `1.45` |
| Molded polymer | Base color as authored, Roughness `0.32`, Subsurface Weight `0.08`, Subsurface Radius `(1,0.45,0.25)`, Subsurface Scale `0.0015 m` |
| Coated product shell | Dielectric base, Coat Weight `0.25`, Coat Roughness `0.18`; do not set Metallic merely because the substrate is metal |

```python
bsdf = material.node_tree.nodes.get('Principled BSDF')
def put(name, value):
    if name not in bsdf.inputs:
        raise RuntimeError(f'Blender 5.x socket missing: {name}')
    bsdf.inputs[name].default_value = value

put('Metallic', 1.0)
put('Roughness', 0.27)
put('Anisotropic IOR Level', 0.65)
```

For brushed metal, connect Texture Coordinate Generated/Object → Mapping with a deliberate stretch (for example `(2,180,2)`) → Noise Texture at scale `35`, detail `2` → Map Range to roughness `0.22–0.31`. Align the tangent/brush direction with the manufactured surface; random isotropic noise is not brushed metal.

## Geometry and micro-catchlights

```python
bevel = obj.modifiers.new('Manufactured edge 0.6mm', 'BEVEL')
bevel.width = 0.0006
bevel.segments = 3
bevel.limit_method = 'ANGLE'
bevel.harden_normals = True
normal = obj.modifiers.new('Weighted product normals', 'WEIGHTED_NORMAL')
normal.keep_sharp = True
```

Use real bevels on silhouette edges. For Cycles-only micro-catchlights, a Shader Node Bevel can supply radius `0.00015 m`, samples `3`, to the Principled Normal input; do not rely on it for EEVEE or GLB. Keep tiny roughness variation below the scale at which it becomes visible dirt.

## Material-specific QA

- **Metal:** inspect broad reflected cards and anisotropic direction, not just base color. Avoid perfectly uniform roughness.
- **Glass:** verify solid wall thickness, normals, IOR, absorption, and frosted transmission in Cycles. Alpha blend is not a substitute for transmission.
- **Plastic:** use subsurface sparingly and at real scale. Excess SSS makes molded parts look like wax.
- **All:** re-import GLB and rebuild unsupported nodes deliberately. Verify bevel highlights at final pixel size and check small text/normals for denoiser smearing.
