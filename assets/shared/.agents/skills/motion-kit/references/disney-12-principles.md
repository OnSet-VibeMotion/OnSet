# Disney 12 Animation Principles — Quantitative OnSet Engineering Rules

Every OnSet (片场) scene renders offline via deterministic `render(frame)` HTML/SVG/Canvas2D/Three.js compositions backed by `SceneKit` and `motion-kit`. This reference translates all **12 Disney Animation Principles** into exact numerical budgets and API mappings so motion feels deliberate, physical, and readable across every seek order.

## Quantitative Frame-Budget Table

| Tier | Duration (ms) | Frames @30fps | Frames @60fps | Typical Use |
|---|---:|---:|---:|---|
| **Micro** | `150–250 ms` | `5–8 f` | `9–15 f` | Cursor press, toggle snap, badge pop, check tick |
| **Reveal** | `350–550 ms` | `11–17 f` | `21–33 f` | Card entrance, chart bar rise, callout line draw |
| **Hero** | `600–900 ms` | `18–27 f` | `36–54 f` | Responsive device morph, camera dolly, scene pivot |
| **Hold** | `>= 800 ms` | `>= 24 f` | `>= 48 f` | Minimum readable dwell for headlines, stats, formulas |

Convert seconds exclusively via `SceneKit.frameOf(sec)`.

---

## The 12 Principles in OnSet Code

### 1. Squash & Stretch（挤压与拉伸）
- **Rule**: Preserve visual area `sx * sy ≈ 1.0` (`±0.01`).
- **Range**: Subtle `1.04–1.12` for UI cards/chips/badges; expressive `1.15–1.25` for playful mascots or impact stamps. Resolve back to `(1, 1)` within `140–260 ms` before reading holds.
- **API**: `squashStretch(velocity, { impact, maxStretch })` in `game-feel.js` (`maxStretch` is the final scale ratio, e.g. `{ maxStretch: 1.12 }` for UI cards or `{ maxStretch: 1.25 }` for playful characters).
- **Avoid**: Stretching dense body text containers past `1.12` or scaling only one axis.

### 2. Anticipation（预备动作）
- **Rule**: Precede primary launches or switches with a `60–120 ms` (`2–4 f @30fps`) counter-move of `3–8%` amplitude (or scale dip `0.94–0.97`).
- **API**: Piecewise `SceneKit.progress` + `SceneKit.ease('quadOut', ...)` into `snappyOut` / `spring`.
- **Avoid**: Anticipation longer than `160 ms` on brisk explainer cuts.

### 3. Staging（演出布局与主次聚焦）
- **Rule**: One primary focal anchor per beat; figure-ground contrast `>= 4.5:1` for text and `>= 3.0:1` for key graphics. Confine geometry inside `SceneKit.safeRect('main_content')` and never invade `safe_area.subtitles`. Frame `0` must already show a composed focal image.
- **API**: `SceneKit.safeRect`, `camera-rig.js:composerFrame`, `proc-layout.js:forceRelax`.

### 4. Straight Ahead vs. Pose-to-Pose（逐帧演进与关键帧定姿）
- **Rule**: Author beats as explicit Pose-to-Pose keyframe tables evaluated purely as `f(frame)`. Use Straight-Ahead fixed-step simulation (`dt = 1/60`, auto-reset on backward seek) only for ropes, trails, or boids. Zero `Math.random()`, zero wall-clock calls, zero `requestAnimationFrame`.
- **API**: `SceneKit.attach`, `SceneKit.phrase`, `SceneKit.rng(seed)`, `game-feel.js:verletRope`, `proc-layout.js:createBoids`.

### 5. Follow-Through & Overlapping Action（跟随动作与交错重叠）
- **Rule**: Offset secondary layers/siblings by `40–90 ms` (`1–3 f @30fps`), using non-uniform wave stagger (`SceneKit.stagger(i, n, totalFrames, 'sineOut')`) for 4+ items, and settle with damped spring decay (`180–340 ms`, `bounce: 0.08–0.22`).
- **API**: `SceneKit.stagger`, `SceneKit.spring`, `game-feel.js:followChain`.

### 6. Slow In & Slow Out（缓入与缓出）
- **Rule**: Zero raw `linear` for organic movement or camera moves. Use:
  - `snappyOut` (`0.23, 1, 0.32, 1`) — entrances & crisp arrivals
  - `smoothInOut` (`0.77, 0, 0.175, 1`) — in-frame relocation, camera blends & morphs
  - `drawerOut` (`0.32, 0.72, 0, 1`) — large panels, modals & iris/wipe reveals
  - Reserve `linear` strictly for constant-speed conveyors, progress meters, wave phase, or arc-length dolly tracks.
- **API**: `SceneKit.ease`, `SceneKit.cubicBezier`, `game-feel.js:spring2D`.

### 7. Arcs（弧线运动轨迹）
- **Rule**: Bend lateral/diagonal travel (`> 180 px`) along quadratic/cubic Bezier arcs (`8–18%` perpendicular lift) or arc-length-reparameterized `catmullRomSpline` curves instead of rigid straight diagonals.
- **API**: `camera-rig.js:catmullRomSpline`, `camera-rig.js:dollyTrack`.

### 8. Secondary Action（次要动作烘托）
- **Rule**: Support primary beats with low-amplitude companion motion (`<= 25%` of primary visual energy): `4–12 px` shadow shift, subtle rim highlight, or `2–6°` badge tilt derived directly from primary velocity.
- **API**: `game-feel.js:springWithVelocity`, `game-feel.js:cameraShake`.

### 9. Timing（节奏与时间预算）
- **Rule**: Follow the four-tier budget table above (`micro` / `reveal` / `hero` / `hold`). Anchor copy transitions to `SceneKit.phrase(id).start_frame` and declare honest `readableStartFrame` windows in `SceneKit.phraseText`.
- **API**: `SceneKit.frameOf`, `SceneKit.phrase`, `SceneKit.phraseText`.

### 10. Exaggeration（适度夸张与强调峰）
- **Rule**: Restrict emphasis overshoot to `1.03–1.08` on at most 1–2 headline beats per shot. Optionally pair punch moments with `2–4 f` `hitstopTime` and subtle `cameraShake` (`trauma: 0.15–0.35`).
- **API**: `SceneKit.spring`, `game-feel.js:hitstopTime`, `game-feel.js:cameraShake`.

### 11. Solid Drawing（立体一致与形体扎实）
- **Rule**: Keep one key-light angle (default top-left `135°`), a 3-tier stroke hierarchy (`1 px` grid, `2 px` connectors, `3–3.5 px` hero borders), unified corner-radius scale, and colors read from `window.ONSET_SCENE.look`.
- **API**: `SceneKit.scene`, `camera-rig.js:VirtualCamera`, `camera-rig.js:applyToThree`.

### 12. Appeal（视觉魅力与节奏呼吸）
- **Rule**: Preserve `>= 30%` clean negative space inside `main_content` so silhouettes read clearly at `320 px` thumbnail scale. Alternate brisk `250–450 ms` beats with calm `>= 800 ms` holds, and eliminate overlaps deterministically with `poissonDisc` + `forceRelax`.
- **API**: `proc-layout.js:poissonDisc`, `proc-layout.js:forceRelax`.
