阶段性汇报和日志规则必须保留：

- 只向外放行以 `[[USER_MESSAGE]]` 开头的消息。
- 保留 `render-<scene>.stream.jsonl`、`render-<scene>.stderr.log` 与 `render-<scene>.user.log`。
- 阶段消息至少覆盖需求与素材检查、代码完成开始渲染、MP4 渲染完成。

**分镜审核确认是渲染的硬前置**：在客户端会话里，分镜关卡（`gate-launch-storyboard`）未经用户确认时 `scene_run` 与 `scene_run_all` 会被直接拒绝（试渲染也不例外），务必先过「分镜审核关卡」。

**可选单镜真视频打样闸门（`gate-pilot`）**：若项目开启了 `pilot_gate: true`，分镜确认后先仅用 `scene_run({"scene": "scenes/<代表镜>"})` 渲染代表镜真视频，调用 `studio_show({"page": "scene", "note": "打样镜头已出片，请确认视觉质感与快切节奏"})` 等用户确认并经 `studio_confirm({"gate": "gate-pilot", "said": "<用户原话>"})` 记下后，再全量调度其余镜头。

批量并发渲染与返修：

- **纯音乐 + 音效无旁白模式（`music_sfx`）**：先运行 `launch_cues({"scenes": "scenes/", "check": true})` 核对全部镜头帧数无漂移，再调用一次 `scene_run_all({"scenes": "scenes/", "report_json": "production/run-report.json"})` 统一并发调度。
- **精炼短口播模式（`voiceover`）**：调用一次 `scene_run_all({"scenes": "scenes/", "srt": "transcription-production.srt", "strict_coverage": true, "report_json": "production/run-report.json"})` 统一并发调度。
- 多个镜头渲染或返修 2 个及以上镜头时，一律使用单次 `scene_run_all`（返修指定镜头传 `only_scenes` 与 `force: true`），禁止拆成多次 `scene_run()` 逐个派发；调用 `job_wait` 等待时省略 `wait_seconds`。
- 产物校验会自动执行画幅/帧率/总帧数/无音轨检查与静态确定性扫描：禁止 `Math.random()`、读时钟、`requestAnimationFrame`、`setInterval`、远程字体与在线 CDN、`@font-face` 缺失或 `font-display: swap`。若命中失败，先用 `scene_lint({"scene": "<镜头目录>"})` 定位问题，写入 `prompt.md` 后派发渲染器修复。
- 以 `report_json` 落盘报告判断每镜状态（`succeeded` / `skipped` / `stale` / `failed`），不依赖终端文字汇总。
