# VRM avatar pipeline and `ajian-motion` BVH chaining

Use when preparing VRM 1.0 (`VRMC_vrm`) or legacy VRM 0.x character avatars inside Blender and chaining them into OnSet's `ajian-motion-21` BVH animation workflow. Clean-room guidance inspired by MIT `saturday06/VRM-Addon-for-Blender`; install the official extension separately when needed.

## Optional extension check

OnSet never bundles VRM add-on code. Verify whether the user has installed `vrm_format` in Blender with:

```bash
blender --command extension list
```

If missing, install from the official Blender Extensions page (`https://extensions.blender.org/add-ons/vrm-format/`), or stay on plain glTF/GLB + Three.js fallback when VRM metadata is not required.

## Coordinate and rest-pose normalization (VRM 1.0 vs 0.x)

| Contract | VRM 1.0 (`VRMC_vrm`) | VRM 0.x (legacy) |
|---|---|---|
| Export forward / up | `+Z` forward, `+Y` up | `-Z` forward, `+Y` up |
| Unit scale | `1.0` Blender unit = `1 m` | `1.0` Blender unit = `1 m` |
| Rest pose | Clean T-pose, arms level (`±X`), thumbs forward | Clean T-pose, arms level |
| Armature scale | Applied `(1, 1, 1)` on root & mesh | Applied `(1, 1, 1)` on root & mesh |

These are **export** coordinate axes; inside Blender itself, scenes use `+Z` up (typically `-Y` forward). Always normalize VRM 0.x models on import or bake a single upright transform root before retargeting so left/right limb rotations do not mirror silently.

## BlendShape / Expression viseme mapping

OnSet currently has **no automatic VRM-to-OnSet expression name conversion layer**. Bind shape keys explicitly to deterministic neutral ranges `[0.0, 1.0]` using the exact names defined in `packages/engine/src/character/shape-keys.ts` (`StandardVisemes` and `Arkit52Blendshapes`):

- **Speech visemes (explicit mapping):** the five VRM vowel presets (`aa`, `ih`, `ou`, `ee`, `oh`) do **not** equal all 15 `StandardVisemes` (`viseme_sil`, `viseme_PP`, `viseme_FF`, `viseme_TH`, `viseme_DD`, `viseme_kk`, `viseme_CH`, `viseme_SS`, `viseme_nn`, `viseme_RR`, `viseme_aa`, `viseme_E`, `viseme_I`, `viseme_O`, `viseme_U`). Map vowels explicitly and author or drive the remaining 10 consonant/silence visemes via ARKit weights:

  | VRM expression | OnSet shape key(s) |
  |---|---|
  | `aa` | `viseme_aa` (or ARKit `jawOpen` / `mouthLowerDown*`) |
  | `ih` | `viseme_I` |
  | `ou` | `viseme_U` |
  | `ee` | `viseme_E` |
  | `oh` | `viseme_O` |
  | `blink` | `eyeBlinkLeft` + `eyeBlinkRight` (composite) |
  | `blinkLeft` / `blinkRight` | `eyeBlinkLeft` / `eyeBlinkRight` |
  | `lookUp` / `lookDown` | `eyeLookUpLeft` + `eyeLookUpRight` / `eyeLookDownLeft` + `eyeLookDownRight` |
  | `lookLeft` / `lookRight` | `eyeLookOutLeft` + `eyeLookInRight` / `eyeLookInLeft` + `eyeLookOutRight` |

- **Emotion presets:** `neutral`, `happy`, `angry`, `sad`, `relaxed`, and `surprised` are VRM-only presets with no 1:1 `StandardVisemes` or ARKit key; map them explicitly to ARKit blends (e.g., `happy` → `mouthSmileLeft` + `mouthSmileRight`) or retain them as separate VRM clips.
- Cap combined jaw displacement to prevent chin clipping, zero all expression keys on frame `0` (T-pose / rest calibration), and verify overlapping lip keys do not exceed total weight `1.0`.

## SpringBone secondary motion and deterministic baking

SpringBone chains handle hair strands, loose sleeves, ribbons, and skirts without runtime randomness:

- Group physics bones into small chains (`<= 6` joints per chain) starting right after the rigid parent bone (`head`, `chest`, `hips`).
- Add minimal spherical/capsule colliders on `head`, `chest`, `upperArm`, and `upperLeg` to prevent penetration.
- Typical stable starting ranges: `stiffness` `0.6–1.4`, `dragForce` `0.35–0.65`, `gravityPower` `0.2–0.6`, `hitRadius` `0.02–0.05 m`.
- **HyperFrames rule:** real-time SpringBone simulation can diverge during non-linear frame scrubbing. Bake secondary motion to explicit bone rotation keyframes at the composition FPS before rendering offline plates or exporting animated GLB.

## Chaining into OnSet `ajian-motion` BVH

OnSet character blueprints target `bvh_target_convention: 'ajian-motion-21'`. Map the core VRM humanoid bones cleanly:

| `ajian-motion-21` bone | VRM humanoid bone | Notes |
|---|---|---|
| `Hips` | `hips` | Carries root translation; confirm floor height |
| `Spine` / `Chest` | `spine` / `chest` | Keep rest axis collinear along `+Z` (Blender) |
| `Neck` / `Head` | `neck` / `head` | Drive eye/blink keys separately |
| `LeftUpperArm` / `RightUpperArm` | `leftUpperArm` / `rightUpperArm` | Align T-pose roll before retarget |
| `LeftLowerArm` / `RightLowerArm` | `leftLowerArm` / `rightLowerArm` | Clamp elbow hyper-extension |
| `LeftUpperLeg` / `RightUpperLeg` | `leftUpperLeg` / `rightUpperLeg` | Audit hip crease loop preservation |
| `LeftLowerLeg` / `RightLowerLeg` | `leftLowerLeg` / `rightLowerLeg` | Match ankle height across frames |
| `LeftFoot` / `RightFoot` | `leftFoot` / `rightFoot` | Check `0–5 mm` ground contact telemetry |

Enforce quaternion sign continuity (`dot(q_prev, q_curr) >= 0`) across baked frames so interpolating between keyframes never flips `360°`. Finish with a read-only pose/weight audit and confirm feet remain grounded at start, middle, and contact frames.
