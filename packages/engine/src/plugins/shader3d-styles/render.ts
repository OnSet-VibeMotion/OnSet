/**
 * 将 Shader 3D 风格条目渲染为整片风格契约文件：STYLE.md、SKILL.md、style.json 与 ATTRIBUTION.md。
 */
import { marshalIndent } from '../../gojson';
import {
  LicenseName,
  PinnedVersion,
  type Shader3DStyleEntry,
  SharedRuntimes,
  SourceID,
  SourceName,
  ThreeVersion,
} from './shader3d';

/** 渲染 STYLE.md（视觉不变量、渲染引擎契约、色板、效果配方与禁忌）。 */
export function renderStyleMD(entry: Shader3DStyleEntry): string {
  const severity = entry.engine_contract.severity === 'error' ? '阻断级强契约（error）' : '建议级提醒（warn）';
  const lines = [
    `# ${entry.cn}（${entry.en}）`,
    '',
    `> 来源：${SourceName}（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可，离线 \`three@${ThreeVersion}\` + \`onset-fx\`）`,
    '',
    entry.summary,
    '',
    '## 1. 渲染引擎契约',
    `- **要求引擎**：Three.js 真 3D（必须引入离线 \`vendor/three/three.module.js\` 与 \`vendor/onset-fx/\`，严禁 CSS 3D 伪装或外网 CDN）`,
    `- **门禁级别**：${severity}`,
    ...(entry.engine_contract.note ? [`- **执行说明**：${entry.engine_contract.note}`] : []),
    '- **显式偏离豁免**：若单镜确有充分创意理由需要降级，须在入口顶部 50 行写注释 `// onset-engine-deviation: threejs -> <replacement> | reason: <理由>`。',
    '',
    '## 2. 推荐动效组合（`motion_effects`）',
    `- 推荐标识：${entry.motion_effects.map((id) => `\`${id}\``).join('、')}`,
    '- 分镜阶段可直接填入该镜头的 `motion_effects`（每镜最多 3 条）。',
    '',
    '## 3. 核心参考色板（优先遵守全片配色）',
    '| 角色 | 色值 | 用途 |',
    '|---|---|---|',
    `| 背景 Background | \`${entry.palette.bg}\` | 主舞台与天空/底景基调 |`,
    `| 载体 Surface | \`${entry.palette.surface}\` | 台基、建筑墙体与次级块面 |`,
    `| 主色 Primary | \`${entry.palette.primary}\` | 核心 3D 主体与视觉焦点 |`,
    `| 辅色 Secondary | \`${entry.palette.secondary}\` | 层次对比、配景与模块副色 |`,
    `| 强调 Accent | \`${entry.palette.accent}\` | 发光核心、Bloom 点睛与重音 |`,
    `| 墨线 Ink | \`${entry.palette.ink}\` | 反转法线描边或高对比文字 |`,
    '',
    '## 4. 视觉规格与效果配方',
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
    '## 5. 风格禁忌',
    ...entry.taboos.map((item) => `- ${item}`),
    '',
  ];
  return lines.join('\n');
}

