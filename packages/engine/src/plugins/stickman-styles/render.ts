/**
 * 将火柴人风格条目渲染为整片风格契约文件：STYLE.md、SKILL.md、style.json 与 ATTRIBUTION.md。
 */
import { marshalIndent } from '../../gojson';
import { LicenseName, PinnedVersion, runtimeFilesFor, SourceID, SourceName, type StickmanStyleEntry } from './stickman';

/** 渲染 STYLE.md（视觉不变量、16:9/9:16 双画幅安全区、色板、叙事配方与禁忌）。 */
export function renderStyleMD(entry: StickmanStyleEntry): string {
  const severity = entry.engine_contract.severity === 'error' ? '阻断级强契约（error）' : '建议级提醒（warn）';
  return [
    `# ${entry.cn}（${entry.en}）`,
    '',
    `> 来源：${SourceName}（\`${SourceID}/${entry.slug}\`，对标原型 ${entry.archetype}，${LicenseName} 许可，纯离线 Canvas2D）`,
    '',
    entry.summary,
    '',
    '## 1. 渲染引擎与双赛道适配契约',
    '- **要求引擎**：纯离线 Canvas2D 逐帧确定性绘制（复用本风格 `stickman/onset-stickman-kit.js`，零 Three.js、零原生依赖、零外网 CDN）',
    `- **门禁级别**：${severity}`,
    ...(entry.engine_contract.note ? [`- **执行说明**：${entry.engine_contract.note}`] : []),
    `- **适用场景**：${entry.uses.join('、')}`,
    '- **双赛道兼容**：无缝适配片场 `story` 单集/连载 Story Bible（同角色参数跨镜 100% 一致）以及 `speech` / `dialogue` 口播与多角色对话赛道。',
    '',
    '## 2. 推荐动效组合（`motion_effects`）',
    `- 推荐标识：${entry.motion_effects.map((id) => `\`${id}\``).join('、')}`,
    '- 分镜阶段可直接填入该镜头的 `motion_effects`（每镜最多 3 条）。',
    '',
    '## 3. 核心参考色板（优先遵守全片配色）',
    '| 角色 | 色值 | 用途 |',
    '|---|---|---|',
    `| 背景 Background | \`${entry.palette.bg}\` | 纸面、黑板、暗舞台或复古 CRT 底景 |`,
    `| 载体 Surface | \`${entry.palette.surface}\` | 白板、气泡、地面或暗影容器 |`,
    `| 主色 Primary | \`${entry.palette.primary}\` | 核心火柴人墨线或圆润主角主体色 |`,
    `| 辅色 Secondary | \`${entry.palette.secondary}\` | 辅助图示、环境色块或二号角色配色 |`,
    `| 强调 Accent | \`${entry.palette.accent}\` | 红蓝手绘箭头、警示红琥珀或涂鸦高亮 |`,
    `| 墨线 Ink | \`${entry.palette.ink}\` | 角色轮廓、五官表情与手绘边框 |`,
    '',
    '## 4. 双画幅安全区、视觉规格与叙事配方',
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

