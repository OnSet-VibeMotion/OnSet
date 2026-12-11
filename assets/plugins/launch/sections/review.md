## {{STAGE:review}}：最终验收、试听与交付

必须先做完当前成片候选的内部验收，再请用户观看、试听或确认该候选；严禁候选已交给用户后才发现漏检的问题再私自补查。

### 1. 机器复查与品牌事实终审

1. 运行 `review({"video": "production/audio/candidate.mp4", "scenes": "scenes/", "out": "production/review", "expect_frames": <总帧数>, "validate_report": "production/final-check.json"})`（总帧数在 `music_sfx` 模式取 `production/launch/cues.json` 的 `total_frames`，在 `voiceover` 模式取 `production/timing-report.json` 的 `total_frames`），并辅以 `validate_video({"video": "production/audio/candidate.mp4", "audio": true, "expect_frames": <总帧数>, "check_frame_zero": true})` 核对画幅、30fps 帧率、逐帧解码总帧数、音频采样数与 EBU R128 响度达标，并检查 `production/review/seam-*.png` 镜头交界联系表无跳变、无空白帧。
2. 对照 `production/launch/launch-brief.json` 完成**品牌与产品事实终审**（同时更新 `production/visual-qc/onscreen-facts.json`）：
   - 官方 Logo 清晰无变形、无裁切，未出现任何占位图或错误品牌名；
   - 全片配色与核实 `#RRGGBB` 色板一致，字体无回退、无错别字或乱码；
   - 所有画面中的功能描述、数据指标与标语均可在 `launch-brief.json` 的 `value_props` 中追溯来源，零杜撰数字；
   - 片尾 CTA 标题、网址与行动指引拼写完全准确且停留时间足够阅读；
   - 15–30 秒五幕快切节奏利落紧凑，无拖沓空镜、无 PPT 列表页。
3. 不得把还没查完的候选交给用户批准；若发现任何视觉、事实、节奏或声音问题，只返修受影响镜头或混音（更新 `prompt.md` 后 `scene_run` / `scene_run_all` 仅重渲染问题镜，再重新拼接与混音），不得沿用上一版的 `onscreen-facts.json`。

### 2. 用户试看审批与最终交付

- 内部验收全部通过后，调用 `studio_show({"page": "final", "note": "产品发布片候选已通过全部内部质检与品牌事实核查，请试看试听确认"})` 停下来等待用户批准。
- 用户批准后只做交付：写入 `production/approval.json`（含 `candidate` 与 `expected_delivery` 的 SHA-256），将通过验收的候选原子交付为 `final.mp4`；交付后同时执行 `validate_video({"video": "final.mp4", "audio": true, "expect_frames": <总帧数>, "check_frame_zero": true})` 检查媒体规格，并**单独计算 `final.mp4` 的 SHA-256 与 `production/approval.json` 的 `expected_delivery.sha256` 逐字节比对一致**（`validate_video` 不比对审批哈希）。
- 若批准后发现交付异常，立即停下，不要自行修复，如实向用户汇报（此时之前的批准作废，需修复并重新提交候选审批）。
- 用户明确确认这一版成片可用之后，再调用 `memory_consolidate()` 整理本次制作经验（不要在用户确认之前整理）。