/** 渲染 SKILL.md（离线 importmap 接线、onset-fx API 速查与 W1-A 视锥探针约定）。 */
export function renderSkillMD(entry: Shader3DStyleEntry): string {
  const isCel = entry.slug === 'cel-diorama-3d';
  const recipeLines = isCel
    ? [
        '- `createCelMaterial({ color, midColor, shadowColor, rimColor, halftone: true, emissive, emissiveIntensity })`：3 阶阶梯赛璐璐着色 + 菲涅尔逆光缘 + 阴影区半调网点。',
        '- `createOutlineMesh(meshOrGroup, { color: "#1b1730", thickness: 0.045 })`：反转法线硬朗墨线轮廓壳，零额外 render pass。',
        '- `createPostPipeline(renderer, scene, camera, "cel")`：内置 `UnrealBloomPass` 柔焦辉光、轻移轴景深与确定性胶片颗粒。',
        '- `createParticleEmitter({ preset: "sakura" | "sparkles" | "speedlines", count, bounds, seed })`：闭式 `f(t)` 确定性粒子，乱序 seek 零残留。',
      ]
    : [
        '- `applyVertexAO(geometry, { minAO: 0.45, maxAO: 1.0, seed })` + `createLowPolyFacetMaterial({ color, aoColor, edgeColor, emissive })`：锐利平直低多边形面法线 + 顶点环境光遮蔽 + 棱边高光。',
        '- `createDissolveMaterial({ color, edgeColor, progress, seed })`：确定性 3D 噪声溶解着色器（适合模块构建/切换）。',
        '- `createPostPipeline(renderer, scene, camera, { preset: "iso-dither", ditherStrength: 0.58, ditherScale: 2, colorSteps: 10 })`：Bayer 4×4 有序像素抖动与色阶/色板量化后处理。',
        '- `createParticleEmitter({ preset: "data-cubes" | "dust-motes" | "embers", count, bounds, seed })`：闭式 `f(t)` 悬浮数据块与光尘粒子。',
      ];

  return [
    `# ${entry.cn}（${entry.en}）— HyperFrames 实现指南`,
    '',
    `本风格来自内置「${SourceName}」（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可），由公共离线池自动挂载 \`vendor/three/\`（\`three@${ThreeVersion}\` + 后处理 addons）与 \`vendor/onset-fx/\`。`,
    '',
    '| 文件 | 用途 |',
    '|---|---|',
    '| `STYLE.md` | 材质法则、色板、构图、效果配方与禁忌 |',
    `| \`shader3d/${entry.template}\` | 含双端相对路径 \`importmap\` 与 \`playStage()\` 接线的离线 3D 起步模板 |`,
    '| `vendor/three/three.module.js` | 公共池自动软链挂载的离线 `three@0.187.0` 单文件 ESM |',
    '| `vendor/three/addons/...` | 离线 `EffectComposer`/`RenderPass`/`ShaderPass`/`UnrealBloomPass`/`BufferGeometryUtils` |',
    '| `vendor/onset-fx/{materials,post,vfx,vfx-primitives,env-spread,cinematic-dof,fire-fx,stage-host}.js` | 确定性材质、电影后处理、GPU 粒子、3D 特效、光学景深、火焰热流与 `hf-seek` 宿主 |',
    '',
    '## 规则（渲染镜头时）',
    '1. **离线相对路径 `importmap`（强制，严禁用 `/` 根路径或 CDN）**：',
    '```html',
    '<script type="importmap">',
    '{',
    '  "imports": {',
    '    "three": "./vendor/three/three.module.js",',
    '    "three/addons/": "./vendor/three/addons/",',
    '    "onset-fx/": "./vendor/onset-fx/"',
    '  }',
    '}',
    '</script>',
    '```',
    `2. **从模板起步**：参考 \`shader3d/${entry.template}\` 写出本镜头的 \`index.html\`，替换 \`__W__\`、\`__H__\`、\`__DUR__\`，并完全按本镜头 \`prompt.md\` 重新设计主体模型、配色与镜头调度。`,
    '3. **确定性求值与 W1-A 视锥探针**：用 `createStageHost` + `playStage` 接入 `hf-seek` 与 `window.__hf.buildReady`，并对主 3D 组调用 `stage.registerHero("main", heroGroup)` 自动暴露 `window.__onsetQA` 供视锥探针校验；严禁 `Math.random()`、`Date.now()`、`performance.now()`、`requestAnimationFrame`。',
    '4. **时间轴与静音**：仅使用 Three.js Canvas 时在 `#root` 保留 `data-no-timeline`（避免每镜空等 45 秒）；若叠加 `SceneKit.captions` 或 GSAP 时间轴则去掉它并注册 `window.__timelines`。严禁在镜头内输出音轨。',
    '',
    '## `onset-fx` 常用 API 速查',
    ...recipeLines,
    '- `createStageHost({ canvas, background, cameraType, fov, orthoSize, cameraPosition, cameraTarget, post })` + `playStage(() => stage)`：强制 `preserveDrawingBuffer: true` + `gl.flush()` 防无头黑帧，自动适配 16:9 / 9:16 / 3:4。',
    '- `createVfxPrimitive({ kind: "energy-ring" | "ember-spark" | "frost-crystal" | "shockwave-ground" | "volumetric-mist", seed, palette, intensity, duration, loop })` / `createVfxRig(specs)`（`onset-fx/vfx-primitives.js`）：声明式确定性 3D 程序化特效原语。',
    '- `createEnvironmentSpread({ from, to, mode: "bayer8" | "bayer4" | "blue-hash" | "radial-dither", seed })`（`onset-fx/env-spread.js`）：像素级有序阈值渐进环境光照过渡，消除低色深场景光照切换闪烁脉冲。',
    '- `createCinematicDoF(renderer, scene, camera, { focusDistance, fStop, maxBlur, blades, anamorphicSqueeze })` + `dofPullCurve(progress, opts)`：深度感知光学散景与 Push-Through + DoF Pull 无剪辑点转场；只更新 uniform，乱序 `hf-seek` 不重建管线。',
    '- `createFireFx({ variant: "fire" | "embers" | "exhaust" | "lava", seed, size, intensity })` / `createThermalPlume(opts)`：离线程序化 3D 火焰、火星、火箭尾焰与熔岩；用 `seek(timeSeconds)` 驱动，零纹理与零外网。',
    '- **离线 GLSL 片段库（按需引用）**：引擎内置 `assets/runtime/shader-lib/`（MIT，源自 `gokayfem/shader-skills`，含 SDF / Simplex & fBm 噪声 / 域扭曲 / 体积雾与天空 / 水面波纹 / 赛璐璐色带 / Bayer 4×4 抖动 9 个模块），并在 `scene_lint` 与渲染验收阶段自动执行静态 GLSL 检查。',
    '',
  ].join('\n');
}

