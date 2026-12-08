## {{STAGE:story-bible}}：建立故事设定集与剧情大纲

在正式写台词稿和配音之前，先用结构化数据定好故事的世界观、角色、常驻场景、关键道具与本集戏剧节拍表，避免后续镜头画风、人设、道具和跨集剧情发生漂移。

### 1. 确认创作形态与输入方式

- 通过 `story_status()` 查看当前项目的 `story.yaml` 配置、专栏绑定状态与已有故事资产（扩展工具经 `tool_search({"category": "story"})` 检索、经 `tool_call()` 调用）：
  - **单集形态（`single`）**：
    - `source`（现成故事/小说/真实经历正文）：忠实提炼原故事的人物、关键场景、核心道具与起承转合，不擅自魔改核心结局。
    - `idea`（一句创意灵感）：先扩写出完整的故事前提、人物弧光与戏剧节拍表，再进入剧本写作。
  - **连载形态（`series`）**：
    - 与专栏原生联动：开拍第 N 集前，先用 `story_bible_show()` 核对本专栏共享的 `story-bible.json`，并用 `story_episode_list()` 检查前集剧情摘要、角色当前状态、尚未回收的伏笔与上集片尾悬念。
    - 若项目开启了 `recap_opening`，在开场预留 8–15 秒紧凑的「上集回顾」节拍；若开启了 `cliffhanger_ending`，在片尾设计明确指向下一集的悬念钩子。
    - 若需要调整模式或绑定连载专栏，调用 `story_init()` 更新 `story.yaml`。

### 2. 建立并校验故事设定集（Story Bible）

调用 `story_bible_set({"bible_json": "<JSON>"})` 落盘 `production/story/story-bible.json`（连载模式下默认同步写入专栏共享 `story-bible.json` 与本项目副本），随后调用 `story_bible_validate()` 校验通过。设定集必须明确四块内容：

1. **世界观与基调（`world`）**：时代/背景（`era`）、类型（`genre`）、基调（`tone`）、视觉风格偏好（`visual_style`，可填任意已注册整片风格标识或留空自由发挥）、默认画幅（`default_canvas`）、色彩光影氛围（`color_mood`：主色板 `#RRGGBB`、光照方向与空气氛围）及世界观硬规则（`rules`）。
2. **角色表（`characters`）**：每名角色写清唯一 slug `id`、`name`、`role`（`protagonist` / `supporting` / `antagonist` / `narrator` / `cameo`）、外观（`appearance`）、服装或皮肤描述（`costume`）、特征色（`signature_colors`）、表情清单（`expressions`）、可选体素/块面皮肤提示（`voxel_skin`，供任意 2D/3D/体素风格按需参考），以及绑定的音色（`voice`）与多角色包 ID（`cast_id`）。
3. **常驻场景表（`locations`）**：每个常驻地点写清 `id`、`name`、`description`、默认时段（`time_of_day`）、天气（`weather`）、光影色温（`lighting_temp`）、环境底噪（`ambience`，如雨声、篝火、深夜街市、山谷风声）及可选共享舞台 ID（`stage_id`）。
4. **关键道具表（`props`）**：每个跨镜或跨集复现的重要道具写清 `id`、`name`、视觉特征（`visual_traits`：形状、材质、颜色、尺寸）、剧情作用（`story_role`）及持有者（`owner_character_id`）。

### 3. 编写戏剧结构大纲与节拍表

调用 `story_outline_set({"outline_json": "<JSON>"})` 落盘 `production/story/outline.json` 并自动生成可读的 `production/story/outline.md`：

- 节拍按戏剧弧线组织（`act` 取 `hook` / `setup` / `conflict` / `turn` / `climax` / `aftermath` / `cliffhanger`）：钩子抓人 → 铺垫人物与处境 → 冲突升级 → 反转/高潮 → 余韵落点（连载附下集悬念）。
- 每个节拍写清：情绪标签（`emotion`）、1–10 情绪强度曲线值（`intensity`）、涉及的 `location_id` / `character_ids` / `prop_ids`、是否设置无声留白呼吸拍（`silence_beat: true`，用画面停顿与环境音制造张力）、镜头语言设想（`camera_plan`）与声音编排提示（`audio_notes`）。

### 设定集审核关卡

在进入{{STAGE:story-script}}正式剧本与配音前，向用户简明汇报：

- 故事形态（单集 / 连载第几集）、一句话梗概与整片视觉风格方向。
- Story Bible 摘要：世界观基调、主要角色（含外观特征与音色规划）、常驻场景（含光影与环境底噪）及关键道具。
- 戏剧节拍与情绪曲线概览（连载模式另汇报本集承接的前情与伏笔计划）。

需要用户拍板视觉风格、角色音色或剧情走向分支时，用 `studio_ask()` 分题列出清晰选项与推荐项。设定集与大纲未经用户确认前（`studio_confirm({"gate": "gate-bible", "said": "<用户原话>"})`），不进入正式配音。

