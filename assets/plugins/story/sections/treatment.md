### 整片处理方案

剧本确认后、分镜之前，结合 `production/story/story-bible.json` 与 `production/story/outline.json` 编写 `production/treatment.md`，把整集当作一部连贯的短片电影来统筹：

- 主旨与情绪弧线：一句话说清观众看完后留下的情绪余韵，以及全片「钩子—铺垫—冲突—反转—余韵」的张力起伏曲线。
- 持续视觉锚点与道具追踪：对照 Story Bible 列出本集出场角色（服装、特征色、表情变化）、常驻场景（时段、天气、光影色温）与关键道具（首次出现镜头、状态变化、退场或移交镜头）。
- 共享舞台规划：哪些常驻场景将在多镜头中复用，是否建立 `production/stage-plan.json`（主舞台镜头与下游机位列表），确保空间连戏。
- 视觉角色分配原则：本片以叙事表演与氛围镜头为主（语境/氛围建立、角色表演/正反打、道具特写/反转揭示、节奏/无声留白），严格杜绝 PPT 卡片式画面。
- 全片配色：从 Story Bible 的 `world.color_mood` 落实一套全片统一配色（`background`、`ink`、`accent`，可选 `surface` 与 `accent_2`，一律写成 `#RRGGBB`），回忆/倒叙段落可通过明确色温或遮幅变化区分。
- 幕与场次划分：全片分成几场、每场所在 `location_id`、从哪条字幕开始。
- 场次交接：每个场次交界选一种交接手法（见{{STAGE:plan}}「镜头交接」），或对大时空跨越使用简洁黑屏切场字幕卡；相邻场次交界不要机械重复同一种手法。
- 段落风格（有段落换风格时，如回忆/梦境/书中世界）：说明哪些段落切换风格、原因及 `style_shift` 手法（见{{STAGE:plan}}「风格交界」），全片配色骨架仍保持一致。

字体与字幕版式遵循简洁电影底字幕原则；微动效参数由各镜自主调优，核心叙事运镜或转场手法在分镜阶段通过 `motion_effects` 显式选型。{{STAGE:plan}}的分镜和每个镜头的 `prompt.md` 都从 `treatment.md` 与 `story-bible.json` 推出；发生冲突时先改 `treatment.md` 或 `story-bible.json` 再改镜头。

