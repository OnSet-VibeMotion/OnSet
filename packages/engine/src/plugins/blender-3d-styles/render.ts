/** Render the portable OnSet film-style contract for one curated Blender style. */
import { marshalIndent } from '../../gojson';
import {
  type BlenderStyleEntry,
  LicenseName,
  PinnedCommit,
  PinnedVersion,
  SharedRuntimes,
  SourceID,
  SourceName,
  ThreeVersion,
  UpstreamRepo,
} from './blender_3d';

export function renderStyleMD(entry: BlenderStyleEntry): string {
  return [
    `# ${entry.cn}（${entry.en}）`,
    '',
    `> ${SourceName} · \`${SourceID}/${entry.slug}\` · ${LicenseName} · Blender optional`,
    '',
    entry.summary,
    '',
    '## 渲染路线（先探测，不让可选后端阻断整片）',
    '1. 先用 `blender --version`（不在 PATH 时用安装目录中的可执行文件）确认 Blender 可用。复杂倒角产品、雕塑、Geometry Nodes 或绑定角色优先 Mode A：Blender → GLB → Three.js Cinema PBR。',
    '2. 真路径追踪反射/折射、全局光照、布料/流体或 Grease Pencil NPR 用 Mode B：Blender Cycles/EEVEE → 帧序列 → HyperFrames。先 proof，记录实际单帧耗时（runner 提供时读取 `sec_per_image`）并估算全片成本。',
    '3. Blender 不存在或不可用时，使用随风格附带的 `blender-3d/template-fallback.html` 与共享 `createCinemaStage`，不得仅因缺 Blender 让视频失败。',
    `- **Three.js 契约**：${entry.engine_contract.note}`,
    '',
    '## 视觉不变量',
    `- **排版**：${entry.typography}`,
    `- **构图**：${entry.composition}`,
    `- **材质**：${entry.texture}`,
    `- **运动**：${entry.motion_grammar}`,
    `- **推荐动效**：${entry.motion_effects.map((id) => `\`${id}\``).join('、')}`,
    '',
    '| 色彩角色 | 色值 |',
    '|---|---|',
    ...Object.entries(entry.palette).map(([role, color]) => `| ${role} | \`${color}\` |`),
    '',
    '## 禁忌',
    ...entry.taboos.map((item) => `- ${item}`),
    '',
  ].join('\n');
}

