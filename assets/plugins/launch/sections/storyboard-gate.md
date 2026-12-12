### 分镜审核关卡

分镜表（`production/launch/storyboard.json` / `storyboard.md`）与各镜头 `prompt.md` 准备好后，先调用 `studio_show({"page": "storyboard", "note": "产品发布五幕快切分镜写好了，请审看节奏、真实界面演示与文案"})` 让用户审阅并停下来等待确认；**用户没有点头之前不渲染任何镜头**（包括代表性镜头的试渲染）。

向用户简明汇报：

- 全片总时长（15–30s）、镜头总数、声音模式（`music_sfx` 纯音乐+音效 / `voiceover` 短口播）及五幕时间分布。
- 每个镜头的幕次、时长（1.5–3.5s）、动态主标题、真实 UI 交互动作、引用的核实素材 ID 与关键音效锚点。
- 若开启了可选单镜打样闸门（`pilot_gate: true`），说明分镜确认后将先渲染代表镜供审看。

用户在界面点击确认按钮或在对话中明确确认后，调用 `studio_confirm({"gate": "gate-launch-storyboard", "said": "<用户原话>"})` 记下确认，再进入正式渲染。
