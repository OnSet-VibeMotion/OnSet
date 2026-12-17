## {{STAGE:review}}：最终验收、试听与交付

候选成片必须通过以下检查：

用 `review({"video":"production/audio/candidate.mp4","scenes":"scenes/","out":"production/review","expect_frames":<冻结总帧数>,"validate_report":"production/final-check.json"})` 一次核对规格、完整解码、第 0 帧、音画时长、响度和镜头交界。查看两个报告里的 `problems` 和 `hints`。

成片可另跑 `media_frame_qc({"video":"production/audio/candidate.mp4","scenes":"scenes/","out":"production/review/frame-qc.json"})` 执行 FFmpeg 全流帧检（黑场、闪烁、贴边与长静止），用 `review_seams({"video":"production/audio/candidate.mp4","out":"production/review/seam-sheet.png"})` 生成切点三联幽灵叠影表（`k-1 出镜尾帧 | 50% 幽灵叠影 | k 入镜首帧`）逐一核验对位硬切、动量续切与遮挡划切是否严丝合缝（需要全局节奏鸟瞰时另可带 `"board": true` 生成时间轴总览表），并跑 `beat_av_backtest({"video":"production/audio/candidate.mp4","out":"production/review/av-backtest.json"})` 核验音画帧误差与输出偏移校准。

机器检查通过后先看 `production/review/sheet-NN.png`，核对交接、可读性、画面密度和结尾。遇到重要转场或报告提示异常的交界，再打开 `seam-NN.png`，对照两侧镜头 `prompt.md` 声明的出场状态与入场状态，检查闪烁、跳变或物件是否接上。返修后重点看有变化的镜头及其两侧。复查报告与联系表纳入审批绑定的检查文件。

整片看一遍时，对每一处画面变化问一句：它是在澄清、证明、控制节奏还是加强情绪？说不出作用的变化删掉。同时对照 `treatment.md` 检查钩子、揭示和收束是否落在了预定的位置。

发现问题按这个顺序修：

1. 先定位它归哪个文件管：`story.md`、`treatment.md`、`plan.json`、某个镜头的 `prompt.md`、`frame.md`、cue sheet 或混音参数。
2. 改那个源头，再重新生成它的下游，不在成片上打补丁。
3. 改了一轮没有变好，先回头修正对问题原因的判断，写进修复记录，再动第二轮；不要在同一个判断上反复加码。

命令覆盖不到、仍需另行确认的：

- 音频解码采样数和节目终点正确。
- 字幕、镜头和音效 cue 没有越界。
- 发布平台若有专用响度规范，按平台规范核对 `review.json` 的 `loudness` 实测值。
- 输入、候选、素材、日志和检查报告的 SHA-256 绑定一致。

### 人工试听

机器检查不能替代人工听感。发布前必须：

- 用耳机完整试听一次。
- 用手机外放完整试听一次。
- 重点检查画面是否卡在拍上、音效突兀、爆音、点击声和结尾硬切。
- 无法实际完成物理设备试听时，必须在检查表中标记“未执行”，不得假称通过，并明确建议发布前补做。

### 审批和原子交付

- 请用户审批之前，本阶段与{{STAGE:visual-qc}}的检查（含画面文字对账）都必须对当前这份候选做完并通过；不得把还没查完的候选交给用户批准，批准后再补查。
- 用户批准后只做交付：写 `approval.json`、备份旧成片、原子替换、复核。不再改任何镜头、配音、混音或候选。
- 交付途中若仍发现问题（包括批准前漏查的），立即停下，不要自行修复：拿证据（镜头、帧号、截图、原因）告诉用户，问要不要修。用户同意修复后，修完得到的是新候选，按本阶段重新检查并再次请用户批准，之前的批准作废。
- 把最终候选及所有检查文件的 SHA-256 写入 `production/approval.json`；`treatment.md`、`story.md` 与 `plan.json` 一并绑定，它们改动后已批准的候选随之失效。
- 只有审批绑定全部通过时，才允许交付。
- 当前目录已有 `final.mp4` 时，先保留为带版本或时间标识的备份。
- 使用同文件系统内的临时文件和原子重命名生成根目录 `final.mp4`。
- 原子替换后再次检查 `final.mp4` 的哈希、规格和完整解码。
- 用户需要去剪映二次精修时，用 `project_export_jianying({"project_root":"."})` 导出逐镜精确重编码纯画面 clips、对齐分轨音频、SRT 与可选通用草稿骨架（`"include_draft": true`）。

### 修订版与候选生命周期

- 每次修订使用独立 revision 或 attempt 目录，保留上一版视频、日志、检查报告和 SHA-256。
- 每次声称“已经修复”前，必须实际生成新的候选 MP4，并汇报新路径、修改时间、规格和 SHA-256；没有新视频不得只凭源码或截图宣称完成。
- 用户审阅的是明确绑定哈希的候选。预览通过后才能执行高质量渲染；高质量渲染不得改变已批准的时间轴、文字或布局。
- 只修复受影响镜头，其他已冻结镜头必须按帧数和哈希复用。拼接后仍要重新执行全片语义和机器 QC。

