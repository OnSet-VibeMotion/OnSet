## {{STAGE:launch-plan}}：五幕快切分镜与可选短口播

依据已确认的 `production/launch/launch-brief.json` 与 `production/treatment.md`，设计 15–30 秒的 **Product Hypercut 五幕快切分镜**，单镜时长紧扣 **1.5–3.5 秒** 的高能切换节奏。

### 1. 五幕产品发布叙事弧线（按简报目标时长 15–30 秒等比缩放）

以下时间点为 **30 秒片长示例**；实际制作须严格按 `launch-brief.json` 的目标 `duration_seconds`（15–30 秒）按比例缩放各幕时长，确保五幕完整落入目标片长内且片尾留足 CTA 定格：

1. **`hook`（约 10%–12%，30s 示例 0–3s，开场钩子）**：1 个高张力动态大字或强反差视觉奇观，第 0 帧即成片级构图，绝不慢热、绝不铺垫废话。
2. **`contrast`（约 13%–15%，30s 示例 3–7s，痛点与反差）**：用直观的视觉压缩、混乱窗口/阻塞链路或耗时对比呈现旧方式痛点，严禁写成文字条列。
3. **`reveal`（约 40%–45%，30s 示例 7–19s，真实产品 UI 揭示与实时交互演示）**：全片核心段落，分 3–5 个紧凑镜头展示真实产品界面、核心操作路径、命令面板/输入响应、实时状态切换与输出结果，全部基于 `launch-brief.json` 核实的真实截图与功能。
4. **`proof`（约 18%–20%，30s 示例 19–25s，证据与速度蒙太奇）**：1.5–2.5 秒/镜的快切能力巡礼或真实数据/场景验证，每一项主张均严格对应 `launch-brief.json` 的 `value_props`，严禁新增未经核实的数字。
5. **`cta`（约 13%–17%，30s 示例 25–30s，品牌定版与行动号召）**：呈现官方真实 Logo 锁版（Brand Lockup）、精炼标语与清晰网址/行动指引，在目标片长终点前留足 0.8–1.2 秒可读定格。

### 2. 声音形态分支（二选一，按 `launch-brief.json` 的 `audio_mode`）

- **纯音乐 + 节奏音效无旁白模式（`music_sfx`，默认推荐）**：
  - 全片无需口播稿、无需 TTS、无需强制对齐；信息全部由动态大字（Kinetic Typography）、真实 UI 交互画面与节奏音乐/精准拟音传达。
  - 每个镜头在 `storyboard.json` 中写明精炼 `headline`（1–6 词或 ≤ 16 字，绝不强迫写长段口播）与精确的 `sfx_cues`（`at_seconds` + `kind`：`whoosh` / `click` / `impact` / `riser` / `chime` / `type`）。
- **精炼短口播模式（`voiceover`，可选）**：
  - 仅在用户明确需要配音旁白时启用。先写极精炼的 15–30 秒短口播稿到 `production/script-final.md`（中文约 45–90 字，英文约 35–70 词；节奏留出呼吸与转场空档，四位数年份与专有名词按读法标注 `<显示|朗读>` 与受保护短语 `@{id}...@{/id}`）。
  - 经 `voice_synthesize()` 配音，经 `align_text()` + `align_run({"publish": true})` 输出 `production/audio/voice.srt`；随后由 `production/audio/voice.srt` 生成根目录定稿字幕 `transcription-production.srt`（经 `align_build()` 写入 `transcription-production.srt` 与 `production/phrase-timeline.json` 并完成核对），再运行 `timing_report()` 核对总帧数，并将各镜对应的 `voiceover` 写入分镜表；同时写出 `production/scene-plan.json` 供 `scene_cues()` 推出精确帧区间。

### 3. 镜头动效选型

需要特定动态图形、运镜或画内转场手法时，在分镜镜头中填写 `motion_effects`（单镜最多 3 条，守住「一拍一个焦点」，避免视觉过载）。高频精选速查：

{{MOTION_MENU}}

### 4. 保存并校验分镜 / 一镜到底节拍表

- **五幕快切模式（`hypercut`，默认）**：调用 `launch_storyboard_set({"storyboard_json": "<JSON>"})` 原子落盘 `production/launch/storyboard.json` 并自动生成可读的 `production/launch/storyboard.md`。校验会核对：
  - 总时长落在 15–30 秒且与各镜之和一致；
  - 镜头 `id` 唯一安全、五幕结构完整、单镜节奏尽量落在 1.5–3.5 秒；
  - `asset_ids` 全部引用 `launch-brief.json` 中已核实的素材 ID；
  - `sfx_cues` 落点均在对应镜头时长范围内；
  - 无 PPT 列表化长文案。
- **一镜到底单舞台模式（`one_take`，可选）**：当 `launch.yaml` 设为 `production_mode: one_take` 时，先构思 3 条互异的单句视觉概念并拍板 1 条（`selected_concept_id`），再调用 `launch_onetake_set({"beats_json": "<JSON>", "sync_storyboard": true})` 原子写入 `production/launch/onetake-beats.json` 并同步单舞台 `storyboard.json`。校验强制门禁：
  - 恰好 3 条互异单句视觉概念且已选定 1 条；
  - 节拍时长变异系数 `CV >= 0.25`（禁止等长幻灯片式节拍）；
  - 每个相邻节拍边界均显式声明 `carry_anchor`（延续变形元素）与各拍 `hold_ms`（含至少 2 处有意静止停顿拍）；
  - 完整单舞台运镜与高清 HTML UI 复刻规范见 `assets/plugins/launch/SKILL.md`。
