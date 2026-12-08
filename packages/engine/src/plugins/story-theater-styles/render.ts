/**
 * 将故事剧场风格条目渲染为整片风格契约文件：STYLE.md、SKILL.md、style.json 与 ATTRIBUTION.md。
 */
import { marshalIndent } from '../../gojson';
import {
  is3DMode,
  LicenseName,
  PinnedVersion,
  runtimeFilesFor,
  SourceID,
  SourceName,
  type StoryTheaterStyleEntry,
  sharedRuntimesFor,
  ThreeVersion,
} from './story_theater';

/** 渲染 STYLE.md（视觉不变量、渲染引擎契约、色板、效果配方与禁忌）。 */
export function renderStyleMD(entry: StoryTheaterStyleEntry): string {
  const is3d = is3DMode(entry.mode);
  const severity = entry.engine_contract.severity === 'error' ? '阻断级强契约（error）' : '建议级提醒（warn）';
  const engineLine = is3d
    ? `Three.js 真 3D（复用公共离线 \`vendor/three/three.module.js\`、\`vendor/onset-fx/\`、\`vendor/klipp/\` 与本风格 \`story-theater/\` 运行库，严禁 CSS 3D 伪装或外网 CDN）`
    : '纯离线 Canvas2D 逐帧确定性绘制（零 Three.js 拷贝、零外网 CDN）';
  const runtimeTag = is3d ? `离线 \`three@${ThreeVersion}\` + \`onset-fx\` + \`klipp\`` : '纯离线 Canvas2D';

  return [
    `# ${entry.cn}（${entry.en}）`,
    '',
    `> 来源：${SourceName}（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可，${runtimeTag}）`,
    '',
    entry.summary,
    '',
    '## 1. 渲染引擎契约',
    `- **要求引擎**：${engineLine}`,
    `- **门禁级别**：${severity}`,
    ...(entry.engine_contract.note ? [`- **执行说明**：${entry.engine_contract.note}`] : []),
    '- **适用场景**：' + entry.uses.join('、'),
    ...(is3d
      ? [
          '- **显式偏离豁免**：若单镜确有充分创意理由需要降级，须在入口顶部 50 行写注释 `// onset-engine-deviation: threejs -> <replacement> | reason: <理由>`。',
        ]
      : []),
    '',
    '## 2. 推荐动效组合（`motion_effects`）',
    `- 推荐标识：${entry.motion_effects.map((id) => `\`${id}\``).join('、')}`,
    '- 分镜阶段可直接填入该镜头的 `motion_effects`（每镜最多 3 条）。',
    '',
    '## 3. 核心参考色板（优先遵守全片配色）',
    '| 角色 | 色值 | 用途 |',
    '|---|---|---|',
    `| 背景 Background | \`${entry.palette.bg}\` | 主舞台与天空/底景基调 |`,
    `| 载体 Surface | \`${entry.palette.surface}\` | 地面、墙体、漫画纸底或绘本纸基 |`,
    `| 主色 Primary | \`${entry.palette.primary}\` | 核心场景主体与视觉重心 |`,
    `| 辅色 Secondary | \`${entry.palette.secondary}\` | 角色服装、层次配景与次级块面 |`,
    `| 强调 Accent | \`${entry.palette.accent}\` | 火把灯笼、单一血红亮点或温暖光斑 |`,
    `| 墨线 Ink | \`${entry.palette.ink}\` | 阴影轮廓、漫画格边框或手绘暖墨线 |`,
    '',
    '## 4. 视觉规格与叙事配方',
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
  ].join('\n');
}

