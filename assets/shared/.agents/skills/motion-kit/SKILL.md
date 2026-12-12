---
name: motion-kit
description: "HyperFrames 镜头的确定性物理手感、虚拟相机与程序化布局工具库——闭式 2D 弹簧、体积守恒挤压拉伸、顿帧、trauma² 微震镜、Verlet 绳索、次级跟随链、等速样条轨道、四元数 slerp 虚拟相机、避字幕构图、泊松盘防重叠、斥力松弛、群体 Boids、L-System 分形生长与旋度噪声场。纯 ESM 零外部依赖，库文件为 game-feel.js、camera-rig.js、proc-layout.js。"
---

# Motion Kit

面向 HyperFrames 镜头的共享确定性运动物理、虚拟相机与程序化布局库。三个纯 ESM 模块、零外部依赖，既可 `import` 也可经 `window.MotionKit` 读取，全部通过确定性源码扫描。

## 接进镜头

片场会在渲染前将 `game-feel.js`、`camera-rig.js`、`proc-layout.js` 以相对软链接准备到镜头目录（不支持链接时为副本）。「共享渲染资源」段已列出时直接用相对路径导入，不要重复复制、改写或引用镜头目录之外的文件：

```html
<script src="onset-scene.js"></script>
<script src="scene-kit.js"></script>
<script type="module">
  import { spring2D, squashStretch, hitstopTime, cameraShake, verletRope } from './game-feel.js';
  import { VirtualCamera, dollyTrack, blendCameras, composerFrame, applyToDOM } from './camera-rig.js';
  import { poissonDisc, forceRelax, createBoids, lSystem, curlField } from './proc-layout.js';
</script>
```

独立使用且上层未挂载时，才从提示词给出的本机技能目录复制到本镜头目录。

## 确定性铁律

1. **任意乱序 `hf-seek` 逐浮点位一致**：
   - `springWithVelocity`、`spring2D`、`squashStretch`、`hitstopTime`、`cameraShake`、`catmullRomSpline`、`blendCameras`、`lSystem`、`noise2D`、`fbm2D`、`curlField` 均为 O(1) 纯解析/无状态闭式求值。
   - `verletRope`、`followChain`、`createBoids` 采用固定步长 `dt = 1/60` 从 `t = 0` 步进：前向 seek 增量复用，回跳（`frame < lastFrame`）自动 `reset()` 重算，绝不产生状态残留。
2. **禁止时钟与未播种随机**：内部全部使用 Mulberry32 / 整数哈希，不含任何时钟、`Math.random`、`requestAnimationFrame` 或定时器。
3. **避字幕构图闭环**：`composerFrame` 与 `poissonDisc` 原生读取 `window.ONSET_SCENE.safe_area.main_content`（并支持排除 `subtitles`），从源头消除文字重叠与安全框溢出。

## API 速查

### 1. `game-feel.js`（物理手感）

| 接口 | 说明 |
|---|---|
| `springWithVelocity(frame, startFrame, opts?)` | 闭式 1D 物理弹簧，返回 `{ value, velocity, settled }` |
| `spring2D(frame, startFrame, from, to, opts?)` | 闭式 2D 弹簧，返回 `{ x, y, vx, vy, speed, angle, settled }` |
| `squashStretch(velocity, opts?)` | 体积守恒挤压拉伸（`sx * sy === 1`），支持速度拉伸与 `impact` 落地压扁 |
| `hitstopTime(frame, hits)` | 确定性顿帧重映射，返回 `{ frame, frozen, hitIndex, hitProgress }` |
| `cameraShake(frame, triggers, opts?)` | trauma² 确定性微震镜，返回 `{ x, y, rotDeg, trauma, shake }` |
| `verletRope(opts?)` | 固定步长 `dt=1/60` 确定性绳索/丝带，返回 `{ atFrame(f), reset(), toSVGPath(pts) }` |
| `followChain(opts?)` | 固定步长次级弹簧跟随链，返回 `{ atFrame(f), reset() }` |

### 2. `camera-rig.js`（虚拟相机与轨道）

| 接口 | 说明 |
|---|---|
| `VirtualCamera` | 统一 2D/3D 虚拟相机状态（`position`/`target`/`up`/`quaternion`/`fov`/`zoom`/`roll`） |
| `catmullRomSpline(points, opts?)` | 弧长重参数化等速 2D/3D 轨道，`at(u)` / `tangent(u)` / `length` |
| `dollyTrack(opts)` | 融合 `catmullRomSpline` + `glideSchedule` + `checkContinuity`，`atFrame(f)` 返回 `VirtualCamera` |
| `blendCameras(camA, camB, t, opts?)` | 位置/FOV/缩放插值 + 四元数最短路径 `slerp`（无万向节死锁） |
| `composerFrame(subjectBox, opts?)` | 自动对齐 `ONSET_SCENE.safe_area.main_content` 避让字幕，返回 `{ x, y, zoom, camera }` |
| `applyToDOM(el, cam, opts?)` | 确定性覆写 DOM 容器 `transform`（支持叠加 `shake`） |
| `applyToCanvas2D(ctx, cam, opts?)` | 确定性重置并应用 Canvas2D 相机变换 |
| `applyToThree(threeCam, cam, opts?)` | 用四元数直接写入 Three.js 相机（无万向节死锁）并更新投影矩阵 |

