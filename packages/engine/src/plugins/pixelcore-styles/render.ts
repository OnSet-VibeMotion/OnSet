/**
 * 将 Pixelcore 风格条目渲染为整片风格契约文件：STYLE.md、SKILL.md、style.json 与 ATTRIBUTION.md。
 */
import { marshalIndent } from '../../gojson';
import {
  LicenseName,
  PinnedCommit,
  PinnedVersion,
  type PixelcoreStyleEntry,
  SourceID,
  SourceName,
  UpstreamRepo,
  UpstreamVersion,
} from './pixelcore';

/** 渲染 STYLE.md（整片风格不变量：六大构图原语、动态光照算子、色板量化、效果配方与禁忌）。 */
export function renderStyleMD(entry: PixelcoreStyleEntry): string {
  const severity = entry.engine_contract.severity === 'error' ? '阻断级强契约（error）' : '建议级提醒（warn）';
  const lines = [
    `# ${entry.cn}（${entry.en}）`,
    '',
    `> 来源：${SourceName}（\`${SourceID}/${entry.slug}\`，源自 MIT 项目 \`${UpstreamRepo}@v${UpstreamVersion}\`）`,
    '',
    entry.summary,
    '',
    '## 1. 渲染引擎契约',
    '- **要求引擎**：WebGL2 延迟二维光照像素引擎（必须通过离线 `pixelcore/pixelcore-engine.js` 与 `pixelcore/onset-pixelcore.js` 渲染；无 WebGL2 时自动降级至内置确定性 Canvas2D 合成器，严禁 CSS `blur`/`backdrop-filter` 伪造光照或引入外网 CDN）。',
    `- **门禁级别**：${severity}`,
    ...(entry.engine_contract.note ? [`- **执行说明**：${entry.engine_contract.note}`] : []),
    '- **显式偏离豁免**：若单镜确有充分创意理由需要脱离 WebGL2 延迟光照，须在入口顶部 50 行写注释 `// onset-engine-deviation: webgl2 -> <replacement> | reason: <理由>`。',
    '',
    '## 2. Pixelcore 六大构图法则（不变量）',
    '1. **景深分层（Planes）**：画面由 3–5 个景深平面叠放（`layerStack` + `bakeScene`，层间 `z` 差 ≥ 0.05），各平面拥有独立视差、价值区间与雾阶占比；约 70% 留白平静区配 30% 细节聚焦区。',
    '2. **程序化表面（Shape × Form × Material）**：严禁使用预绘精灵图（sprite sheets）。每个可见物体由 `shape*`（轮廓剪影）、`form*`（`formFlat`/`formPlane`/`formRound`/`formRelief` 法线与起伏）和 `material`（4–6 阶 Oklab 色带、`patternOf` 结构纹理、粗糙/光泽/反射/自发光属性）组合而成。',
    '3. **光影实时计算（Light Operators）**：反照率（albedo）只画未打光的中间调材质，严禁把阴影画死在贴图里；依次配置主光（`keyLight`）、环境补光、局部点光源（`r.addLight`）、投射阴影（`OCC_CAST`）、接触遮蔽（`bakeOcclusion`）、大气雾阶、镜面反射（`bakeReflection`）与克制 Bloom 辉光（`halo: 0`，灯体自发光 90–130）。',
    '4. **克制色板与有序量化（Palette Snap）**：用 `rampFrom` + `mixRamps` + `buildPalette` 把每块材质及其受主光/灯火混合后的色阶收口到 ≤ 256 色；保持 `lights.dither ≤ 0.02`，防止灯池出现杂色环或脏噪点。',
    '5. **整数像素与结构色块**：1 艺术像素 = 整数屏幕像素（`image-rendering: pixelated`）；笔触以 2px 以上结构色块为主，孤立单像素散点控制在 2.5% 以下。',
    '6. **远景光照刚性与固定步长运动**：背景平面（`parallax < 1`）的光照必须刚性绑定自身图层坐标，严禁随相机横移重算闪烁；全部动效按 `1/60s` 固定步长与整像素位移推进。',
    '',
    '## 3. 推荐动效组合（`motion_effects`）',
    `- 推荐标识：${entry.motion_effects.map((id) => `\`${id}\``).join('、')}`,
    '- 分镜阶段可直接填入该镜头的 `motion_effects`（每镜最多 3 条）。',
    '',
    '## 4. 起始参考色板（优先遵守全片配色）',
    '| 角色 | 色值 | 用途 |',
    '|---|---|---|',
    `| 天空/底景 Background | \`${entry.palette.bg}\` | 天空渐变与远景暗部基调 |`,
    `| 中景体块 Surface | \`${entry.palette.surface}\` | 墙体、台基与建筑结构色带中心 |`,
    `| 主色 Primary | \`${entry.palette.primary}\` | 核心叙事主体材质主色 |`,
    `| 辅色 Secondary | \`${entry.palette.secondary}\` | 层次对比、水体或植被副色 |`,
    `| 强调 Accent | \`${entry.palette.accent}\` | 真实灯源、发光核心与高对比点睛 |`,
    `| 深墨 Ink | \`${entry.palette.ink}\` | 接触遮蔽暗部与高对比前景剪影 |`,
    '',
    '## 5. 视觉规格与效果配方',
    `- **排版气质**：${entry.typography}`,
    `- **构图原则**：${entry.composition}`,
    `- **质感材质**：${entry.texture}`,
    `- **动效语法**：${entry.motion_grammar}`,
    `- **转场 Transition**：${entry.recipes.transition}`,
    `- **冲击 Impact**：${entry.recipes.impact}`,
    `- **相机 Camera**：${entry.recipes.camera}`,
    `- **颗粒 Grain**：${entry.recipes.grain}`,
    `- **二次运动 Secondary**：${entry.recipes.secondary}`,
    '',
    '## 6. 风格禁忌',
    ...entry.taboos.map((item) => `- ${item}`),
    '',
  ];
  return lines.join('\n');
}

