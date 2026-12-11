## {{STAGE:mix}}：配音优先的声音混合

用 `audio_mix()` 读取定稿配音、静音母版、时长报告和已确认的 cue sheet。片场自动生成 48kHz 双声道音乐、音效和混音 WAV，按人声闪避音乐（`amix` 的 `normalize=0`）、做单轨真峰值夹取、两遍响度规范化与末端 `alimiter` 砖墙限幅，再用 384k AAC 合成候选。它会校验编码后的真峰、解码采样数和总帧数，摘要写到 `production/audio/machine-qc.json`。

输出为 `production/audio/music.wav`、`sfx.wav`、`premaster.wav` 和 `candidate.mp4`。输入相同会复用通过校验的候选；修改素材或音量后用 `audio_mix({"replace":true})` 保留上一版并生成新候选。填写 `production/audio/sound-checklist.json`，记录听感、关键词是否被遮蔽和需要返修的 cue。

### 程序化离线拟音音床（`sfx-events.json`）

- **离线优先原则**：默认使用片场内置的零网络程序化拟音完成全片基础音效与氛围音床；无外网或无需实录质感时不要发起网络检索。
- 若分镜产出 `scenes/<id>/sfx-events.json`（含纸艺 `paper-*`、通用 MG/UI 或 `zzfx` 事件），或需要全片离线氛围音床（如 `paper-breeze` / `room-tone-warm`），混音前先经 `tool_search` 找到并调用 `sfx_render_events()`。
- `sfx_render_events()` 会按各镜 `scene.timing.start_frame` 离线预混为单条 48kHz 立体声 `production/audio/foley-bed.wav`（真峰值 ≤ -1.5 dBTP），并默认以 `bed: true`、`start_frame: 0` 写入 `production/audio/cue-sheet.json`。
- 单镜 MP4 保持绝对静音（`AudioAbsent`），绝不在镜头渲染时混入音轨；拟音只经 `foley-bed.wav` 随 `audio_mix()` 汇入成片。

### 可选 CC0 实录音效检索与规范化缓存

- 仅当联网可用且画面需要更丰富的真实有机质感（如纸张滑擦、人群/雨声环境、玻璃/金属碰撞、层次感呼啸转场）时，可经 `tool_search` 找到并依次调用 `sfx_search({"query": "<中英文动效词>", "license": "cc0"})` 与 `sfx_get({"ids": ["fs:<ID>"], "out": "assets/sfx", "normalize": true})`（必要时加 `"trim_silence": true` 或先用 `sfx_inspect()` 检查静音与尾音衰减）。
- 默认严格限定 `cc0` 公有领域许可（如需 `by` 署名素材必须显式传 `"license": "by"`，系统自动把归属写入 `sfx-credits.json`）；拉取并规范化后的 48kHz 立体声 WAV 可直接登记进 `production/audio/cue-sheet.json`，沿用 `-14 LUFS` 人声闪避与真峰值防削波混音规范。
