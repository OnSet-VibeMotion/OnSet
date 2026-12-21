/**
 * 将模拟胶片与故障后处理风格条目渲染为契约文件：STYLE.md、SKILL.md（严格 <200 行）、style.json 与 ATTRIBUTION.md。
 */
import { marshalIndent } from '../../gojson';
import {
  type AnalogFxStyleEntry,
  LicenseName,
  PinnedVersion,
  runtimeFilesFor,
  SourceID,
  SourceName,
} from './analog_fx';

/** 渲染 STYLE.md（视觉不变量、默认滤镜链 DSL、色板、效果配方与禁忌）。 */
export function renderStyleMD(entry: AnalogFxStyleEntry): string {
  const severity = entry.engine_contract.severity === 'error' ? '阻断级强契约（error）' : '建议级提醒（warn）';
  return [
    `# ${entry.cn}（${entry.en}）`,
    '',
    `> 来源：${SourceName}（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可，离线 WebGL 2 多 Pass + Canvas 2D 回退）`,
    '',
    entry.summary,
    '',
    '## 1. 渲染引擎与声明式滤镜链契约',
    '- **要求引擎**：离线 WebGL 2 多 Pass GLSL 后处理管线（`./analog-fx/engine.js`，软件渲染或无 WebGL 2 时自动启用确定性 Canvas 2D 回退；零 Three.js、零外网 CDN）',
    `- **门禁级别**：${severity}`,
    ...(entry.engine_contract.note ? [`- **执行说明**：${entry.engine_contract.note}`] : []),
    `- **默认滤镜链 DSL**：\`${entry.filter_chain}\``,
    `- **适用场景**：${entry.uses.join('、')}`,
    '',
    '## 2. 推荐动效组合（`motion_effects`）',
    `- 推荐标识：${entry.motion_effects.map((id) => `\`${id}\``).join('、')}`,
    '- 分镜阶段可直接填入该镜头的 `motion_effects`（每镜最多 3 条）。',
    '',
    '## 3. 核心参考色板（优先遵守全片配色）',
    '| 角色 | 色值 | 用途 |',
    '|---|---|---|',
    `| 背景 Background | \`${entry.palette.bg}\` | 主底景与暗部基调 |`,
    `| 载体 Surface | \`${entry.palette.surface}\` | 视窗容器、标题卡与中景平面 |`,
    `| 主色 Primary | \`${entry.palette.primary}\` | 核心光源、波形或叙事视觉焦点 |`,
    `| 辅色 Secondary | \`${entry.palette.secondary}\` | 辅助色彩分层与对比元素 |`,
    `| 强调 Accent | \`${entry.palette.accent}\` | 警示读数、高光点睛与眩光触发源 |`,
    `| 墨线 Ink | \`${entry.palette.ink}\` | 清晰可读文字、取景框线与高对比轮廓 |`,
    '',
    '## 4. 视觉规格、双画幅构图与效果配方',
    `- **排版气质**：${entry.typography}`,
    `- **双画幅构图（16:9 / 9:16）**：${entry.composition}`,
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
  ].join('\n');
}