function archetypeGuidance(entry: StickmanStyleEntry): string[] {
  if (entry.slug === 'minimal-handdrawn') {
    return [
      '- 优先采用 `classic-stick` + 8fps `quantizeBoil(t, 8)` + `drawPaperBackground(ctx, w, h, { theme: "paper", grid: true })`。',
      '- 使用 `createStrokeSchedule` / `evaluateStrokeSchedule` 让图示节点、手绘箭头与 `drawScribbleFill` 高亮按旁白节拍依次展开。',
    ];
  }
  if (entry.slug === 'colorful-handdrawn') {
    return [
      '- 优先采用 `round-chibi` 体型 + `drawPaperBackground(..., { theme: "warm-pastel" })` + `drawWarmEnvironmentLayer(ctx, layout, t)`。',
      '- 多角色对话或连载故事中，把 Story Bible 里的 `shirtColor`、`hat`、`glasses`、`capeColor`、`heldProp` 固定写入角色 spec，确保跨镜外观一致。',
    ];
  }
  if (entry.slug === 'retro-tv-crt') {
    return [
      '- 采用 `computeSafeLayout(w, h, "crt-screen")` + `drawPaperBackground(..., { theme: "crt-night" })` + 白色 `round-chibi` 主角（持 `flashlight`）+ 顶层 `drawCrtOverlay(ctx, w, h, t)`。',
      '- 保持暗景中高对比白色主角清晰可读，仅用单一警示红点（红眼/REC/惊叹号）制造深夜悬疑张力。',
    ];
  }
  if (entry.slug === 'survival-drama') {
    return [
      '- 采用 `computeSafeLayout(w, h, "dramatic-stage")` + `drawPaperBackground(..., { theme: "dark-stage" })` + 粉笔白 `classic-stick` 角色 + `drawDramaStageOverlay(ctx, layout, t, { alertText })`。',
      '- 在关键冲突/拍桌/反转帧调用 `computeCameraShake(t, triggerAt)` 叠加短促衰减微镜头抖动，避免全程晃动。',
    ];
  }
  if (entry.slug === 'character-explainer') {
    return [
      '- 必须调用 `computeSafeLayout(w, h, "split-explainer")`：横屏自动左讲台 + 右白板，竖屏自动上白板 + 下讲台（全部避开底部字幕与竖屏右侧互动栏）。',
      '- 用 `drawExplainerBoard(ctx, layout.board, { title, items, t })` 呈现 3–4 条结构化步骤或对比柱，再由主讲角色配合 `pointer` 与红箭头引导视线。',
    ];
  }
  return [
    '- 采用 `computeSafeLayout(w, h, "sketch-canvas")` + `createStrokeSchedule` / `evaluateStrokeSchedule` 按时间顺序驱动地平线、`drawStickman(..., { progress })`、箭头与卡片逐笔落笔。',
    '- 将当前活跃笔划返回的 `res.tip` 传给 `drawPenNib(ctx, tip.x, tip.y)`，绘毕后自动收笔避免遮挡角色或文案。',
  ];
}