/** 渲染 style.json（含 engine_contract 与 shared_runtimes 结构化元数据）。 */
export function renderStyleJSON(entry: Shader3DStyleEntry): string {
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
      three_version: ThreeVersion,
      version: PinnedVersion,
      motion_effects: entry.motion_effects,
      engine_contract: entry.engine_contract,
      shared_runtimes: [...SharedRuntimes],
      palette: entry.palette,
    }) + '\n'
  );
}

/** 渲染 ATTRIBUTION.md。 */
export function renderAttributionMD(entry: Shader3DStyleEntry): string {
  return [
    '# Attribution & License',
    '',
    `- Style: ${entry.cn} / ${entry.en} (\`${SourceID}/${entry.slug}\`)`,
    `- Version: \`${PinnedVersion}\``,
    `- License: ${LicenseName} License (see \`LICENSE\`)`,
    `- Offline 3D runtime: \`three@${ThreeVersion}\` + curated ESM addons (MIT License) mounted from OnSet's shared runtime pool (\`assets/runtime/three/\`) into \`vendor/three/\`.`,
    '- Shader / Post / VFX runtime: OnSet `onset-fx` (`materials.js`, `post.js`, `vfx.js`, `stage-host.js`, MIT License) mounted into `vendor/onset-fx/`.',
    '- Offline GLSL snippet library: `assets/runtime/shader-lib/` (MIT License, curated & adapted from `gokayfem/shader-skills`).',
    '- Clean-room optical mechanism study: `kajukabla/three-cinematic-dof` (copyright 2026 kajukabla, MIT; no upstream code bundled).',
    '- Clean-room thermal mechanism study: `maxliebscher/FireyJS` (copyright 2026 Max Liebscher and contributors, MIT; no upstream code or textures bundled).',
    '',
  ].join('\n');
}
