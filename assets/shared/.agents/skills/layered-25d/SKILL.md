---
name: layered-25d
description: "单图语义分层（agy Nano Banana 3）与 2.5D 分层视差及深度图渲染全流程（零 Python / 零 OpenCV / 100% 离线确定性 WebGL2 + Canvas2D）：涵盖 prepare 裁切、3–6 层 plan.json 设计、agy 并发拆层与透明质检、align 归一化与 3 份视觉 QA 图检查，以及导出 loop/oneshot MP4 或直接嵌入 story / launch / speech 镜头。"
---

# Layered 2.5D（单图语义分层 + 2.5D 视差场景管线）

将单张静帧插画、照片或海报拆成 3–6 个像素对齐的语义深度层（`extend` / `plate` / `cutout`）加可选逆深度图（`depth`），经纯 Node + Headless Chromium + FFmpeg 导出电影感 2.5D 视差动画（支持无缝循环 `loop` 与叙事推镜 `oneshot`），或直接将 `./vendor/showcase-fx/layered-25d.js` 嵌入任意 `story` / `launch` / `speech` 镜头。

## 端到端 4 步流程

```bash
# 1. 探测原图尺寸并居中裁切到最近支持比例（1:1 / 2:3 / 3:2 / 3:4 / 4:3 / 9:16 / 16:9）
onset layer prepare ./hero.png --out ./work/hero-25d --ratio auto --json

# 2. 编辑 ./work/hero-25d/plan.json（3–6 层由远及近 + 显式近到远 depth.order）
#    先 --dry-run 核对完整提示词，再并发调用 agy（Nano Banana 3）拆层
onset layer generate ./work/hero-25d --dry-run --json
onset layer generate ./work/hero-25d --provider agy --concurrency 4 --json
#    仅重跑单层或深度图：
onset layer generate ./work/hero-25d --only fg_subject,depth --json

# 3. 纯 Node + FFmpeg 归一化对齐、清理 alpha<16 杂点，产出 3 份 QA 图与 scene-25d.json
onset layer align ./work/hero-25d --json

# 4. 渲染 2.5D 视差视频（先 --preview 快速看动态，确认后导出全高清）
onset layer render ./work/hero-25d --mode oneshot --duration 2.5 --fps 30 --preview --json
onset layer render ./work/hero-25d --mode oneshot --duration 2.5 --fps 30 --json
#    或导出无缝循环：
onset layer render ./work/hero-25d --mode loop --duration 3.0 --fps 30 --out ./out/loop.mp4 --json
```

## `plan.json` 设计规范（3–6 层由远及近）

- **`style`**（必填）：贯穿所有图层的统一媒介、画风、笔触与光照锚点。
- **`ratio`**（必填）：`1:1` / `2:3` / `3:2` / `3:4` / `4:3` / `9:16` / `16:9`。
- **`depth`**（默认 `true`）：强烈建议写成 `{ "order": ["前景主体", "中景环境", "远景天空"], "ignore": "雪地、白云、高光等亮面反照率" }`，显式锁死近到远顺序，避免亮色背景发生深度反转。
- **`layers`**（1–8 层，推荐 3–6 层，按从远到近排列）：
  - `extend`（远景延展，默认 `depth ≈ 0.10`）：无缝外延视野边界，为镜头平移与视差提供余量。
  - `plate`（中景底板，默认 `depth ≈ 0.45`）：通过 `remove: [...]` 擦除前景主体并补绘被遮挡表面；若有窗户/天空开洞，填写 `holes` 自动要求透明 Alpha 开洞。
  - `cutout`（前景抠层，默认 `depth ≈ 0.65–0.94`）：自动校验真实 RGBA 透明通道（`alpha < 16`）；遇全不透明产物或 503 抖动自动指数退避重试。提示词中严禁出现背景棋盘格字样，线条画主体需保持内部完全不透明填色。

## 视觉 QA 必检 3 张图（`align` 产出）

运行 `onset layer align` 后，打开 `<dir>/layers/` 核查 3 份质检产物：

1. **`qa-composite.jpg`**：原图 | 重合成叠层（含 `MAD` 数值）| 4× 差分图。`MAD` 越低越贴合原构图；若某主体偏移或缺失，立刻用 `onset layer generate <dir> --only <name>` 单独重跑。
2. **`qa-sheet.jpg`**：深灰棋盘格底上的全部分层联系表与透明覆盖率徽章，确认 `cutout` 边缘干净无背景底色残留、`plate` 开洞准确。
3. **`qa-depth.jpg`**：纯灰度逆深度图预览（近白 `#FFFFFF` → 远黑 `#000000`），确认无反照率深度反转。

## 嵌入 `story` / `launch` / `speech` 镜头

将 `layers/aligned/*.png` 复制到镜头 `assets/layers/`，在 `prompt.md` 中提及 `layered-25d` 或 `showcase-fx`，引擎即自动挂载 `./vendor/showcase-fx/layered-25d.js`：

```html
<script src="onset-scene.js"></script>
<script src="scene-kit.js"></script>
<div id="fx-stage" style="position:absolute;inset:0;"></div>
<script type="module">
  import { createLayered25D } from './vendor/showcase-fx/layered-25d.js';

  const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const [bg, mid, fg, depth] = await Promise.all([
    load('./assets/layers/bg_extend.png'),
    load('./assets/layers/mid_plate.png'),
    load('./assets/layers/fg_subject.png'),
    load('./assets/layers/depth.png'),
  ]);

  const fx = createLayered25D(document.getElementById('fx-stage'), {
    mode: 'oneshot',
    duration: window.ONSET_SCENE.duration_seconds,
    depthMap: depth,
    layers: [
      { name: 'bg', kind: 'extend', depth: 0.1, image: bg },
      { name: 'mid', kind: 'plate', depth: 0.45, image: mid },
      { name: 'fg', kind: 'cutout', depth: 0.86, sway: 0.004, image: fg },
    ],
  });
  fx.render(0);

  const tl = window.gsap.timeline({ paused: true, duration: window.ONSET_SCENE.duration_seconds });
  window.SceneKit.attach(tl, (frame) => fx.render({ frame, fps: window.ONSET_SCENE.fps }));
  window.__timelines = { main: tl };
</script>
```
