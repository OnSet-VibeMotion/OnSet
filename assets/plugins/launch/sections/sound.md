## {{STAGE:launch-sound}}：配乐、拟音与声音混合

产品发布片的冲击力一半来自声音节奏：紧凑现代的节拍配乐 + 精准落在 UI 交互与幕次切换瞬间的利落音效（`whoosh`、`click`、`impact`、`riser`、`chime`、`type`），避免杂乱堆叠或高频刺耳。

### 1. 素材与拟音准备

- **配乐（Music）**：选用授权明确、律动利落、能量曲线匹配 15–30 秒五幕推进的配乐；所有外部音乐与音效在 `production/audio/asset-ledger.json` 中记录本地文件名、来源 URL、作者、素材 ID、授权类型、下载时间、SHA-256 与署名信息。
- **利落 UI 与转场音效（SFX）**：
  - 基础转场与质感音效可用 `assets_generate_base()` 一键生成零版权素材，或用 `sfx_search({"query": "<关键词>"})` / `sfx_download({"sound_id": <ID>})` 检索下载，参考 `safe_gain_db` 防削波。
  - 若分镜产出 `scenes/<id>/sfx-events.json`（UI 点击、按键、转场扫风、低频重击或氛围底噪），混音前经 `tool_search` 找到并调用 `sfx_render_events()` 离线预混为 48kHz 立体声 `production/audio/foley-bed.wav`（真峰值 ≤ -1.5 dBTP），并以 `bed: true`、`start_frame: 0` 写入 `production/audio/cue-sheet.json`（纯音乐模式下会自动读取 `production/launch/cues.json` 中的各镜帧区间与总帧数，短口播模式读取 `scene.json` 的 `timing` 块）。
- **精确帧绑定**：编写 `production/audio/cue-sheet.json`（`{"schema": 1, "cues": [...]}`），每条 SFX 绑定 `production/launch/cues.json` 中的全局帧、或 `visible-event-inventory.json` 的 `event_id`、或 `phrase-timeline.json` 的 `phrase_id`，不允许 cue 越过成片终点。

### 2. 执行混音并输出候选成片

- **纯音乐 + 音效无旁白模式（`music_sfx`）**：
  - 使用 `audio_mix({"primary_music": "<已授权配乐路径>", "expect_frames": <cues.json 的 total_frames>})`（修改素材或音量后加 `"replace": true`），以主音乐为底、精确叠加 `cue-sheet.json` 的 UI 与转场音效（`amix` 的 `normalize=0`），自动完成真峰值防削波、EBU R128 两遍响度规范化与末端 `alimiter` 砖墙限幅，输出 `production/audio/music.wav`、`sfx.wav`、`premaster.wav`、`machine-qc.json` 与 `production/audio/candidate.mp4`。
- **精炼短口播模式（`voiceover`）**：
  - 使用 `audio_mix()`（修改素材或音量后加 `"replace": true`），按人声优先自动闪避音乐（`amix` 的 `normalize=0`），同样输出 `candidate.mp4` 与 `machine-qc.json`。

单镜 MP4 保持绝对静音，绝不在镜头渲染时混入音轨。混音完成后填写 `production/audio/sound-checklist.json`，核对音乐律动、UI 点击/转场音效对齐度、响度与（若有口播时）关键词清晰度。
