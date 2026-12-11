/**
 * Disney 12 Animation Principles mapped to deterministic OnSet Web/Canvas/SVG/Three.js
 * engineering rules and quantitative motion budgets.
 *
 * Clean-room OnSet specification; quantitative motion-craft organization inspired by
 * MIT-licensed `vibe-motion/remotion-code-motion-explainer` and `vibe-motion/remotion-starter`.
 */
import type { DisneyPrincipleId, DisneyPrincipleRule } from './types';

/** Quantitative frame-budget tiers (ms and equivalent frames at 30 fps). */
export const DISNEY_TIMING_BUDGET_MS = {
  micro: {
    minMs: 150,
    maxMs: 250,
    framesAt30Fps: [5, 8] as const,
    use: 'Micro-feedback: cursor click, toggle, badge pulse',
  },
  reveal: {
    minMs: 350,
    maxMs: 550,
    framesAt30Fps: [11, 17] as const,
    use: 'Standard reveal: card enter, chart bar rise, label appear',
  },
  hero: {
    minMs: 600,
    maxMs: 900,
    framesAt30Fps: [18, 27] as const,
    use: 'Hero transition: device morph, camera dolly, scene-wide pivot',
  },
  hold: {
    minMs: 800,
    maxMs: 2400,
    framesAt30Fps: [24, 72] as const,
    use: 'Minimum readable hold window for text/data comprehension',
  },
} as const;