function skillApiGuide(entry: StoryTheaterStyleEntry): string[] {
  if (entry.mode === 'voxel-3d') {
    return [
      '- `createVoxelAtlas(THREE, { seed })`：100% 程序化离线生成 24 种方块 / 28 张 16×16 像素贴图（`THREE.NearestFilter`，含草方块、泥土、石块、圆石、石砖、橡木原木/木板、深色木板、树叶、动态水面、玻璃、书架、红砖、雪块、沙子、木箱、篝火、灯笼等）；每帧调用 `atlas.updateWater(t)` 驱动确定性水波。',
      '- `createVoxelCharacter(THREE, spec)` + `poseCharacter(char, action, t, phase)`：参考 `skinview3d` 比例的 6 关节方块角色（头/帽层、躯干/夹克层、Classic 4px / Slim 3px 左右臂、左右腿、可选披风与手持道具 `torch/lantern/book/sword/letter/staff`），同一参数跨镜 100% 保持一致；动作库支持 `idle/walk/run/talk/wave/nod/shakeHead/shock/sit/holdItem`。',
      '- `createVoxelWorld({ seed })` / `buildStagePreset(name)` + `buildVoxelMesh(THREE, world, atlas)`：支持声明式筑景与 7 套故事舞台预设（`village_cottage`、`forest_clearing`、`cozy_study`、`stone_tavern`、`torch_cave`、`rainy_street`、`snow_camp`），自动邻接面剔除（Face Culling）并计算 4 级角落顶点体素 AO。',
      '- `applyAtmosphere(THREE, scene, preset, { lightPoints })`：一键切换 `day` / `sunset` / `night` / `rain` 四套剧场时段光影，自动挂接火把点光源、漂浮体素云、星芒或雨丝粒子并由 `atmosphere.update(t)` 闭式驱动。',
      '- `buildTheaterCameraRig(...)` + `createCutsceneDirector(...)` + `stage.attachDirector(director)`：原生对接片场 `Shared Stage` 与 `ClearShot` / `VirtualCamera`，直接拍建置全景、正反打对话、过肩镜头与慢推特写；严禁堆砌遮挡人物的 PPT 大字卡片。',
    ];
  }
  if (entry.mode === 'clay-3d') {
    return [
      '- `quantizeStopMotion(t, 12, phase)`：将连续时间确定性量化为 12fps 步进时间（`Math.floor(t * 12) / 12`），只用于角色与手作道具动作，相机运动保持原始连续 `t` 顺滑推进。',
      '- `createClayMaterial(THREE, { color, roughness: 0.88, bumpScale, seed })` + `applyOrganicWobble(geo, { amplitude, seed })`：高粗糙度程序化指纹凹凸粘土材质与低频有机捏塑顶点微扰。',
      '- `createClayCharacter(THREE, spec)` + `poseClayCharacter(char, action, t, { fps: 12 })`：圆润手作小人（`idle/walk/talk/bounce/wave/surprise/nod`），自动叠加轻微挤压拉伸（squash & stretch）。',
      '- `buildClayMiniatureStage(THREE, scene, { seed })`：一键生成暖色台灯三点布光、捏塑圆盘绿丘、鹅卵石小径、微缩圆顶小屋与蓬松粘土树。',
    ];
  }
  if (entry.mode === 'noir-2d') {
    return [
      '- `layoutPanels(w, h, preset, { bottomSafe: 0.14 })` + `withComicPanel(ctx, panel, t, drawFn)`：支持 `three-strip`、`splash-inset`、`noir-grid`、`diagonal-breakout`、`dialogue-duel` 五种多格漫画与破格特写布局，自动避让底部字幕安全区。',
      '- `drawHalftoneRegion(ctx, opts)` + `drawVenetianBlinds(ctx, opts)`：程序化 30° 半调网点阴影与百叶窗斜光条纹。',
      '- `drawNoirRain(ctx, opts)` + `drawFilmGrain(ctx, w, h, t)`：闭式确定性雨丝与 24fps 胶片噪点/细划痕。',
      '- `drawComicBubble(ctx, opts)` + `drawComicSfx(ctx, opts)`：硬边案件旁白/对白框与单一主题强调色（`NOIR_ACCENTS.crimson / amber`）拟声字冲击爆发。',
      '- `bindNoirStage(canvas, drawFrame)`：自动绑定 `window.__hf.buildReady` 与 `hf-seek`，纯 2D 零 Three.js 开销。',
    ];
  }
  return [
    '- `createPaperPattern(ctx, { seed })` + `drawPaperOverlay(ctx, w, h, paper.pattern)`：程序化冷压水彩纸纤维纹正片叠底与暖褐绘本暗角收口。',
    '- `drawWatercolorBlob(ctx, opts)` + `drawWatercolorSky` + `drawWatercolorHill` + `drawWatercolorTree`：参考 `mattatz/THREE.Watercolor` 湿画法边缘颜料积聚（`edgePooling`）的多层半透明水彩晕染与细笔墨线。',
    '- `evaluateParallaxCamera(t, duration)`：按深度系数（远景 0.15 / 远山 0.32 / 中景 0.62 / 前景 1.08）输出确定性 2.5D 视差平移与缓推缩放。',
    '- `drawFireflies(ctx, { width, height, count, t })` + `bindWatercolorStage(canvas, drawFrame)`：闭式漂浮萤火虫光斑与 HyperFrames `hf-seek` 接入，纯 2D 零 Three.js 开销。',
  ];
}