> Three.js 共享舞台需要多机位优先级混合、阻尼跟随（`FollowBody`）、多目标自动取景（`GroupFraming`）、边界约束（`Confiner`）或障碍物视线避让（`ClearShot`）时，直接从引擎自动挂载的 `./vendor/klipp/cutscene-director.js` 导入 `createCutsceneDirector`（基于 MIT `@pmndrs/klipp`，固定步长 `hf-seek` 确定性求值）。

### 3. `proc-layout.js`（程序化布局与群体）

| 接口 | 说明 |
|---|---|
| `poissonDisc(opts?)` | Bridson 确定性泊松盘防重叠采样，原生吃 `safeRect` 与 `exclude` / `avoidSubtitles` |
| `forceRelax(items, opts?)` | 固定迭代 AABB/圆斥力松弛，防叠字叠卡并钳位在安全框内 |
| `createBoids(opts?)` / `boidsAtFrame(frame, opts?)` | 确定性固定步长 2D/3D 群体模拟（分离/对齐/凝聚/边界） |
| `lSystem(opts?)` | 确定性分形树/电路枝干，支持 `growth: 0..1` 连续生长裁剪与 `toSVGPath()` |
| `noise2D` / `fbm2D` / `curlField` | 无状态确定性 2D 梯度噪声、多倍频 FBM 与无散度旋度流场 |

## 接线示例

### 2D 镜头（Verlet 悬挂 + 顿帧冲击 + 微震镜 + 防重叠卡片）

```js
import { hitstopTime, cameraShake, squashStretch, verletRope } from './game-feel.js';
import { composerFrame, applyToDOM } from './camera-rig.js';
import { poissonDisc, forceRelax } from './proc-layout.js';

const K = window.SceneKit;
const safe = K.safeRect('main_content');
const pts = poissonDisc({ rect: safe, minDist: 220, maxPoints: 5, seed: 7, avoidSubtitles: true });
const cards = forceRelax(pts.map((p) => ({ x: p.x, y: p.y, width: 180, height: 84 })), { bounds: safe, gap: 16 });
const rope = verletRope({ points: 10, length: 180, anchor: [safe.left + 220, safe.top + 20], fps: K.scene().fps });
const framing = composerFrame({ x: safe.left, y: safe.top, width: safe.width, height: safe.height });

function render(frame) {
  const hs = hitstopTime(frame, [{ atFrame: 24, durationFrames: 4 }]);
  const shake = cameraShake(frame, [{ atFrame: 24, trauma: 0.7, decay: 0.08 }]);
  applyToDOM(stageEl, framing.camera, { shake });
  ropePathEl.setAttribute('d', rope.toSVGPath(rope.atFrame(hs.frame)));
  const def = squashStretch(hs.frozen ? 0 : 420, { impact: hs.frozen ? 0.6 : 0 });
  badgeEl.style.transform = `scale(${def.sx.toFixed(4)}, ${def.sy.toFixed(4)})`;
}
```

### 3D 镜头（等速轨道 + 四元数切镜 + 群体粒子 + QA 探针）

```js
import { VirtualCamera, dollyTrack, blendCameras, applyToThree } from './camera-rig.js';
import { createBoids } from './proc-layout.js';

const track = dollyTrack({ points: [[0, 3, 12], [6, 4, 8], [2, 2.5, 6]], lookAt: [0, 0.8, 0], duration: 4, fps: 30 });
const heroCam = new VirtualCamera({ position: [-3, 1.8, 5.5], target: [0, 0.8, 0], fov: 38 });
const flock = createBoids({ count: 24, is3D: true, bounds: { min: [-4, 0, -4], max: [4, 4, 4] }, seed: 11, fps: 30 });

function render(frame) {
  const blendT = SceneKit.progress(frame, 60, 90);
  const cam = blendCameras(track.atFrame(frame), heroCam, SceneKit.ease('smoothInOut', blendT));
  applyToThree(threeCamera, cam);
  const boids = flock.atFrame(frame);
  // 更新 InstancedMesh 并同步 window.__onsetQA = { camera: threeCamera, heroes: [{ id: 'hero', object: heroMesh }] }
}
```

## 镜头模式库与 Disney 12 动效法则

编排阶段设计新镜头分镜前，先按意图查内置 67 种离线确定性镜头模式与定量动效规范，并将选定模式的 `id`、参数与关键骨架要求写入镜头 `prompt.md` 交给渲染器：

- **编排端检索镜头模式**：独立 CLI 下运行 `onset patterns search "<意图>" --ratio 16:9`（支持中英文与 `9:16` / `3:4` / `1:1`）、`onset patterns show <id>` 与 `onset patterns list --categories`；桌面端编排 MCP 会话中经 `tool_search({"query": "patterns"})` + `tool_call` 按需调用（零顶层 schema 膨胀）。
- **渲染端离线参考**：渲染器沙箱不提供 `onset` CLI 或 `tool_search`——直接读取编排在 `prompt.md` 中传入的模式规范，以及本技能目录随项目下发的离线文档 [`references/disney-12-principles.md`](./references/disney-12-principles.md)（挤压拉伸面积守恒、60–120ms 预备、40–90ms 交错、四档时间预算、弧线轨道与 `>= 800ms` 阅读停留）、[`references/shot-patterns-guide.md`](./references/shot-patterns-guide.md) 与 [`ATTRIBUTION.md`](./ATTRIBUTION.md)。
