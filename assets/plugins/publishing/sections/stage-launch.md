## {{STAGE:publish}}：刷新发布配置

### 平台封面

交付前按发布平台另做封面图。这些是上传时单独提交的封面，不能拿成片截帧代替：截帧的构图是按 {{CANVAS}} 排的，换成另一个比例必然裁掉标题或主体。

封面必须等成片出来后再依据成片制作：项目还没有成片（`production/audio/candidate.mp4` 或 `final.mp4`）时，`hyperframes` 对 `covers/` 下目录的操作会被直接拒绝；等用户素材（配乐、官方 Logo 等）的空档也不要用来做封面。首版 `publish.md`（`draft`）按「发布配置生命周期」照常生成，不受这条限制。

| 平台 | `platform` | 要出的封面 | 推荐尺寸（宽 × 高） | 构图要点 |
|---|---|---|---|---|
| 抖音 | `douyin` | 横 4:3 + 竖 3:4，两张都要 | 宽 1440、高 1080；宽 1080、高 1440 | 竖封面用于个人主页与双列信息流 |
| 小红书 | `xiaohongshu` | 横屏成片必须登记横 4:3，竖屏成片必须登记竖 3:4，1:1 可另外登记 | 宽 1440、高 1080；宽 1080、高 1440 | 小红书的封面编辑器按成片方向给比例，别的比例会被裁掉 |
| 微信视频号 | `channels` | 竖 3:4（横版视频可加 16:9） | 宽 1080、高 1440 | 主体与标题集中在中间 |
| B 站 | `bilibili` | 横 16:10 | 宽 1920、高 1200 | 各展示位会再裁成 16:9 或 4:3：标题与主体放进居中的宽 1600、高 1080 安全区 |
| 知乎 | `zhihu` | 横 16:10 | 宽 1920、高 1200 | 同 B 站 |

横屏成片的 4:3 横封面同时登记给抖音与小红书，竖屏成片的 3:4 竖封面可以同时登记给抖音、小红书与视频号；B 站与知乎的 16:10 必须单独构图，不能拿 4:3 拉伸。

1. 封面沿用本片已核实的品牌色板、官方 Logo 与最具代表性的产品 UI 画面，标题使用已确认的产品名与核心标语，不新增未核实的宣传指标。
2. 文件命名为 `covers/<平台>-<宽>x<高>.png`，例如 `covers/douyin-1440x1080.png`、`covers/bilibili-1920x1200.png`。源文件放在 `covers/src/<同名>/index.html`，各自是一个 `data-duration` 为 1 秒的 HyperFrames 合成。字体、Logo 与截图复制进各自目录、用目录内路径引用，不得用 `../` 引用目录外的文件。
3. 每种比例分别构图，不要把一张缩放成另一张：横版通常文字与 Logo 在左、产品界面主体在右，竖版通常标题在上、产品界面在中、行动钩子在下。标题与主体都不得出画，文字不得压在主体上。
4. 每张先跑 `hyperframes({"subcommand": "check", "args": ["covers/src/<目录>"]})` 直到通过，再用 `hyperframes({"subcommand": "snapshot", "args": ["covers/src/<目录>", "--at", "0.5", "-o", "covers/<平台>-<宽>x<高>.png"]})` 直接输出到封面目标路径（通过 `-o` 写到 `covers/` 下可保留完整画布原始尺寸，避免被缩小到宽 960 导致短边不足 1080 被 `validate_publish()` 拒绝），打开看一遍。
5. 在 `publish.md` 的 `cover.images` 里逐张登记 `{platform, ratio, path, width_px, height_px}`，`cover.source_type` 写 `designed_image`；「封面文字」章节写出封面标题并列出每张图的路径。`validate_publish()` 会按上表核对尺寸、比例与齐全度。

### 发布配置

最终交付后刷新根目录 `publish.md`：

- 用 FFprobe、完整解码和 SHA-256 实测 `final.mp4`，填入实际规格和最终哈希；新视频与新哈希验证完成后才把 `video.replacement_in_progress` 恢复为 `false`。
- 从真实项目文件填入发布平台、主标题、介绍、话题、已确认封面文字、素材署名和 evidence。署名必须由素材账本和授权证据支持，不得凭印象补写。
- 主标题按发布平台的字数上限写：抖音不超过 30 个字，小红书不超过 20 个字（汉字、字母、标点都按一个字算）。多平台时在 `copy.platform_titles` 按「平台: 标题」逐个写。
- 话题写在 `copy.hashtags`，平台专属话题按需写在 `copy.platform_hashtags`。
- 读取 `production/approval.json` 的 `expected_delivery.sha256`，并在存在时校验 `delivery_verification.actual_sha256`，与 `publish.md` 和实际成片哈希保持一致。
- 当前合同值必须从活动的 `production/launch/cues.json`、`production/launch/storyboard.json`（短口播模式结合 `timing-report.json`）与 `approval.json` 推导，不硬编码旧帧数或旧哈希。
- 将耳机、手机外放、封面预览、版权确认四项人工检查写入 `manual_checks`；机器检查不能代替人工检查。
- 按合同计算且只使用 `draft`、`pending_manual_checks`、`blocked`、`ready`。没有成片或非人工字段/证据缺失时用 `draft`；替换、解码、哈希、规格、审批、失败检查或署名证据异常时用 `blocked`；只有非人工信息完整且仍有适用人工检查（耳机、手机外放、封面预览、版权确认）待执行时才用 `pending_manual_checks`；仅当全部非人工证据与适用人工检查均已确认通过时才设为 `ready`。
- YAML 必须使用支持安全模式的 YAML 库序列化。先在同文件系统写临时文件，执行 `validate_publish({"file": "<临时文件>", "project_root": "."})`，通过后再原子重命名为 `publish.md`。
- 不得用无效临时文档覆盖最后一个有效 `publish.md`。