/** 渲染 SKILL.md（离线路径接线、核心 API 速查与双画幅/双赛道准则）。 */
export function renderSkillMD(entry: StickmanStyleEntry): string {
  const files = runtimeFilesFor(entry);
  const rows = [
    '| `STYLE.md` | 视觉法则、16:9/9:16 安全区、色板、叙事配方与禁忌 |',
    ...files.map((rel) =>
      rel.endsWith('.html')
        ? `| \`${rel}\` | 可直接参考的离线起步模板（替换 \`__W__\` / \`__H__\` / \`__DUR__\`，原生兼容 16:9 与 9:16） |`
        : `| \`${rel}\` | 本风格内置离线确定性火柴人运行库模块 |`,
    ),
    '| `THIRD_PARTY_NOTICES.md` | MIT 开源参考声明（致谢 `kaomei/stickman-video-director`） |',
  ];

  return [
    `# ${entry.cn}（${entry.en}）— HyperFrames 实现指南`,
    '',
    `本风格来自内置「${SourceName}」（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可），100% 离线运行于片场原生 Canvas2D + HyperFrames 引擎，零原生二进制与零外网依赖。`,
    '',
    '| 文件 | 用途 |',
    '|---|---|',
    ...rows,
    '',
    '## 规则（渲染镜头时）',
    '1. **纯离线 Canvas2D 入口**：直接通过相对路径 ESM 导入 `./stickman/onset-stickman-kit.js`，零 Three.js、零 CDN、零远程字体。',
    `2. **从模板起步并按剧本重构**：参考 \`stickman/${entry.template}\` 写出本镜头 \`index.html\`，替换 \`__W__\`、\`__H__\`、\`__DUR__\`，并完全按本镜头台词、Story Bible 角色设定与分镜节奏重建表演与图示。`,
    '3. **100% 确定性与双画幅安全区**：所有线抖动（`quantizeBoil`）、关节动作（`evaluateStickmanPose`）、逐笔进度（`evaluateStrokeSchedule`）与微震均由时间 `t` 闭式求值，严禁 `Math.random()`、`Date.now()`、`performance.now()`、`requestAnimationFrame`；务必调用 `computeSafeLayout` 避让底部字幕区（16:9 底部 16%，9:16 底部 19% + 右侧 11%）。',
    '4. **时间轴与静音**：纯 Canvas 渲染时在 `#root` 保留 `data-no-timeline`；若叠加 `SceneKit.captions` 或 GSAP 时间轴则去掉它并注册 `window.__timelines`。严禁在镜头内输出音轨。',
    '',
    '## 本风格专项要点',
    ...archetypeGuidance(entry),
    '',
    '## 核心运行库 API 速查（`./stickman/onset-stickman-kit.js`）',
    '- **手绘抖动线与逐笔调度**：`quantizeBoil(t, 8|10)`、`drawHandLine`、`drawHandPolyline`、`drawHandCircle` / `drawHandEllipse`、`drawHandRect`、`drawHandArrow`、`drawScribbleFill`、`createStrokeSchedule` / `evaluateStrokeSchedule`（全部支持 `progress ∈ [0, 1]` 并返回 `{ tip }`）。',
    '- **多关节火柴人/圆头角色 Rig**：`evaluateStickmanPose(action, t, opts)` 与 `drawStickman(ctx, spec, opts)`，支持 `classic-stick` / `round-chibi` 双体型、12 种动作（`idle/walk/run/point/shrug/facepalm/shock/think/deskSlam/cheer/talk/sit`）、7 种表情（`neutral/happy/angry/worried/surprised/smug/tired`）、头饰（`cap/beanie/crown/fedora/headband/halo`）、眼镜/领带/披风、8 种手持道具（`book/torch/phone/magnifier/pointer/shield/mug/flashlight`）、6 种漫画符号（`drawEmoteBadge`）与气泡（`drawSpeechBubble`）。',
    '- **舞台与宿主绑定**：`computeSafeLayout(w, h, mode)`、`drawPaperBackground`、`drawWarmEnvironmentLayer`、`drawCrtOverlay`、`drawDramaStageOverlay`、`computeCameraShake`、`drawExplainerBoard`、`drawPenNib`、`bindStickmanStage(canvas, drawFrame)`。',
    '',
  ].join('\n');
}

/** 渲染 style.json（纯 2D 风格不声明 shared_runtimes，保持零 3D 运行时开销）。 */
export function renderStyleJSON(entry: StickmanStyleEntry): string {
  return (
    marshalIndent({
      source: SourceID,
      slug: entry.slug,
      order: entry.order,
      archetype: entry.archetype,
      template: entry.template,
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
export function renderAttributionMD(entry: StickmanStyleEntry): string {
  return [
    '# Attribution & License',
    '',
    `- Style: ${entry.cn} / ${entry.en} (\`${SourceID}/${entry.slug}\`, archetype ${entry.archetype})`,
    `- Version: \`${PinnedVersion}\``,
    `- License: ${LicenseName} License (see \`LICENSE\` and \`THIRD_PARTY_NOTICES.md\`)`,
    '- Offline 2D Runtime: Zero-dependency deterministic Canvas2D runtime (`stickman/`), zero native bindings (`@napi-rs/canvas` / `sharp`), zero Three.js overhead, zero external CDNs.',
    '- Open-Source Inspiration: Inspired by MIT-licensed `kaomei/stickman-video-director` (`directing-stickman-videos`); see `THIRD_PARTY_NOTICES.md` for full license notice.',
    '',
  ].join('\n');
}
