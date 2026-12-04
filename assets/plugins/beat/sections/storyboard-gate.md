### 分镜审核关卡

分镜计划 `production/beat/plan.json`、每个镜头的 `scene.json` 与 `prompt.md` 都写好、`beat_cues()` 与 `validate_beat()` 跑通之后，任何渲染之前（包括代表性镜头的试渲染），运行 `studio_show({"page": "storyboard", "note": "分镜写好了，请看一遍"})`，并停下来等用户确认或修改。客户端的分镜页按镜头列出时长和完整的 `prompt.md`，节拍页（`studio_show({"page": "beat"})`）显示每个镜头占的小节与切点。汇报：

- 镜头数与总时长。
- 每章讲什么、靠什么接到下一章。
- 需要用户拍板的地方：没把握的画面方案、要用的素材、和故事理解可能不一致的镜头。

用户提出修改时改 `treatment.md`、`plan.json` 或对应镜头的 `prompt.md`，小节分配变了就重跑 `beat_cues()`，再请用户看一遍。用户没有点头之前不渲染。确认之后单独重做某个镜头时不必再过这道关。

确认的记法只有两种：用户在分镜页点「确认，开始渲染」，或用户在对话里亲口确认后调用 `studio_confirm({"gate": "gate-beat-storyboard", "said": "<用户原话>"})`；问题卡片（`studio_ask`）的选项答案不算确认。这道关是渲染的硬前置：分镜未确认时 `scene_run` 与 `scene_run_all` 会被直接拒绝，试渲染（smoke test）也一样，不要抢跑。

