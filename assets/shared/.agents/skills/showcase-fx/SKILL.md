---
name: showcase-fx
description: "10 个 100% 离线确定性原子视觉特效 ESM 组件（鱼眼聚焦标注、终端打字机、金融 K 线终端、Three.js 3D 地球航线、黑胶唱片机跑马灯、摆动体积聚光灯文字揭示、黑白转彩丁达尔旋涡转场、2D 转 3D 希区柯克变焦、无限 3D 透视照片卡片墙、2.5D 单图语义分层视差与深度渲染器），全赛道（speech / story / launch / beat / song）通用，纯时间 t 驱动，原生适配 16:9 与 9:16。"
---

# Showcase FX（离线确定性原子视觉特效库）

面向片场全赛道（`speech`、`story`、`launch`、`beat`、`song`）的 10 个零外网、零 CDN、零 `Math.random()` 原子视觉特效 ESM 组件。所有组件统一按确定性时间 `t`（秒）或 `{ frame, fps }` 求值，支持任意乱序 `hf-seek` 逐像素复现，原生适配横屏 `16:9`（`1920×1080`）与竖屏 `9:16`（`1080×1920`）。

## 接进镜头

当镜头 `prompt.md` 或动效配置提到 `showcase-fx` 或任一组件名时，引擎会在渲染前将共享运行时自动软链到镜头目录：

- 全部 10 个特效模块：`./vendor/showcase-fx/<module>.js` 与总出口 `./vendor/showcase-fx/index.js`
- 3D 组件（`globe-arcs-3d.js`、`dolly-zoom-3d.js`）复用片场唯一一份共享 `./vendor/three/three.module.js`，**严禁重复复制或引用任何远程 CDN**

### 2D / WebGL2 组件直接导入（无需 importmap）

```html
<script src="onset-scene.js"></script>
<script src="scene-kit.js"></script>
<div id="fx-stage" style="position:absolute;inset:0;"></div>
<script type="module">
  import { createTerminalTyper } from './vendor/showcase-fx/terminal-typer.js';

  const stage = document.getElementById('fx-stage');
  const fx = createTerminalTyper(stage, { title: 'onset — build' });
  fx.render(0);

  const tl = window.gsap.timeline({ paused: true, duration: window.ONSET_SCENE.duration_seconds });
  window.SceneKit.attach(tl, (frame) => {
    fx.render({ frame, fps: window.ONSET_SCENE.fps });
  });
  window.__timelines = { main: tl };
</script>
```

### Three.js 3D 组件或 Barrel 总出口导入（配共享 `three` importmap）

```html
<script type="importmap">
  {
    "imports": {
      "three": "./vendor/three/three.module.js"
    }
  }
</script>
<script type="module">
  import { createGlobeArcs3D } from './vendor/showcase-fx/globe-arcs-3d.js';
  // 或经总出口一次导入多个：
  // import { createGlobeArcs3D, createDollyZoom3D, createVinylPlayer } from './vendor/showcase-fx/index.js';

  const fx = createGlobeArcs3D(document.getElementById('fx-stage'), {
    seed: 77,
    spinSpeed: 0.28,
  });
  fx.render(0);
</script>
```

## 统一契约与确定性铁律

1. **统一工厂签名**：`const fx = createX(container, config)` 返回 `{ canvas, render(t), resize(w, h), dispose() }`。
2. **纯时间求值**：`fx.render(seconds)` 或 `fx.render({ frame, fps })` 为无状态闭式求值，禁止自行调用 `requestAnimationFrame`、`setInterval`、`Date.now()`、`performance.now()` 或 `Math.random()`。
3. **画幅自适应**：省略 `width`/`height` 时自动读取 `container` 尺寸或 `window.ONSET_SCENE`；竖屏 `9:16` 自动调整字号、列数、相机距离与视场角，并与 `SceneKit.safeRect('main_content')` 协同避让字幕。
4. **可替换内容源**：`fisheye-focus`、`colorize-swirl`、`vinyl-player`、`dolly-zoom-3d`、`photo-ticker-3d` 均支持传入本地 `<canvas>`/`<img>` 素材，省略时自动生成离线程序化高清画面。

## 10 个组件速查表