export function renderSkillMD(entry: BlenderStyleEntry): string {
  const product = entry.slug === 'blender-product-cycles';
  const inkWash = entry.slug === 'blender-ink-wash';
  return [
    `# ${entry.cn} — OnSet / HyperFrames 实现指南`,
    '',
    `本风格策展自 MIT 项目 \`${UpstreamRepo}\`，但 Blender 与完整 npm 包均为可选。共享运行时：\`${SharedRuntimes.join('、')}\`。`,
    '',
    '| 文件 | 用途 |',
    '|---|---|',
    '| `STYLE.md` | 风格、构图、材质与路线不变量 |',
    '| `blender-3d/template-fallback.html` | 无 Blender 也能渲染的 Three.js + Cinema PBR / NPR 起步模板 |',
    '| `guides/core-workflow.md` | Blender 直接无头命令、保存与结果核验、完整上游互操作 |',
    '| `guides/modeling-pbr.md` | 倒角/布尔堆栈、Principled PBR、UV 与烘焙 |',
    '| `guides/lighting-camera.md` | HDRI、AgX、16:9 / 9:16 非对称标题安全区 |',
    '| `guides/render-export-qa.md` | proof、`sec_per_image`、GLB 重导入与 HyperFrames 包装 |',
    '',
    '## 开工顺序',
    '1. 先读四份 guides 中与当前任务有关的部分，再用 `blender --version`（或安装目录中的可执行文件）确认程序可用；完整 28 skills / 45 tools 可用 `npx @el4cteo/blender-skills --project .` 安装。',
    '2. **Mode A（默认混合）**：Blender 负责复杂模型与 GLB，Three.js 负责相机、动画与 HTML 字体。GLB 重导入核对三角形、UV、变换、材质与动画。',
    '3. **Mode B（直接渲染）**：只有路径追踪、GI、模拟或 Grease Pencil 确有必要时采用。先渲染代表 proof，记录实际单帧耗时（runner 提供时读取 `sec_per_image`）并乘以帧数报估算，再渲染无损序列。',
    '4. **Fallback（无 Blender）**：复制 `blender-3d/template-fallback.html` 为镜头 `index.html`，替换 `__W__`、`__H__`、`__DUR__`、`__STYLE__`；`__STYLE__` 写本风格 slug。',
    '',
    product
      ? '本风格回退使用 `createCinemaStage`、AgX、HDRI studio-softbox、PBR 倒角主体与接触关系；可换入 GLB hero，但保留右侧/顶部标题留白。'
      : inkWash
        ? '本风格面向东亚水墨宣纸渲染（洁净室灵感源自 MIT `yuhwanjun/blender-ink`）：Blender 路线使用 EEVEE Shader-to-RGB 五阶墨色、程序化宣纸纤维纹理与 Grease Pencil 枯笔轮廓；回退模板使用共享 Three.js 多层山石剪影、选择性墨线与朱砂印章点缀。'
        : '本风格回退使用真实 Three.js 几何、清晰 cel 色带、`EdgesGeometry` 选择轮廓与 HTML 编辑排版；可换入 GLB 建筑，但保留纸色留白与线宽层级。',
    '',
    '## HyperFrames 与引擎门禁',
    '- 使用离线 importmap：`three` → `./vendor/three/three.module.js`，`three/addons/` → `./vendor/three/addons/`，`onset-fx/` → `./vendor/onset-fx/`，`stage/` → `./vendor/stage/`。',
    '- 回退模板已经接好 `window.__hf.buildReady`、`hf-seek`、`window.__ONSET_STAGE__` 与视锥 QA；不要引入 `Math.random()`、真实时钟或 `requestAnimationFrame`。',
    '- 直接 Blender 帧包装在前 50 行声明 `// onset-engine-deviation: threejs -> blender-cycles | reason: …`（NPR 用 `blender-eevee`），图片 decode 用 `waitUntil`，不自动播放视频。',
    '- 纯 Canvas + HTML 且没有 GSAP 时间轴时保留 `data-no-timeline`；镜头不输出音轨。',
    '',
  ].join('\n');
}

export function renderStyleJSON(entry: BlenderStyleEntry): string {
  return `${marshalIndent({
    source: SourceID,
    slug: entry.slug,
    order: entry.order,
    template: `blender-3d/${entry.template}`,
    cn: entry.cn,
    en: entry.en,
    category_cn: entry.category_cn,
    category_en: entry.category_en,
    uses: entry.uses,
    summary: entry.summary,
    tags: entry.tags,
    license: LicenseName,
    upstream: UpstreamRepo,
    upstream_commit: PinnedCommit,
    version: PinnedVersion,
    three_version: ThreeVersion,
    shared_runtimes: [...SharedRuntimes],
    motion_effects: entry.motion_effects,
    engine_contract: entry.engine_contract,
    palette: entry.palette,
    blender_optional: true,
    fallback: 'threejs-cinema-pbr',
  })}\n`;
}

export function renderAttributionMD(entry: BlenderStyleEntry): string {
  return [
    '# Attribution & License',
    '',
    `- Style: ${entry.cn} / ${entry.en} (\`${SourceID}/${entry.slug}\`)`,
    `- Curated from: https://github.com/${UpstreamRepo}`,
    `- Pinned commit: \`${PinnedCommit}\``,
    `- License: ${LicenseName} (copyright 2026 EL4CTEO; see \`LICENSE\`)`,
    '- Four workflow guides are OnSet-specific adaptations; templates and integration are original OnSet work. No upstream executable or Python runner is bundled.',
    '- Install `@el4cteo/blender-skills` for all 28 skills and 45 headless tools; it is optional and not redistributed here.',
    `- Offline fallback: shared \`three@${ThreeVersion}\`, \`onset-fx\`, and Wave 14 Cinema PBR \`stage\` (MIT).`,
    '',
  ].join('\n');
}