/** 渲染 SKILL.md（离线接线、8 滤镜 DSL 速查与双画幅规则，严格控制在 80 行以内）。 */
export function renderSkillMD(entry: AnalogFxStyleEntry): string {
  const files = runtimeFilesFor(entry);
  const rows = [
    '| `STYLE.md` | 视觉不变量、默认滤镜链 DSL、色板、效果配方与禁忌 |',
    ...files.map((rel) =>
      rel.endsWith('.html')
        ? `| \`${rel}\` | 可直接参考的离线双画幅起步模板（替换 \`__W__\` / \`__H__\` / \`__DUR__\`） |`
        : rel.endsWith('filters.json')
          ? `| \`${rel}\` | 机器可读 8 个物理模拟滤镜与参数范围目录（供精准调参） |`
          : `| \`${rel}\` | 离线 WebGL 2 多 Pass 后处理与确定性回退运行库 |`,
    ),
  ];

  return [
    `# ${entry.cn}（${entry.en}）— HyperFrames 实现指南`,
    '',
    `本风格来自内置「${SourceName}」（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可），100% 离线运行于片场原生 WebGL 2 + Canvas 2D 回退管线，零 Three.js 与零外网依赖。`,
    '',
    '| 文件 | 用途 |',
    '|---|---|',
    ...rows,
    '',
    '## 规则（渲染镜头时）',
    '1. **纯离线入口**：直接导入 `./analog-fx/engine.js` 的 `bindAnalogStage` 或 `createAnalogPipeline`，零 CDN、零外链字体。',
    `2. **从模板起步并按剧本重构**：参考 \`analog-fx/${entry.template}\` 写出本镜头 \`index.html\`，替换 \`__W__\`、\`__H__\`、\`__DUR__\`，并完全按本镜头台词与分镜内容重绘源画面。`,
    '3. **声明式滤镜链 DSL 调参**：通过 `chain` 字符串组合滤镜（例如 `vhs-tape+crt-tube?vhs-tape.track=0.6&crt-tube.scanline=0.4`），或用 `dynamicChain(t)` 按时间闭式调制转场进度（如 `tape-glitch-wipe.progress`）；完整参数范围查 `analog-fx/filters.json`。',
    '4. **100% 确定性与双画幅安全区**：所有颗粒与抖动均来自确定性 `seed` 噪声表与 `hf-seek` 时间 `t`，严禁 `Math.random()`、`Date.now()`、`performance.now()`、`requestAnimationFrame`；使用 `computeAnalogLayout(w, h)` 自动避让 16:9 与 9:16 字幕区。',
    '5. **时间轴与静音**：纯 Canvas 渲染保留 `data-no-timeline`；若叠加 `SceneKit.captions` 或 GSAP 时间轴则去掉它并注册 `window.__timelines`。严禁输出音轨。',
    '',
    '## 内置 8 个物理建模滤镜速查（详见 `analog-fx/filters.json`）',
    '- `vhs-tape`：`track` / `chroma` / `jitter` / `wear`（YIQ 色度串色、磁头行抖、跟踪雪花）',
    '- `crt-tube`：`scanline` / `curvature` / `mask` / `vignette`（球面畸变、RGB 荧光栅格、扫描线）',
    '- `chroma-lens`：`aberration` / `distortion` / `falloff`（镜头横向色散与径向渐晕）',
    '- `film-grain`：`amount` / `size` / `halation` / `warmth`（24fps 银盐颗粒与红橙片基光晕）',
    '- `scan-synth`：`displacement` / `density` / `phase` / `tint`（Rutt-Etra 亮度扫描偏转）',
    '- `tape-glitch-wipe`：`progress` / `blocks` / `desync`（磁带跟踪撕裂转场）',
    '- `signal-dropout`：`intensity` / `rate` / `streak`（射频与磁粉水平丢帧脉冲）',
    '- `anamorphic-bloom`：`threshold` / `intensity` / `streak` / `tint`（宽银幕水平拉丝眩光）',
    '',
  ].join('\n');
}

/** 渲染 style.json（零 Three.js，不声明 shared_runtimes）。 */
export function renderStyleJSON(entry: AnalogFxStyleEntry): string {
  return (
    marshalIndent({
      source: SourceID,
      slug: entry.slug,
      order: entry.order,
      template: entry.template,
      filter_chain: entry.filter_chain,
      cn: entry.cn,
      en: entry.en,
      category_cn: entry.category_cn,
      category_en: entry.category_en,
      uses: entry.uses,
      summary: entry.summary,
      tags: entry.tags,
      license: LicenseName,
      version: PinnedVersion,
      motion_effects: entry.motion_effects,
      engine_contract: entry.engine_contract,
      palette: entry.palette,
    }) + '\n'
  );
}

/** 渲染 ATTRIBUTION.md。 */
export function renderAttributionMD(entry: AnalogFxStyleEntry): string {
  return [
    '# Attribution & License',
    '',
    `- Style: ${entry.cn} / ${entry.en} (\`${SourceID}/${entry.slug}\`)`,
    `- Version: \`${PinnedVersion}\``,
    `- License: ${LicenseName} License (see \`LICENSE\` and \`THIRD_PARTY_NOTICES.md\`)`,
    '- Offline Runtime: Clean-room WebGL 2 multi-pass GLSL + deterministic Canvas 2D fallback (`analog-fx/`), zero Three.js copies, zero external CDNs.',
    '- Design Inspiration: Physical analog video signal-chain decomposition inspired by MIT-licensed `dmitrykurash/vhs-productions` (see `THIRD_PARTY_NOTICES.md`).',
    '',
  ].join('\n');
}
