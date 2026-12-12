## {{STAGE:launch-brief}}：品牌事实核查与素材审计

在写任何分镜、文案或渲染代码之前，**必须先完成品牌资产与产品事实审计**。产品发布片最致命的错误是使用错误 Logo、杜撰未核实性能数字或凭空编造 UI 界面；这一阶段是全片的硬性事实闸门。

### 1. 盘点真实来源与品牌包（BrandKit）

- 扩展工具经 `tool_search({"category": "launch"})` 检索并经 `tool_call()` 调用。先调用 `launch_status()` 查看当前项目的 `launch.yaml` 配置（`audio_mode`、`language`、`duration_seconds`）与已有简报状态。
- 若用户提供了官网 URL、BrandKit、本地品牌素材包或产品截图：
  - 先用 `brand_kit_list()` / `brand_kit_show()` 检查是否已有可用品牌包，或用 `brand_kit_apply()` 将品牌包落盘进项目；需要采集官网公开视觉与资产时，按需使用 `asset_*` / `brand_kit_*` 工具把真实 Logo 与截图保存到项目目录。
  - 若需要初始化或更新 `launch.yaml`（例如切换 `music_sfx` 与 `voiceover`、切换 `zh` 与 `en`、调整 15–30 秒目标时长），调用 `launch_init()`。

### 2. 强制核验五项真实事实（严禁杜撰）

逐项核实以下信息，任何一项缺失或存疑时直接向用户确认，**绝不编造未核实指标、虚拟基准分数或占位符 Logo**：

1. **官方 Logo 与真实产品素材（`assets`）**：登记已落盘进项目目录的真实文件路径（`logo`、`screenshot`、`ui_capture`、`product_photo`、`icon`、`font`），写明来源（`user_upload` / `brand_kit` / `official_site` / `captured`），经核对存在且非占位图后标为 `"verified": true`。
2. **品牌色板（`palette`）**：核实并锁定主背景 `bg`、前景文字 `text`、主强调色 `accent`（及可选 `surface`、`muted`、`accent_2`），统一使用十六进制 `#RRGGBB` 色值。
3. **离线字体层级（`typography`）**：确定 `display_font`、`body_font`（及可选 `mono_font`），必须对应项目内已落盘或系统离线可用的字体栈，禁止远程字体 URL。
4. **经核实的核心卖点与产品事实（`value_props`）**：每条产品主张、能力描述或数据指标都必须写明可追溯来源（`source`，如官网原文、用户提供稿件、实测报告）并标为 `"verified": true`。未经核实的数据一律不得写入宣传片。
5. **片尾行动号召（`cta`）与片型规格**：锁定产品名（`product_name`）、核心标语（`tagline`）、目标受众（`target_audience`）、目标时长（`duration_seconds`，15–30 秒）、画幅（`aspect_ratio`：`16:9` 或 `9:16`）、语言（`language`：`zh` 或 `en`）、声音模式（`audio_mode`：`music_sfx` 或 `voiceover`）以及片尾 CTA（`headline`、可选 `url` 与 `action_label`）。

### 3. 落盘并校验 `launch-brief.json`

调用 `launch_brief_set({"brief_json": "<JSON>", "check_files": true})` 原子写入 `production/launch/launch-brief.json`，随后调用 `launch_brief_validate({"check_files": true})` 确认全部文件路径存在、无占位符、无远程字体、所有主张均已核验。

### 品牌简报审核关卡

在进入{{STAGE:launch-plan}}五幕分镜之前，向用户简明汇报：

- 产品名、核心标语、目标受众、时长（15–30s）、画幅（16:9 / 9:16）、语言（ZH / EN）与声音模式（纯音乐+音效无旁白 / 精炼短口播）。
- 核实后的品牌色板（`#RRGGBB`）、离线字体层级与真实素材清单（含官方 Logo 与真实产品截图路径）。
- 经核实的核心卖点及来源出处，以及片尾 Brand Lockup & CTA 文案/网址。

若存在缺失真实 Logo、缺少真实界面截图、声音模式待拍板或核心卖点需取舍，用 `studio_ask()` 分题列出清晰选项与推荐项。品牌简报未经用户确认前（`studio_confirm({"gate": "gate-brief", "said": "<用户原话>"})`），不进入分镜与渲染。
