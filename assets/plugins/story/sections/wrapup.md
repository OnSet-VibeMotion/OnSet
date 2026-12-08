### 连载剧情账本归档（连载模式必做）

如果本片属于连载故事（`story.yaml` 为 `mode: series` 或已绑定专栏），在用户确认最终成片后，务必调用 `story_episode_record_recap()` 将本集的剧情记忆写入连载账本（`story-ledger.json`）：

- 记录本集集数（`episode`）、标题（`title`）与精炼剧情摘要（`recap`）。
- 记录本集结束时主要角色的状态变化（`character_states`：所在场景 `location_id`、伤势/心理/身份变化 `status`、关系变化 `relationships`、当前持有道具 `props_held`）。
- 登记本集新埋下的伏笔（`foreshadowing_planted`）与本集已回收的前集伏笔（`foreshadowing_resolved`）。
- 记下本集片尾留给下一集的悬念钩子（`cliffhanger`）。

这样开拍下一集时，系统会自动把前情提要、最新角色状态、未回收伏笔和片尾悬念注入创作上下文，保证整部连载跨集不吃书。