/** All 12 Disney Animation Principles encoded as deterministic OnSet engineering rules. */
export const DISNEY_PRINCIPLES: readonly DisneyPrincipleRule[] = [
  {
    id: 'squash-and-stretch',
    number: 1,
    title: { zh: '挤压与拉伸', en: 'Squash & Stretch' },
    summary: {
      zh: '用面积守恒的形变比例传递材质弹性与动量，卡片与 UI 克制微弹、角色与徽章适度夸张。',
      en: 'Convey weight and elasticity via area-preserving scale transforms (sx * sy ≈ 1).',
    },
    quantitativeRules: [
      'Preserve area: sx * sy = 1.0 (±0.01 tolerance) so elements never look inflated or shrunken.',
      'UI cards, chips & data badges: subtle range 1.04–1.12 (inverse axis 0.89–0.96).',
      'Playful characters, mascots & impact stamps: expressive range 1.15–1.25 (inverse axis 0.80–0.87).',
      'Always resolve back to (1.0, 1.0) within settleMs (140–260ms) before the reading hold begins.',
    ],
    onsetImplementation:
      'Use `squashStretch(velocity, { impact, maxStretch })` from `motion-kit/game-feel.js` (`maxStretch` is the final scale ratio, e.g. `{ maxStretch: 1.12 }` for UI cards or `{ maxStretch: 1.25 }` for characters) driven purely by deterministic frame velocity or impact curve.',
    motionKitApis: ['game-feel.js:squashStretch', 'game-feel.js:springWithVelocity'],
    antiPatterns: [
      'Scaling only X or Y without compensating the perpendicular axis (breaks perceived volume).',
      'Applying >= 1.20 stretch to body typography or dense UI forms (harms legibility).',
    ],
  },
  {
    id: 'anticipation',
    number: 2,
    title: { zh: '预备动作', en: 'Anticipation' },
    summary: {
      zh: '在主位移或爆发前给 60–120ms 的反向蓄力（3–8% 幅度），引导视线并建立发力感。',
      en: 'Precede major launches or switches with a 60–120ms counter-move of 3–8% amplitude.',
    },
    quantitativeRules: [
      'Duration window: 60–120ms (2–4 frames at 30fps; 4–7 frames at 60fps).',
      'Counter-displacement amplitude: 3–8% of travel distance or scale dip 0.94–0.97 before spring launch.',
      'Pair with a 1–2 frame apex pause before releasing into the primary `snappyOut` or `spring` move.',
    ],
    onsetImplementation:
      'Evaluate a piecewise frame envelope: `t < antFrames ? lerp(0, -offset, ease("quadOut", t/antFrames)) : lerp(-offset, target, ease("snappyOut", ...))`.',
    motionKitApis: ['scene-kit.js:progress', 'scene-kit.js:ease', 'game-feel.js:hitstopTime'],
    antiPatterns: [
      'Making anticipation longer than 160ms on brisk explainer cuts (feels sluggish).',
      'Adding anticipation to every secondary element simultaneously (creates visual noise).',
    ],
  },
  {
    id: 'staging',
    number: 3,
    title: { zh: '演出布局与主次聚焦', en: 'Staging' },
    summary: {
      zh: '单帧只立一个主视觉焦点，用明度对比、留白和安全区明确信息层级并避让字幕带。',
      en: 'Direct attention to a single primary focal zone with strong contrast and subtitle-safe framing.',
    },
    quantitativeRules: [
      'Single primary focal anchor per beat; keep <= 2 simultaneous active visual groups.',
      'Figure-ground luminance contrast >= 4.5:1 for text, >= 3.0:1 for key graphical silhouettes.',
      'Confine primary geometry inside `SceneKit.safeRect("main_content")` and never overlap `safe_area.subtitles`.',
      'Frame 0 must already show a composed, legible focal visual (never an empty/transparent cover frame).',
    ],
    onsetImplementation:
      'Compute layout bounds from `SceneKit.safeRect("main_content")` and frame focal subjects with `composerFrame(box)` from `motion-kit/camera-rig.js`.',
    motionKitApis: ['scene-kit.js:safeRect', 'camera-rig.js:composerFrame', 'proc-layout.js:forceRelax'],
    antiPatterns: [
      'Placing two equally bright, equally fast animations on opposite edges at the same beat.',
      'Hardcoding pixel coordinates instead of reading `window.ONSET_SCENE.safe_area`.',
    ],
  },
  {
    id: 'straight-ahead-pose-to-pose',
    number: 4,
    title: { zh: '逐帧演进与关键帧定姿', en: 'Straight Ahead vs. Pose-to-Pose' },
    summary: {
      zh: '全部镜头按确定性关键帧姿态表由 `frame` / `t` 闭式求值，保证任意乱序 seek 逐像素一致。',
      en: 'Drive every composition from a deterministic pose table evaluated purely as `f(frame)` for exact seek parity.',
    },
    quantitativeRules: [
      'Structure beats as explicit Pose-to-Pose keyframes `(startFrame, endFrame, fromPose, toPose, curve)`.',
      'Use Straight-Ahead deterministic fixed-step simulation (`dt = 1/60`, reset on backward seek) only for ropes, trails, or boids.',
      'Zero `Math.random()`, zero wall-clock `Date.now()`/`performance.now()`, zero `requestAnimationFrame`.',
    ],
    onsetImplementation:
      'Bind `render(frame)` via `SceneKit.attach(tl, render)` and read phrase boundaries via `SceneKit.phrase(id)`; use `SceneKit.rng(seed)` outside `render`.',
    motionKitApis: [
      'scene-kit.js:attach',
      'scene-kit.js:phrase',
      'game-feel.js:verletRope',
      'proc-layout.js:createBoids',
    ],
    antiPatterns: [
      'Accumulating `x += vx` across `render(frame)` calls without resetting on backward seek.',
      'Driving animation with CSS `@keyframes` / `transition` or `setInterval`.',
    ],
  },
  {
    id: 'follow-through-overlapping',
    number: 5,
    title: { zh: '跟随动作与交错重叠', en: 'Follow-Through & Overlapping Action' },
    summary: {
      zh: '主体落定后，附属标签、连线与尾迹延迟 40–90ms 分层交错收尾，消除机械齐步感。',
      en: 'Offset secondary parts by 40–90ms and settle with damped spring decay so motion feels layered.',
    },
    quantitativeRules: [
      'Secondary element stagger: 40–90ms (1–3 frames at 30fps) between siblings or child layers.',
      'Use non-uniform wave stagger (`SceneKit.stagger(i, n, totalFrames, "sineOut")`) for lists >= 4 items.',
      'Damped spring settle window: 180–340ms with `bounce` in `0.08–0.22` (0 for strictly serious financial data).',
    ],
    onsetImplementation:
      'Combine `SceneKit.stagger` for sibling offsets, `SceneKit.spring` for damped settle, and `followChain` in `motion-kit/game-feel.js` for trailing nodes.',
    motionKitApis: ['scene-kit.js:stagger', 'scene-kit.js:spring', 'game-feel.js:followChain'],
    antiPatterns: [
      'Animating all cards, icons, and captions on the exact same start/end frame.',
      'Using excessive stagger (> 140ms per item on 6+ items) that starves reading hold time.',
    ],
  },
  {
    id: 'slow-in-slow-out',
    number: 6,
    title: { zh: '缓入与缓出', en: 'Slow In & Slow Out' },
    summary: {
      zh: '有机位移与转场严禁裸用 `linear`，按入场、画内位移、大面板抽屉三类意图选用高张力曲线。',
      en: 'Replace raw linear interpolation with curated cubic-bezier or spring curves for all organic motion.',
    },
    quantitativeRules: [
      'Entrances & snappy arrivals: `snappyOut` (`cubic-bezier(0.23, 1, 0.32, 1)`).',
      'In-frame relocation & morphing: `smoothInOut` (`cubic-bezier(0.77, 0, 0.175, 1)`).',
      'Large drawers, sheets & wipe panels: `drawerOut` (`cubic-bezier(0.32, 0.72, 0, 1)`).',
      'Reserve `linear` strictly for continuous conveyors, progress bars, wave phase, or constant-speed dolly tracks.',
    ],
    onsetImplementation:
      'Call `SceneKit.ease("snappyOut" | "smoothInOut" | "drawerOut", t)` or `SceneKit.cubicBezier(x1, y1, x2, y2, t)`.',
    motionKitApis: ['scene-kit.js:ease', 'scene-kit.js:cubicBezier', 'game-feel.js:spring2D'],
    antiPatterns: [
      'Using `linear` for card entrances, UI cursor leaps, or camera zooms.',
      'Mixing incompatible easing styles arbitrarily across identical sibling elements.',
    ],
  },
  {
    id: 'arcs',
    number: 7,
    title: { zh: '弧线运动轨迹', en: 'Arcs' },
    summary: {
      zh: '跨区飞跃、光标移动、数据包投递与相机推进优先沿二次/三次贝塞尔弧线或样条轨道行进。',
      en: 'Move traveling tokens, cursors, and cameras along Bezier arcs or spline curves instead of rigid diagonals.',
    },
    quantitativeRules: [
      'Lateral/diagonal travel > 180px: bend midpoint perpendicular by 8–18% of chord length via quadratic Bezier.',
      'Camera paths & multi-waypoint routes: use arc-length-reparameterized `catmullRomSpline` for constant tangential speed.',
      'Orient directional projectiles/packets subtly toward curve tangent (`atan2(dy, dx)`).',
    ],
    onsetImplementation:
      'Evaluate `B(t) = (1-t)^2 P0 + 2(1-t)t P1 + t^2 P2` for 2D arcs, or use `catmullRomSpline` / `dollyTrack` from `motion-kit/camera-rig.js`.',
    motionKitApis: ['camera-rig.js:catmullRomSpline', 'camera-rig.js:dollyTrack'],
    antiPatterns: [
      'Moving cursors, tokens, or orbital markers along stiff straight-line diagonals with abrupt 90° corners.',
    ],
  },
  {
    id: 'secondary-action',
    number: 8,
    title: { zh: '次要动作烘托', en: 'Secondary Action' },
    summary: {
      zh: '用微弱阴影偏移、边缘高光扫过、徽章微倾等低振幅伴随动作强化主节拍，不喧宾夺主。',
      en: 'Reinforce primary beats with subtle supporting motion (shadow shift, rim glow, 2–6° badge tilt).',
    },
    quantitativeRules: [
      'Secondary motion amplitude <= 25% of primary motion visual energy.',
      'Badge/card emphasis tilt: 2–6 deg returning to 0 deg; shadow blur/offset shift: 4–12px.',
      'Ambient background drift (if any) must stay low-contrast (<= 12% opacity delta) so readability never degrades.',
    ],
    onsetImplementation:
      'Derive shadow offset, glow opacity, or badge rotation directly from the primary `springWithVelocity` velocity or progress curve.',
    motionKitApis: ['game-feel.js:springWithVelocity', 'game-feel.js:cameraShake'],
    antiPatterns: ['Adding loud spinning/blinking decorations that compete with the narrated point.'],
  },
  {
    id: 'timing',
    number: 9,
    title: { zh: '节奏与时间预算', en: 'Timing' },
    summary: {
      zh: '严格按四档时间预算分配帧数：微反馈 150–250ms、常规呈现 350–550ms、主转场 600–900ms、阅读停留 >= 800ms。',
      en: 'Allocate frame budgets across four tiers: micro 150–250ms, reveal 350–550ms, hero 600–900ms, hold >= 800ms.',
    },
    quantitativeRules: [
      'Micro feedback (clicks, ticks, toggles): 150–250ms (5–8 frames @30fps).',
      'Standard reveal (cards, bars, callouts): 350–550ms (11–17 frames @30fps).',
      'Hero transition (device morph, scene pivot, camera sweep): 600–900ms (18–27 frames @30fps).',
      'Readable hold window for every body text / key stat: >= 800ms (24+ frames @30fps), synced with `SceneKit.phrase(id)`.',
    ],
    onsetImplementation:
      'Convert seconds via `SceneKit.frameOf(sec)` only; anchor beats to `SceneKit.phrase(id).start_frame` and declare `readableStartFrame` in `phraseText`.',
    motionKitApis: ['scene-kit.js:frameOf', 'scene-kit.js:phrase', 'scene-kit.js:phraseText'],
    antiPatterns: [
      'Holding key numbers or headlines for < 600ms before cutting away.',
      'Stretching trivial icon reveals beyond 1.2s without visual progression.',
    ],
  },
  {
    id: 'exaggeration',
    number: 10,
    title: { zh: '适度夸张与强调峰', en: 'Exaggeration' },
    summary: {
      zh: '在关键结论或数值冲击瞬间给予 1.03–1.08 可控过冲与 2–4 帧顿帧，制造清晰记忆锚点。',
      en: 'Punctuate key verdict or impact beats with controlled 1.03–1.08 overshoot and optional 2–4 frame hitstop.',
    },
    quantitativeRules: [
      'Emphasis scale overshoot: 1.03–1.08 (never > 1.15 on text containers).',
      'Impact hitstop: 2–4 frames (65–135ms @30fps) via `hitstopTime` paired with micro `cameraShake` trauma `0.15–0.35`.',
      'Limit peak exaggeration to at most 1–2 headline beats per shot so emphasis keeps contrast.',
    ],
    onsetImplementation:
      'Use `SceneKit.spring(frame, start, { duration: 0.45, bounce: 0.22 })` for 1.04–1.07 overshoot, plus `hitstopTime` + `cameraShake` on punch moments.',
    motionKitApis: ['scene-kit.js:spring', 'game-feel.js:hitstopTime', 'game-feel.js:cameraShake'],
    antiPatterns: ['Putting heavy bounce + camera shake on every minor list row (causes motion fatigue).'],
  },
  {
    id: 'solid-drawing',
    number: 11,
    title: { zh: '立体一致与形体扎实', en: 'Solid Drawing' },
    summary: {
      zh: '全镜保持统一主光方向、三档线宽层级与一致透视/投影深度，避免元素像拼贴纸片。',
      en: 'Maintain a consistent light vector, 3-tier stroke weight hierarchy, and coherent depth/perspective.',
    },
    quantitativeRules: [
      'Single consistent key-light direction across all cards/diagrams (default top-left 135°, drop shadow +dx/+dy).',
      '3-tier stroke hierarchy: hairline grid `1px`, structural connectors `2px`, focal hero borders `3–3.5px`.',
      'Align corner radii to one geometric scale (e.g. outer card 16px, inner chip 8px, badge 999px) and read colors from `ONSET_SCENE.look`.',
    ],
    onsetImplementation:
      'Read `ONSET_SCENE.look` palette (`background`, `surface`, `ink`, `accent`, `accent_2`) and apply consistent SVG stroke/shadow tokens or Three.js `VirtualCamera` FOV.',
    motionKitApis: ['scene-kit.js:scene', 'camera-rig.js:VirtualCamera', 'camera-rig.js:applyToThree'],
    antiPatterns: ['Mixing isometric blocks with flat inconsistent shadows and arbitrary uncoordinated stroke widths.'],
  },
  {
    id: 'appeal',
    number: 12,
    title: { zh: '视觉魅力与节奏呼吸', en: 'Appeal' },
    summary: {
      zh: '在缩略图尺度下保持清晰剪影与留白呼吸，用快切换与稳停顿的节奏反差留住注意力。',
      en: 'Ensure unmistakable thumbnail silhouettes, generous negative space, and fast-cut vs. calm-hold rhythm contrast.',
    },
    quantitativeRules: [
      'Maintain >= 30% clean negative space inside `main_content` so silhouettes read cleanly at 320px thumbnail width.',
      'Alternate brisk motion beats (250–450ms) with calm breathing holds (>= 800ms) instead of constant frantic movement.',
      'Prevent label/node collisions deterministically with `poissonDisc` + `forceRelax`.',
    ],
    onsetImplementation:
      'Combine `poissonDisc` + `forceRelax` (`motion-kit/proc-layout.js`) with `ONSET_SCENE.look` high-contrast accents and deliberate hold beats.',
    motionKitApis: ['proc-layout.js:poissonDisc', 'proc-layout.js:forceRelax', 'scene-kit.js:safeRect'],
    antiPatterns: [
      'Cramming > 5 dense text boxes into a single 9:16 frame with zero breathing room.',
      'Keeping every element oscillating continuously throughout the entire shot.',
    ],
  },
];

const byId = new Map<DisneyPrincipleId, DisneyPrincipleRule>(DISNEY_PRINCIPLES.map((p) => [p.id, p]));

/** Look up a Disney principle specification by its canonical slug. */
export function getDisneyPrinciple(id: DisneyPrincipleId): DisneyPrincipleRule | undefined {
  return byId.get(id);
}

/** Return all 12 Disney Animation Principles in canonical 1..12 order. */
export function listDisneyPrinciples(): readonly DisneyPrincipleRule[] {
  return DISNEY_PRINCIPLES;
}
