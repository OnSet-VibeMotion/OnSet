## {{STAGE:render}}：建立镜头目录、并发调度渲染工具

把全部镜头的精炼文案与任务书写进 `production/scene-briefs.json`，格式为 `{"scenes":[{"id":"scene-001","text":"本镜头动态标题或核心短句","prompt":"创意构图、真实 UI 交互、品牌色板、交接状态和验收要求"}]}`，`id` 与 `production/launch/storyboard.json` 一一对应。

- **纯音乐 + 音效无旁白模式（`music_sfx`）**：
  - `scene.json` 的 `text` 仅填本镜精炼动态标题或画面核心短句（例如 `"Zero config. Instant deploy."` 或 `"一秒唤醒命令面板"`），**不要强行编造长段口播稿**。
  - 若项目尚无 `transcription.srt`，先在项目根写一份空 `transcription.srt`，调用 `scene_prepare({"srt": "transcription.srt"})` 一次创建全部镜头目录、`scene.json`、`prompt.md` 与渲染规则；随后调用 `launch_cues({"scenes": "scenes/"})` 按 `storyboard.json` 写入帧精确 `duration_seconds` 并生成 `production/launch/cues.json`（同时确保纯视觉镜头带合法空字幕文件，零摩擦通过校验）。
- **精炼短口播模式（`voiceover`）**：
  - 调用 `scene_prepare()`（默认使用 `transcription-production.srt`），随后调用 `scene_cues({"scenes": "scenes/", "plan": "production/scene-plan.json", "srt": "transcription-production.srt", "phrases": "production/phrase-timeline.json", "total_frames": <总帧数>})` 写入帧精确时长与 `timing` 块。

通用镜头制备规范：

- 渲染工具使用项目内技能，HyperFrames 版本固定为 `{{HYPERFRAMES_VERSION}}`，缺失时引导用户在客户端工具准备页补齐。检查用 `hyperframes({"subcommand": "<子命令>"})`，镜头执行由片场调度。
- `frame.md` 仅提供画布、帧率与安全区技术契约；配色与字体严格遵循 `launch-brief.json` 的核实 `#RRGGBB` 色板与离线字体层级，不在单镜私自改色。
- 把本镜引用的核实官方 Logo 与真实产品截图复制到对应镜头目录，以目录内相对路径引用；共用离线字体放到项目 `assets/fonts/`，固定版本的本地 JS/CSS 库放到 `assets/vendor/`，严禁远程字体、CDN 或 `Math.random()`。
- 在 `prompt.md` 中写清本镜的动态标题、真实 UI 交互编舞（光标、命令面板、状态切换、设备画框）、精确音效落点对应动作、入场与出场交接状态；需要特定动效配方时，先用 `motion_effect_list({"query": "<关键词>"})` 与 `motion_effect_show({"ref": "<标识>"})` 查询后写入 `motion_effects` 与 `prompt.md`。
- 要求输出 {{CANVAS}}、帧率遵循 `frame.md` 的 `canvas.fps`、静音、无音轨的 MP4。
- 画面内排版安全区（与短口播字幕烧录，如有）统一使用项目下发的 `scene-kit` 技能（`SceneKit.safeRect`、`SceneKit.captions`）与 `motion-kit`。
- 派发前在任务书中写明 `visible-events.json` 交付要求（`{"schema": 1, "fps": <同 frame.md 的 canvas.fps>, "events": [...]}`，装饰元素标 `decorative`），便于视觉验收与拟音/音效帧级对齐。