/** 渲染 SKILL.md（HyperFrames 离线接线指南、API 速查与自检指标）。 */
export function renderSkillMD(entry: PixelcoreStyleEntry): string {
  return [
    `# ${entry.cn}（${entry.en}）— HyperFrames 实现指南`,
    '',
    `本风格来自内置「${SourceName}」（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可，源自 \`${UpstreamRepo}@v${UpstreamVersion}\` commit \`${PinnedCommit.slice(0, 12)}\`）。`,
    '',
    '| 文件 | 用途 |',
    '|---|---|',
    '| `STYLE.md` | 六大像素光影法则、色板、构图、动效配方与禁忌 |',
    '| `pixelcore/pixelcore-engine.js` | 离线零依赖 WebGL2 延迟二维光照引擎（已裁剪音频、去除真实时钟、强制 `preserveDrawingBuffer: true`） |',
    '| `pixelcore/onset-pixelcore.js` | 确定性 HyperFrames `hf-seek` 接头（自动适配 16:9 / 9:16 整数像素缩放，无 WebGL2 时自动降级 Canvas2D） |',
    `| \`pixelcore/${entry.template}\` | 含相对路径 \`importmap\` 与 \`playPixelScene()\` 接线的离线起步模板 |`,
    '| `ATTRIBUTION.md`、`LICENSE` | MIT 开源许可与上游来源署名 |',
    '',
    '## 规则（渲染镜头时）',
    '1. **共享运行库直接引用（严禁用 `/` 根路径或外网 CDN）**：',
    '```html',
    '<script type="importmap">',
    '{ "imports": { "pixelcore/": "./pixelcore/" } }',
    '</script>',
    '```',
    `2. **从模板起步**：参考 \`pixelcore/${entry.template}\` 写出本镜头的 \`index.html\`，替换 \`__W__\`、\`__H__\`、\`__DUR__\`，并完全按本镜头 \`prompt.md\` 重新设计景深平面、程序化体块、色板与灯光。`,
    '3. **确定性求值与 `hf-seek`**：`playPixelScene()` 已接好 `hf-seek`、`window.ONSET_SCENE` 与 `window.__hf.buildReady.pixelcore`；每次乱序 seek 都会重置模拟并按 `1/60s` 确定性推进后调用 `renderer.settle()`。严禁在场景里使用 `Math.random()`、`Date.now()`、`performance.now()` 或 `requestAnimationFrame`，随机一律用 `makeRng(seed)` / `hash2`。',
    '4. **时间轴与静音**：仅使用像素 Canvas 时 `#root` 必须保留 `data-no-timeline`（避免每镜空等 45 秒）；若叠加 `SceneKit.captions` 或 GSAP 图层则去掉它并注册 `window.__timelines`。严禁使用 `<audio>` 或 WebAudio。',
    '5. **画幅与像素精度**：`createPixelStage({ canvas, depth: stack.depth, targetShort: 270 })` 自动按 `window.ONSET_SCENE` 计算整数缩放比（如 1920×1080 → 480×270 @ 4×，1080×1920 → 270×480 @ 4×），保持 `image-rendering: pixelated`。',
    '',
    '## 常用离线 API 速查',
    '- **分层与烘焙**：`layerStack({ planes, near, haze, light })` → 默认产出 `bg3` / `bg2` / `bg1` / `surface` / `fore`；`bakeScene({ seed, view: [W, H], size: [worldW, H], layers: stack.layers, stages })`。',
    '- **表面三要素**：`paintSurface(pb, shape, form, { ramp, pattern, light, occ, emis })`；形状 `shapeRect` / `shapePoly` / `shapeBlob` / `shapeProfile`；法线 `formFlat()` / `formPlane({ pitch, yaw })` / `formRound({ of, box, bands })` / `formRelief({ shape, depth })`；纹理 `patternOf("courses" | "boards" | "tiles" | "panels" | "clumps" | "weave" | "none", { seed })`；材质 `materialId({ receive, gloss, reflect, transl, unlit })`。',
    '- **光照与色板**：`rampFrom(stops, n)` + `mixRamps(ramps, [hexToLinear(0x...)], { fill })` + `buildPalette({ ramps, grey })` → `stage.setPalette(name, colors)`；`keyLight({ azimuth, elevation, color, intensity })` + `mergeEnv(...)` + `stack.apply(env)`；`bakeOcclusion(pb)`、`bakeReflection(dst, src, { axis: "y", line, h })`；逐帧 `r.addLight({ x, y, color, intensity, radius, kind: "point", soft, important })`。',
    '- **确定性运动**：`createWind({ x, gust, seed, loop })`、`createLife({ wind, view, seed, loop, layers: stack })`、`createField("wind", { amp })`、`createWarp({ layer, name: "surface", ... })`、`createPart(...)`。',
    '- **内置自检指标（`pixelcore-styles/qa`）**：支持对渲染帧运行色板量化检查（`checkPaletteFit`：≤ 256 色、色板吻合度、孤立单像素 ≤ 2.5%）与背景光照刚性检查（`checkBackgroundLightStability`：远景层随相机移动光照重算 ≤ 0.30%）。',
    '',
  ].join('\n');
}

