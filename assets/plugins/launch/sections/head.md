# 完成一次 15–30 秒的产品发布与品牌宣传片（{{ORIENTATION}} Product Hypercut）制作

在当前工作目录完成一次「产品发布 / Launch Film（Product Hypercut）」宣传片制作（15–30 秒，支持 16:9 横屏与 9:16 竖屏，支持中文与英文，支持纯音乐+节奏音效无旁白 `music_sfx` 与精炼短口播 `voiceover` 两种声音形态）：先完成品牌与产品事实审计并落盘经核验的 `production/launch/launch-brief.json`，再编制五幕快切分镜与真实产品 UI 交互方案，并发调度渲染工具输出离线确定性镜头，最终合成节奏音乐、拟音转场或短口播并交付 `final.mp4` 及完整制作证据。

## 一次性项目边界

- 当前目录只服务于本次产品发布宣传片，不复用其他项目的镜头目录、音频产物、日志、检查表、审批文件或 `final.mp4`。
- 开始前记录当前 Git 分支、提交号与工作区状态；不得修改或删除用户提供的原始品牌素材、Logo 或产品截图。
- 如果当前目录已经存在本次流程生成的 `scenes/`、`production/` 或 `final.mp4`，先确认它们属于当前项目；无法确认时停止，不得覆盖。
- 为本次项目创建 `production/` 与 `production/launch/`，用于保存品牌简报（`launch-brief.json`）、五幕快切分镜（`storyboard.json` / `storyboard.md`）、帧表（`cues.json`）、输入清单、视觉验收、音频素材账本与审批记录。
- 用 `inputs_manifest({"paths": [<原始输入的文件或目录>]})` 为所有原始输入建立 SHA-256 清单（写入 `production/input-manifest.json`），后续核对输入是否变动时调用 `inputs_manifest({"check": true})`。
