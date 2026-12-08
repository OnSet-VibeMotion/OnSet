### 剧场分层音轨编排规范

讲故事成片的听觉沉浸感来自清晰分层的五轨声场，混音前按以下层次设计并写入 `production/audio/cue-sheet.json` 与各镜 `sfx-events.json`：

1. **叙事人声层（旁白 + 多角色分轨）**：以 `voice.wav`（单人旁白或经 `dialogue_assemble()` 合成的多角色分轨主音轨）为核心前景，所有其他音轨在人声开口时主动闪避让位。
2. **场景环境底噪层（Ambience）**：严格对照 `story-bible.json` 中每个 `locations[].ambience`（雨声、篝火、深夜街市、海风、室内空调底噪等），按场次时间段铺设低响度、连贯不突兀的环境音床；场景切换时做 0.3–0.8 秒平滑交叉淡变，避免硬切感。
3. **剧情拟音层（Foley / SFX）**：只响应真实的画面动作与叙事节点（推门、脚步、放下茶杯、翻书、雷声、金属碰撞、心跳停顿）；采样音效在 `production/audio/cue-sheet.json` 中绑定明确的 `event_id` 或 `phrase_id`（通过 `sfx_search()` / `sfx_download()` 采集），程序化拟音则在各镜 `sfx-events.json` 中使用镜头内 `frame` 或 `time_s` 定位，由 `sfx_render_events()` 离线渲染为 `foley-bed.wav` 并生成 `bed: true` 的音床 cue。
4. **情绪分段配乐层（Emotional BGM）**：按大纲的情绪曲线分段选曲与进出——铺垫克制、冲突推进、高潮托举、余韵收束；**在核心反转或关键台词前刻意抽离配乐制造 1–2 秒安静张力**，不要一整首平铺直叙从头放到尾。
5. **EBU R128 统一响度交付**：最终统一交给 `audio_mix()` 完成人声闪避（`amix` 的 `normalize=0`）、单轨真峰值夹取、两遍 EBU R128 响度规范化与末端 `alimiter` 砖墙限幅，确保人声清晰、底噪自然、高潮不削波。