/** 渲染 style.json（供引擎契约门禁与工具读取的结构化元数据）。 */
export function renderStyleJSON(entry: PixelcoreStyleEntry): string {
  return (
    marshalIndent({
      source: SourceID,
      slug: entry.slug,
      order: entry.order,
      template: entry.template,
      cn: entry.cn,
      en: entry.en,
      category_cn: entry.category_cn,
      category_en: entry.category_en,
      uses: entry.uses,
      summary: entry.summary,
      tags: entry.tags,
      license: LicenseName,
      upstream: UpstreamRepo,
      upstream_version: UpstreamVersion,
      commit: PinnedCommit,
      version: PinnedVersion,
      motion_effects: entry.motion_effects,
      engine_contract: entry.engine_contract,
      palette: entry.palette,
    }) + '\n'
  );
}

/** 渲染 ATTRIBUTION.md（MIT 许可与上游来源署名）。 */
export function renderAttributionMD(entry: PixelcoreStyleEntry): string {
  return [
    '# Attribution & License',
    '',
    `- Style: ${entry.cn} / ${entry.en} (\`${SourceID}/${entry.slug}\`)`,
    `- Upstream: \`${UpstreamRepo}\` v${UpstreamVersion} (commit \`${PinnedCommit}\`)`,
    `- License: ${LicenseName} License (Copyright (c) 2026 Shikhar, see \`LICENSE\`)`,
    '- Modifications: excluded audio/game-loop modules (OnSet scenes are silent and seek-driven), replaced wall-clock `performance.now()`/`Date.now()` reads with deterministic frame time, enabled WebGL2 `preserveDrawingBuffer: true` for headless frame capture, added OnSet HyperFrames seek adapter with Canvas2D fallback (`pixelcore/onset-pixelcore.js`), and ported palette-fit and background lighting stability QA checks.',
    '',
  ].join('\n');
}
