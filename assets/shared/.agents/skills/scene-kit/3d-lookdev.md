# AAA 3D Stage & Layered Composition Standard

任何使用 Three.js 的写实、产品、电影感或 PBR 镜头都执行本合同；纯 2D 与明确的平面化 / 卡通着色实验不被迫伪装成 PBR。目标不是把几何体摆上画布，而是做出有材质、有尺度、有接地关系、有空气透视的镜头。

## 0. Blender ↔ Three.js 3D 后端路由

Blender 是可选后端。选择路线前直接用 `blender --version`（不在 PATH 时用安装目录中的可执行文件）确认实际版本与程序可用性；不要因为用户提到 3D 就默认机器已装 Blender。

- **Mode A · Blender → GLB → Three.js Cinema PBR**：复杂倒角工业产品、雕塑道具、Geometry Nodes 地形或绑定角色，需要快速 Three.js 动画、可编辑 HTML 字体与离线浏览器渲染时使用。Blender 负责建模/导出，重导入核对三角形、UV、变换、材质与动画，再由本合同的 Cinema Stage 负责镜头。
- **Mode B · Blender Cycles/EEVEE → HyperFrames Scene**：确需路径追踪反射/折射、全局光照、布料/流体模拟或 Grease Pencil NPR 时使用。始终先渲染低成本代表帧 proof，记录实际单帧耗时（runner 提供时读取 `sec_per_image`）并按帧数估算全片耗时，再启动完整序列；HyperFrames 只按 `hf-seek` 映射已渲染帧，不实时播放视频。
- **无 Blender · 零依赖回退**：直接使用共享 Three.js 与本合同 `createCinemaStage`，保留四层构图、PBR/AgX/IBL 与 HTML 排版；`blender-3d-styles` 另附现成 `template-fallback.html`。不得仅因 Blender 未安装而使用户视频失败，也不得下载第二份 Three.js。

直接 Blender 帧包装不满足 Three.js 引擎契约时，必须在入口前 50 行显式写 `// onset-engine-deviation: threejs -> blender-cycles | reason: <理由>`（EEVEE/NPR 用 `blender-eevee`）；Mode A 与无 Blender 回退不需要偏离声明。

## 1. 使用内置 Cinema Stage，禁止手搓裸渲染器

从镜头内由共享资源挂载的 `stage/` 目录导入（仓库源为 `assets/runtime/stage/`；入口文件名与签名以实际导出为准），使用：

- `createCinemaStage`：建立相机、渲染器、灯光与后期链，不另写一套裸 `WebGLRenderer`。
- `applyIBLStudio`：为 PBR 场景配置 `scene.environment` 与合适的 `environmentIntensity`。
- `createPBRMaterial` / `enforceScenePBR`：建立并批量核查微表面材质。
- `contact-shadow.js`：在关闭实时阴影贴图时仍提供主体与地面的接触关系。

**禁止**以 `new WebGLRenderer(...)` 加一盏 `AmbientLight` 当作最终布光，禁止复制第二份 `three.module.js`，禁止修改共享运行时。环境反射与直接光分工明确：IBL 不是可有可无的装饰，AmbientLight 也不能代替 IBL。

七种量化布光预设按镜头情绪选择，不自创一套互相打架的光比：

| 预设 | 用途 |
|---|---|
| `studio-softbox` | 产品、人物与中性柔光箱反射 |
| `golden-hour` | 暖色低角度主光与长阴影 |
| `blue-hour` | 冷色天光与暖色实用灯对照 |
| `overcast-diffused` | 低反差阴天、柔和材质阅读 |
| `dramatic-rim` | 强轮廓光、深色但保留暗部细节 |
| `museum-gallery` | 受控展陈重点光与安静背景 |
| `neon-noir` | 彩色边缘光、湿润反射与克制发光 |

九种程序化 PBR 预设优先于纯白 `MeshStandardMaterial`：`brushed-metal`、`anodized-aluminum`、`matte-ceramic`、`frosted-glass`、`warm-wood`、`concrete`、`paper-grain`、`fabric`、`emissive-accent`。实体表面以 normal / bump / roughness 微表面细节覆盖至少 85% 为目标；只有明确的辅助线框、微型 gizmo、纯发光体可用 `userData.onsetSkipPBR` 豁免，不能拿豁免隐藏主体。

## 2. 四层场景构图，消除“悬浮几何体汤”

1. **Grounded Stage / Environment（接地舞台）**：实体地板、基座、环形棚或地形，带柔和接触阴影和细微粗糙度变化。除太空或明确抽象镜头外，主体不得漂浮在空无一物的 void 中。关闭 `shadowMap` 时必须加 `contact-shadow`，并给网格 `userData.onsetContactShadow = true` 或稳定的 `contact-shadow` 名称。
2. **Beveled Hero Subject（倒角主体）**：用 `ExtrudeGeometry` bevel、`RoundedBox` 或分层子部件形成可接光的倒角；叠加 PBR normal / roughness 微细节。禁止把无倒角的单个 Box 当最终 hero。
3. **Midground Scale Props & Secondary Details（中景尺度与次级细节）**：放符合叙事的道具、接缝、紧固件、边缘磨损或操控面，提供物理尺度与前后景视差；不要无意义撒几何体。
4. **Background Atmospheric Depth（背景空气纵深）**：使用与布光预设同色温逻辑的 `FogExp2`、远景剪影或 backdrop，并以 `three-cinematic-dof` 的光学景深分离主体。雾和虚化不能吞掉正文、产品边缘或交接动作。

四层都服务同一个视觉重心；每层至少回答“它如何帮助尺度、接地、材质或叙事”，回答不了就删减，而不是继续堆物。

## 3. 离线电影后期纪律

- 始终使用 `AgXToneMapping`，兼容需求才用 `ACESFilmicToneMapping`；以 `toneMappingExposure` 和灯光强度校准，不使用 `NoToneMapping` / `LinearToneMapping` 交付电影感 PBR 镜头。
- HDR Selective Bloom 必须克制：`threshold >= 1.0`、`strength <= 0.35`，只让真实高亮发光。文字与 UI 排除在 bloom 之外或后合成，不能糊成光团。
- 使用离线 MSAA 与 OnSet 确定性的 180° shutter `--motion-blur`。离线逐帧 seek **禁止实时 TAA，也禁止屏幕空间 velocity blur**：它们依赖历史帧或播放顺序，会破坏任意帧可重现性。
- DoF、雾、Bloom 与曝光都不得掩盖动态范围问题；暗部要保留层次，高光不能大面积剪白。

## 4. 注册与自检

保留 `window.__ONSET_STAGE__ = { scene, camera, renderer }`，让探针读取同一个实际渲染句柄；Cinema Stage 提供的 `globalThis.__ONSET_CINEMA_STAGE__` 或 `scene.userData.onsetCinemaStage` 遥测不得删除。渲染完成后由上层或独立 CLI 运行：

```bash
onset review lookdev --aaa <镜头目录> --strict --out <报告路径>
```

`--aaa` 核查 IBL、ToneMapping、PBR 覆盖率、接触阴影与动态范围；报告中的 `aaaLookdev.diagnostics` 会给出逐项修复方法。普通 `review_lookdev` 也始终保留 `aaaLookdev` 遥测，但只有显式 `--aaa` 才把 AAA 规则变成退出码硬门。
