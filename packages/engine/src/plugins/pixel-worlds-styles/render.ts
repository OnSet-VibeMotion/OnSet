/**
 * 将 pixel-worlds 风格条目渲染为整片风格契约文件：STYLE.md、SKILL.md、style.json 与 ATTRIBUTION.md。
 */
import { marshalIndent } from '../../gojson';
import {
  LicenseName,
  PinnedCommit,
  PinnedVersion,
  type PixelWorldsStyleEntry,
  SharedRuntimes,
  SourceID,
  SourceName,
  ThreeVersion,
  UpstreamRepo,
  UpstreamVersion,
} from './pixel_worlds';

/** 渲染 STYLE.md（视觉不变量、渲染引擎契约、色板、效果配方与禁忌）。 */
export function renderStyleMD(entry: PixelWorldsStyleEntry): string {
  const severity = entry.engine_contract.severity === 'error' ? '阻断级强契约（error）' : '建议级提醒（warn）';
  const lines = [
    `# ${entry.cn}（${entry.en}）`,
    '',
    `> 来源：${SourceName}（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可，离线 \`three@${ThreeVersion}\` + \`onset-fx\` + \`pixel-worlds/diorama-kit.js\`）`,
    '',
    entry.summary,
    '',
    '## 1. 渲染引擎契约',
    `- **要求引擎**：Three.js 真 3D（必须引入离线 \`vendor/three/three.module.js\`、\`vendor/onset-fx/\` 与本地 \`pixel-worlds/diorama-kit.js\`，严禁 CSS 3D 伪装或外网 CDN）`,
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
    `| 背景 Background | \`${entry.palette.bg}\` | 天空 / 底景基调 |`,
    `| 载体 Surface | \`${entry.palette.surface}\` | 顶部草皮层与微缩表面 |`,
    `| 主色 Primary | \`${entry.palette.primary}\` | 土壤层与木质主体 |`,
    `| 辅色 Secondary | \`${entry.palette.secondary}\` | 岩石层、装饰与配景 |`,
    `| 强调 Accent | \`${entry.palette.accent}\` | 发光水晶、火花粒子与重音 |`,
    `| 墨线 Ink | \`${entry.palette.ink}\` | 反转法线描边 / 阴影与轮廓线 |`,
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

/** 渲染 SKILL.md（离线 importmap 接线、diorama-kit API 速查与视锥探针约定）。 */
export function renderSkillMD(entry: PixelWorldsStyleEntry): string {
  const isCel = entry.slug === 'diorama-cel-3d';
  const recipeLines = isCel
    ? [
        '- `buildCutawayCube({ size, depth, seed, palette, caves })`：4 分层色带（草皮/土壤/岩石/基岩）+ 四面独立剖面洞穴 + 漂浮碎片，全部由 seed 确定性驱动。',
        '- `createCelMaterial({ color, midColor, shadowColor, rimColor, halftone: true, emissive, emissiveIntensity })`：3 阶阶梯赛璐璐 + 菲涅尔逆光缘 + 阴影半调网点（来自 onset-fx/materials.js）。',
        '- `createOutlineMesh(mesh, { color: "#1b1730", thickness: 0.03 })`：反转法线墨线外壳，挂在浮岛立方体每个面上。',
        '- `createWaterPlane({ size, color, ripple, period })`：闭式 f(t) 涟漪水面（update(t) 驱动顶点正弦位移）。',
        '- `createFoliage({ ground, size, count, seed, palette })` + `createSparkEmitter({ count, bounds, color, seed })`：确定性植被摇摆 + 火花粒子。',
        '- `applyFloatingBreath(group, { amplitude, period, spin })`：闭式悬浮呼吸 + 微自转。',
      ]
    : [
        '- `buildCutawayCube({ size, depth, seed, palette, caves })`：与赛璐璐同款浮岛立方体，使用更对比的像素色板。',
        '- `createPixelartPass(renderer, { pixelScale, palette, ditherStrength })`：低分辨率 NearestFilter + 低分辨率整数坐标 Bayer 4×4 抖动 + Oklab 最近色量化。创建 stage 时传入 `renderHook: ({ scene, camera }) => pixelPass.render(scene, camera)`；`seek` 与 `stage.render` 都会经过该钩子。',
        '- 顶部主体一律使用 `new THREE.MeshBasicMaterial({ color })` 平涂色块，**不引入赛璐璐渐变或描边**。',
        '- `createWaterPlane` / `createFoliage` / `createSparkEmitter` / `applyFloatingBreath`：与赛璐璐完全同款的闭式确定性模块，只是平涂色块参与量化。',
        '- 等距正交相机（`cameraType: "orthographic"`），关闭 antialias 与 shadows。',
      ];

  return [
    `# ${entry.cn}（${entry.en}）— HyperFrames 实现指南`,
    '',
    `本风格来自内置「${SourceName}」（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可），由公共离线池自动挂载 \`vendor/three/\`（\`three@${ThreeVersion}\` + 后处理 addons）与 \`vendor/onset-fx/\`，并随风格目录拷入 \`pixel-worlds/diorama-kit.js\`（清洁室离线辅助运行时）。`,
    '',
    '| 文件 | 用途 |',
    '|---|---|',
    '| `STYLE.md` | 材质法则、色板、构图、效果配方与禁忌 |',
    `| \`pixel-worlds/${entry.template}\` | 含双端相对路径 \`importmap\` 与 \`playStage()\` 接线的离线 3D 起步模板 |`,
    '| `pixel-worlds/diorama-kit.js` | 浮岛立方体构建器 + 确定性水体/植被/粒子/悬浮呼吸 + 像素量化后处理 |',
    '| `vendor/three/three.module.js` | 公共池自动软链挂载的离线 `three@0.187.0` 单文件 ESM |',
    '| `vendor/onset-fx/{materials,stage-host}.js` | 赛璐璐材质 + 反转法线描边 + `hf-seek` 宿主 |',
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
    `2. **从模板起步**：参考 \`pixel-worlds/${entry.template}\` 写出本镜头的 \`index.html\`，替换 \`__W__\`、\`__H__\`、\`__DUR__\`，并完全按本镜头 \`prompt.md\` 重新设计浮岛主体、配色与镜头调度。`,
    '3. **确定性求值与 W1-A 视锥探针**：用 `createStageHost` + `playStage` 接入 `hf-seek`，并对浮岛根组调用 `stage.registerHero("main", island)` 暴露 `window.__onsetQA`；严禁 `Math.random()`、`Date.now()`、`performance.now()`、`requestAnimationFrame`。',
    '4. **时间轴与静音**：仅使用 Three.js Canvas 时在 `#root` 保留 `data-no-timeline`；叠加 `SceneKit.captions` 时去掉它并注册 `window.__timelines`。严禁输出音轨。',
    '',
    '## `pixel-worlds/diorama-kit.js` 常用 API 速查',
    ...recipeLines,
    '- `hash2(ix, iz, seed)`：纯函数二维整数哈希，用来摆放装饰物（岩石/草丛/晶体），保证 seed 不变位置就不变。',
    '',
  ].join('\n');
}

/** 渲染 style.json（含 engine_contract、shared_runtimes 与上游 commit 结构化元数据）。 */
export function renderStyleJSON(entry: PixelWorldsStyleEntry): string {
  return (
    marshalIndent({
      source: SourceID,
      slug: entry.slug,
      version: PinnedVersion,
      license: LicenseName,
      upstream: UpstreamRepo,
      upstream_version: UpstreamVersion,
      upstream_commit: PinnedCommit,
      three_version: ThreeVersion,
      shared_runtimes: [...SharedRuntimes],
      cn: entry.cn,
      en: entry.en,
      category_cn: entry.category_cn,
      category_en: entry.category_en,
      uses: [...entry.uses],
      summary: entry.summary,
      tags: [...entry.tags],
      motion_effects: [...entry.motion_effects],
      engine_contract: {
        required: [...entry.engine_contract.required],
        severity: entry.engine_contract.severity,
        note: entry.engine_contract.note,
      },
      palette: { ...entry.palette },
      template: `pixel-worlds/${entry.template}`,
    }) + '\n'
  );
}

/** 渲染 ATTRIBUTION.md（MIT 归属 + 清洁室重写说明）。 */
export function renderAttributionMD(_entry: PixelWorldsStyleEntry): string {
  return [
    '# Attribution & License',
    '',
    `本风格（\`${SourceID}\`）源自一个 MIT 许可的开源项目，经清洁室离线重写为 OnSet HyperFrames 风格库：`,
    '',
    `1. **${UpstreamRepo}**`,
    `   - Upstream: https://github.com/${UpstreamRepo}`,
    `   - Version: \`${UpstreamVersion}\``,
    `   - Pinned commit: \`${PinnedCommit}\``,
    `   - License: ${LicenseName}（见 \`LICENSE\`）`,
    '   - 概念参考：浮岛等距立方体（4 分层 + 四面剖面洞穴）、cel-outline + 3D pixelart 双管线、确定性水体/植被/粒子。',
    '   - 清洁室重写：\`pixel-worlds/diorama-kit.js\` 全部源码由 OnSet 贡献者按上游概念从零实现，零上游代码粘贴。',
    '   - 排除：上游 WebGPU/TSL 管线、CLI 脚本、Tauri 桌面包装、example worlds、海报源图。',
    '',
    '2. **OnSet 公共离线运行时池**',
    `   - \`assets/runtime/three/\`（\`three@${ThreeVersion}\` + addons，MIT）`,
    '   - `assets/runtime/onset-fx/`（材质 + 后处理 + 舞台宿主，MIT）',
    `   - 经 \`shared_runtimes: ${JSON.stringify([...SharedRuntimes])}\` 软链挂载，全仓 three.module.js 永远单份。`,
    '',
  ].join('\n');
}