/** 渲染 SKILL.md（离线路径接线、核心 API 速查与叙事镜头准则）。 */
export function renderSkillMD(entry: StoryTheaterStyleEntry): string {
  const is3d = is3DMode(entry.mode);
  const files = runtimeFilesFor(entry);
  const rows = [
    '| `STYLE.md` | 视觉法则、色板、构图、叙事配方与禁忌 |',
    ...files.map((rel) =>
      rel.endsWith('.html')
        ? `| \`${rel}\` | 可直接参考的离线起步模板（替换 \`__W__\` / \`__H__\` / \`__DUR__\`） |`
        : `| \`${rel}\` | 本风格内置离线确定性运行库 |`,
    ),
    ...(is3d
      ? [
          '| `vendor/three/three.module.js` | 公共池自动软链挂载的唯一离线 `three@0.187.0` 单文件 ESM |',
          '| `vendor/onset-fx/{materials,post,vfx,stage-host}.js` | 公共离线舞台宿主、电影后处理与确定性 VFX |',
          '| `vendor/klipp/cutscene-director.js` | 公共离线 `CutsceneDirector` / `ClearShot` 多机位导演 |',
        ]
      : []),
    '| `THIRD_PARTY_NOTICES.md` | MIT 开源算法参考声明（100% 程序化离线生成，零版权外部素材） |',
  ];

  const importMapBlock = is3d
    ? [
        '1. **离线相对路径 `importmap`（强制，严禁用 `/` 根路径或 CDN）**：',
        '```html',
        '<script type="importmap">',
        '{',
        '  "imports": {',
        '    "three": "./vendor/three/three.module.js",',
        '    "three/addons/": "./vendor/three/addons/",',
        '    "onset-fx/": "./vendor/onset-fx/",',
        '    "klipp/": "./vendor/klipp/"',
        '  }',
        '}',
        '</script>',
        '```',
      ]
    : ['1. **纯离线 Canvas2D 入口**：直接通过相对路径 ESM 导入 `./story-theater/` 运行库，零 Three.js 与零外网依赖。'];

  return [
    `# ${entry.cn}（${entry.en}）— HyperFrames 实现指南`,
    '',
    `本风格来自内置「${SourceName}」（\`${SourceID}/${entry.slug}\`，${LicenseName} 许可），专为讲故事与连载剧场设计，全部贴图与介质 100% 程序化离线生成。`,
    '',
    '| 文件 | 用途 |',
    '|---|---|',
    ...rows,
    '',
    '## 规则（渲染镜头时）',
    ...importMapBlock,
    `2. **从模板起步并按剧本重构**：参考 \`story-theater/${entry.template}\` 写出本镜头 \`index.html\`，替换 \`__W__\`、\`__H__\`、\`__DUR__\`，并完全按本镜头剧本与角色设定重新搭建舞台、表演与镜头调度。`,
    '3. **严格确定性与去 PPT 化电影构图**：所有动作、粒子、光影与镜头变化必须由时间参数 `t` 闭式求值，严禁 `Math.random()`、`Date.now()`、`performance.now()`、`requestAnimationFrame`；画面不堆砌大字 PPT 卡片，底字幕稳放安全区。',
    '4. **时间轴与静音**：纯 Canvas 渲染时在 `#root` 保留 `data-no-timeline`；若叠加 `SceneKit.captions` 或 GSAP 时间轴则去掉它并注册 `window.__timelines`。严禁在镜头内输出音轨。',
    '',
    '## 核心运行库 API 速查',
    ...skillApiGuide(entry),
    '',
  ].join('\n');
}

/** 渲染 style.json（含 engine_contract 与按 2D/3D 按需声明的 shared_runtimes）。 */
export function renderStyleJSON(entry: StoryTheaterStyleEntry): string {
  const shared = sharedRuntimesFor(entry.mode);
  return (
    marshalIndent({
      source: SourceID,
      slug: entry.slug,
      order: entry.order,
      mode: entry.mode,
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
      ...(shared ? { three_version: ThreeVersion, shared_runtimes: shared } : {}),
      palette: entry.palette,
    }) + '\n'
  );
}

/** 渲染 ATTRIBUTION.md。 */
export function renderAttributionMD(entry: StoryTheaterStyleEntry): string {
  const is3d = is3DMode(entry.mode);
  return [
    '# Attribution & License',
    '',
    `- Style: ${entry.cn} / ${entry.en} (\`${SourceID}/${entry.slug}\`)`,
    `- Version: \`${PinnedVersion}\``,
    `- License: ${LicenseName} License (see \`LICENSE\` and \`THIRD_PARTY_NOTICES.md\`)`,
    '- Procedural Assets: 100% offline deterministic procedural generation (no copyrighted Mojang / Minecraft or third-party game textures, fonts, or audio).',
    ...(is3d
      ? [
          `- Shared Offline 3D Runtimes: \`three@${ThreeVersion}\`, \`onset-fx\`, and \`@pmndrs/klipp\` (all MIT License) mounted from OnSet's single shared runtime pool.`,
        ]
      : [
          '- Offline 2D Runtime: Zero-dependency deterministic Canvas2D runtime (`story-theater/`), zero Three.js overhead.',
        ]),
    '',
  ].join('\n');
}