| # | 文件 | 导出函数 | 适用赛道 | 核心参数 |
|---|---|---|---|---|
| 1 | `fisheye-focus.js` | `createFisheyeFocus` | `launch` / `speech` | `source`, `fromFocus`, `toFocus`, `startZoom`, `endZoom`, `distortion`, `scanline`, `vignette`, `chromatic`, `callouts: [{ x, y, w, h, label, startTime, color }]` |
| 2 | `terminal-typer.js` | `createTerminalTyper` | `launch` / `speech` | `title`, `accent`, `steps: [{ type: 'command'|'spinner'|'progress'|'output'|'diff', text, start, duration, lines }]` |
| 3 | `candlestick-chart.js` | `createCandlestickChart` | `speech` / `launch` | `symbol`, `candles: [{ open, high, low, close, volume }]`, `count`, `seed`, `revealDuration`, `fastPeriod`, `slowPeriod`, `upColor`, `downColor` |
| 4 | `globe-arcs-3d.js` | `createGlobeArcs3D` | `launch` / `story` / `speech` | `seed`, `radius`, `spinSpeed`, `startYaw`, `tiltX`, `atmosphereColor`, `arcs: [{ from: [lat, lon], to: [lat, lon], color, start, duration }]`（需 `three` importmap） |
| 5 | `vinyl-player.js` | `createVinylPlayer` | `song` / `beat` / `story` | `title`, `artist`, `marqueeText`, `marqueeSpeed`, `accent`, `rpm`, `coverImage`, `armDropStart`, `armDropDuration`, `trackDuration` |
| 6 | `spotlight-reveal.js` | `createSpotlightReveal` | `launch` / `story` / `beat` | `title`, `subtitle`, `kicker`, `beamColor: [r, g, b]`, `swingFrequency`, `damping`, `maxAngle`, `coneSpread`, `moteCount`, `seed` |
| 7 | `colorize-swirl.js` | `createColorizeSwirl` | `story` / `launch` / `beat` | `source`, `title`, `startTime`, `duration`, `swirlStrength`, `bloomStrength`, `sunPos: [u, v]` |
| 8 | `dolly-zoom-3d.js` | `createDollyZoom3D` | `launch` / `story` / `speech` | `startFov`, `endFov`, `heroHalfHeight`, `startTime`, `duration`, `revealYaw`, `revealPitch`, `layers: [{ z, width, height, x, y, label, sub, source, hero }]`（需 `three` importmap，严守 `d * tan(fov/2) = const`） |
| 9 | `photo-ticker-3d.js` | `createPhotoTicker3D` | `launch` / `beat` / `song` | `cards`, `columns`, `rowsPerColumn`, `cardWidth`, `cardAspect`, `directions`, `speeds`, `tiltX`, `tiltY`, `tiltZ`, `fogColor`, `seed` |
| 10 | `layered-25d.js` | `createLayered25D` | `story` / `launch` / `speech` / `beat` | `mode: 'oneshot'|'loop'`, `duration`, `layers: [{ name, kind, depth, parallax, sway, drift, image }]`, `depthMap`, `camera: { focusDepth, pushScale, panX, panY, orbitX, orbitY, depthDisplace, dofStrength, vignette, motes, seed }`（WebGL2 优先 + Canvas2D 自动降级，完整拆层工作流见 `layered-25d` 技能） |

## 16:9 与 9:16 排版建议

- **16:9 横屏（`1920×1080`）**：可将组件铺满主画面，字幕放底部安全区；`photo-ticker-3d` 默认 4 列，`globe-arcs-3d` 默认 `fov=36 / z=4.2`。
- **9:16 竖屏（`1080×1920`）**：`photo-ticker-3d` 自动切 3 列，`globe-arcs-3d` 自动拉远至 `fov=46 / z=5.6`，`vinyl-player` 自动紧凑盘面，避免底部 22% 字幕与互动区遮挡核心视觉。
- **配合 `song` / `beat` 赛道**：`vinyl-player` 的 `marqueeText` 可直接喂入当前段落歌词，`spotlight-reveal` 与 `colorize-swirl` 的 `startTime`/`duration` 可精确锚定到 `song-cues.json` 或 `beat-cues.json` 的局部节拍时间点。
