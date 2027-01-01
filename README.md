<p align="right">简体中文 | <a href="./README.en.md">English</a></p>

<p align="center"><img src="docs/showcase/showcase.zh.jpg" alt="用片场做的九支片子" width="100%"></p>

# 片场（OnSet）

<p align="center"><img src="apps/desktop/build/icon.png" alt="片场 OnSet 图标" width="96" height="96"></p>

**和智能体聊着天，就把想法做成一支视频。**

片场现已同时提供两种形态，共享同一套 TypeScript 引擎与确定性制作操作表：

- **桌面端应用（OnSet Studio，macOS / Windows）**：你在对话里说想做什么，智能体像一个剧组那样替你写稿、配音、对字幕、拆分镜、并发渲染动画镜头、拼接、出封面与发布，遇到要你拍板的地方停下来问你。手里有文章或口播稿可以直接丢给它，没有也行；也能做没有配音、画面踩着音乐节拍走的卡点片，竖屏、横屏都可以。
- **独立 CLI（[`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)，Node.js 22.19+）**：已上线 npm，面向终端用户、CI 流水线与外部 AI Agent（Claude Code、Codex、Antigravity、OpenCode、Grok 等），提供 Agent-First 命令行（全局 `--json` / `--input-json` / `@file`、`ops list/schema` 自省）、纯 CLI 自主闭环制片（`prompt guide --mode cli` + `scene run-all --skip-pilot-gate`）与 stdio MCP 工具服务（`onset studio tools-mcp`）。详见 [CLI 文档](packages/cli/README.md) 与 [Agent Skill 手册](skills/onset-cli/SKILL.md)。

桌面端内由你选的 AI 编排工具（Codex、Claude Code、Qoder（国内版或国际版）、CodeBuddy、OpenCode、MiniMax Code、Antigravity CLI、xAI Grok 或内置「制作人」）完成制作，你通过对话告诉它要什么、在关卡上拍板。项目 Prompt、发布模板与技能随客户端和独立 CLI 一并内置，HyperFrames 技能按固定官方版本装进项目，项目因此自包含——整个目录拷到另一台装了片场桌面端或独立 CLI 的机器上就能接着做。

## 安装

### 桌面端应用（OnSet Studio）

[下载最新版本](https://github.com/OnSet-VibeMotion/OnSet/releases/latest)。GitHub Releases 提供以下安装包，可用同页的 `checksums.txt` 校验：

- macOS：Apple Silicon 下载 `OnSet-<版本>-arm64.dmg`，Intel 下载 `OnSet-<版本>-x64.dmg`，打开后把片场拖进「应用程序」。
- Windows x64（测试版）：下载 `OnSet-<版本>-windows-x64-setup.exe`，运行安装向导。Windows 移植尚未完成，工具下载与部分制作功能仍待适配；安装程序也尚未签名。

新的 macOS 发布流程要求签名并通过 Apple 公证。旧版未签名安装包第一次打开时，可到「系统设置 → 隐私与安全性」里点「仍要打开」。

桌面端运行需要：

- macOS（Apple Silicon 或 Intel）或 Windows x64
- Codex、Claude Code、Qoder（国内版或国际版）、CodeBuddy、OpenCode、MiniMax Code（`mcode`）、Antigravity CLI（`agy`）、xAI Grok（`grok`）中至少一个已登录的 CLI（或直接使用内置「制作人」配置自定义模型服务）
- 配音默认用本机的 Breeze TTS 2（Apple Silicon，离线、不用账号，第一次在安装页下载约 4.6 GB 的模型）；Intel Mac 默认 MiniMax，要它的账号。都能在「设置」里换

不需要另外装 Node.js、Python、FFmpeg、Git 或 Homebrew：渲染用的 Chromium 与运行时都是客户端自带的，其余工具在第一次打开时由首页的「召集你的摄制组」一键下载（画面、剪辑、配音、字幕四组，约几分钟），之后所有项目共用。机器上已经有 FFmpeg 的直接用现成的。GitHub 下载慢时在安装页的「网络」里填代理，断了重试会接着下。节拍分析环境、整片风格库这类动辄上 GB 的资源放在「以后可能用到」里，用到时再装。

除了安装页，客户端的其他地方都不联网下载：建项目、换风格、渲染缺了什么，都会提示回安装页准备，不会在半路卡住。

从 Finder 或 Dock 启动的客户端会读取登录 shell 里的 `PATH`，所以装在 Homebrew、asdf、nvm 下的编排工具不用另外配置。

### 独立 CLI（`@onset-vibemotion/cli`）

独立 CLI 已发布到 npm（[`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)，附 GitHub Actions OIDC / SLSA Provenance 溯源签名），支持四种安装方式：

```bash
# 1. 从 npm 全局安装（需要 Node.js 22.19+）
npm install -g @onset-vibemotion/cli

# 2. 免全局安装临时运行（需要 Node.js 22.19+；不会把 `onset` 写入 PATH，后续命令请将 `onset` 替换为 `npx @onset-vibemotion/cli`）
npx @onset-vibemotion/cli --version

# 3. 从 GitHub Releases 下载离线包安装（可用同页 checksums.txt 校验，自带 assets/ 与 SKILL.md）
npm install -g ./onset-vibemotion-cli-<版本>.tgz

# 4. 已安装 macOS 桌面端时，直接复用客户端自带运行时安装 shim 到 ~/.local/bin/onset（无需本机安装 Node.js / npm）
ELECTRON_RUN_AS_NODE=1 "/Applications/片场.app/Contents/MacOS/片场" \
  "/Applications/片场.app/Contents/Resources/cli/onset.cjs" install-cli
```

首次使用独立 CLI 建项目或渲染前，先准备本地前置资源（HyperFrames 技能与 CLI、渲染浏览器、ffmpeg、配音/对齐工具等；已在桌面端首页完成过「召集你的摄制组」时其余工具会自动复用，但独立 CLI 不使用桌面端内置 Chromium，若本机尚未缓存 `chrome-headless-shell` 仍会下载约 390 MB 的渲染浏览器）。若未全局安装而是使用 `npx`，将下方 `onset` 替换为 `npx @onset-vibemotion/cli`：

```bash
onset setup --check --json
onset setup --json
```

更多 CLI 命令、AI Agent 自主制片与 MCP 挂载方式见下方「[外部 AI Agent 接入（CLI 与 MCP）](#外部-ai-agent-接入cli-与-mcp)」、[`packages/cli/README.md`](packages/cli/README.md) 与 [`skills/onset-cli/SKILL.md`](skills/onset-cli/SKILL.md)。

## 创建项目

在首页的输入框里说要做什么、或把文章拖进来，就会新建项目并开始制作；也可以从菜单「文件 → 打开项目文件夹…」打开已有项目。新建时选一次画幅，写入项目后不再更改：

| 画幅 | 尺寸 | 用途 |
|---|---|---|
| 竖屏 3:4 | 1080×1440，30fps | 默认，知识与科技类竖屏解说 |
| 竖屏 9:16 | 1080×1920，30fps | 抖音等全屏竖屏平台 |
| 横屏 16:9 | 1920×1080，30fps | B 站、YouTube 等横屏平台 |

横屏的安全区避让底部播放器控制栏与进度条，竖屏避让的是抖音右侧互动栏。

叙事模式也在新建时选：默认单口播；「多角色对话」额外写出班底与角色包目录，见下方「多角色叙事」；另有「讲故事（Story）」剧场叙事赛道（支持单集与连载设定集 Story Bible、跨集剧情账本 Story Ledger 与去 PPT 化电影分镜，开箱可搭配离线故事剧场风格库 `story-theater/voxel-theater-3d`、`story-theater/clay-stopmotion-3d`、`story-theater/noir-comic-2d`、`story-theater/watercolor-storybook-2d`、离线火柴人动画风格库 `stickman/*`（极简手绘、彩色手绘故事、复古 CRT 悬疑、求生短剧、角色解说分栏、实时逐笔手绘）或任意已注册 2D/3D/手绘风格插件）、「产品发布 / Launch」（`--delivery launch`，15–30 秒横屏 16:9 或竖屏 9:16 中/英文产品发布与品牌快切宣传片：含品牌事实与真实素材审计 `launch-brief.json`、五幕快切分镜与真实产品 UI 交互演示，支持纯音乐+节奏音效无旁白或精炼短口播）、单人歌曲讲解与无配音卡点可选。

编排工具、渲染工具（各自用哪个模型）、配音与对齐工具、并发数与记忆在客户端的「设置」（顶栏右侧的齿轮，或 ⌘,）里选。全局设置对所有项目生效；某个项目要用不一样的，在「这个项目」一栏单独选，写进项目的 `onset.conf`，选「跟随全局」就回去。取值顺序是：环境变量 > 项目 `.env` > 项目 `onset.conf` > 全局设置 > 内置默认。不想另装 AI CLI 时，编排工具选「制作人」：在设置页下方「制作人的模型服务」配一套：协议（OpenAI 兼容或 Anthropic）、base URL、API key 和模型名。DeepSeek、Kimi、智谱、阿里云百炼、MiniMax、Anthropic、OpenAI、OpenRouter 有预设，点一下就填好地址和推荐模型；中转、公司网关或本机服务直接填它的地址。可以存几套，选一套在用；key 只存在用户目录里一个仅自己可读的文件里。画面验收和整片复查要看截图，每套服务都要标明模型能不能看图片（预设已经标好，DeepSeek、智谱 GLM 的推荐模型只读得了文字）：看不了的话设置页会标出来，开工前也会提示，制作人会把要看的图切给你、等你说结论，而不是假装看过。制作人既能编排，也能使用同一套自定义模型服务画镜头；在「画镜头的工具」里选制作人，模型留默认时使用当前服务的模型，也可另选渲染模型。外部渲染工具仍可选 Claude Code、Codex 等；首次引导会确认选中的工具可用。对话输入框底部还可以为每个会话临时另选编排与渲染工具及其模型，不改任何文件。模型列表来自各家工具自己（codex、qoder（两个版本）、codebuddy、opencode 按你的账号与服务商列出，claude 给 fable / opus / sonnet / haiku 这几个别名），列表里没有的可以选「其他…」手填；留「默认」就用那家工具自己的默认模型。模型旁边还有那家工具能调的选项：Claude Code 与 Codex 可选推理强度和快速模式（快速模式要账号开通，Codex 的可选档位随模型变），Qoder 可选推理强度和上下文长度，CodeBuddy 可选推理强度，OpenCode 可选模型的推理档位（要先选模型），制作人可选思考强度；设置页里按编排、渲染、润色与检查各设一份，对话里也能临时改，不选就用那家工具自己的默认。

配音可选 MiniMax、阿里云百炼、Edge 朗读（免鉴权，适合预览）、ElevenLabs、腾讯云、MLX（本机离线，仅 Apple Silicon）、Breeze TTS 2（本机离线，支持 Apple Silicon、Windows x64（NVIDIA CUDA）与 Linux x64（自动探测 NVIDIA CUDA，无 GPU 时自动回退 CPU，可用 `ONSET_BREEZE_BACKEND=auto|cuda|cpu` 显式指定）；模型与生成的配音仅限研究与非商业用途，商用需 RESONIA, Inc. 书面授权）；凭据一律走各工具自己的登录，项目 `.env` 不允许保存 API Key、Token、Secret 或 Password。字幕时间轴由已知文本强制对齐生成：Apple Silicon 上用 mlx-audio 的 Qwen3-ForcedAligner，其余平台用 FunASR。

所有内置配音服务都由 OnSet 的配音工具统一执行：智能体只传文稿、音色和语气，OnSet 管理服务参数、模型、音频转换和任务取消。输出是 48kHz 双声道 WAV，原始音频、时间戳和参数另存留档；重做使用新的文件名，保留已确认的版本。

用 Breeze 配音时，声音来自工作台「音色」页里的音色库：一段参考音频加逐字一致的文字稿，放在用户级目录、所有项目共用，配音时从它克隆，同一个账号的每部片子都是同一个声音。新声音可以对着麦克风念一段录下来、按一句描述让本机 Breeze 生成几段挑一个，或上传录好的音频。Breeze 还能按段落指导语气（同一个声音，讲到转折处沉下来），以及在口播稿里写 `<|[笑]>`、`<|[叹气]>` 这样的声音事件。克隆的声音请只用你本人或已取得授权的；Breeze 的模型与生成的配音受 BreezeBlue Research and Non-Commercial License 约束，见上。

## 工作台

客户端的主入口是对话：它在项目目录里启动编排工具，把它的输出实时显示出来，多轮对话续接同一个 CLI 会话。「开始制作」从头走完整片制作，之后在同一个会话里继续改；也可以开新的对话只做局部修改。

- **客户端自己不改项目文件。** 改动只来自编排工具的一轮对话，或者渲染、拼接、校验、复查、确认卡点网格这类按钮。
- **每轮可以回退。** 每轮开始和结束各给项目拍一次快照，结束后列出这一轮改了哪些文件，可以逐个看改动前后的内容，也可以整轮回退。某个文件在这一轮之后又被改过时，回退会整体拒绝，不做部分回退。媒体文件和 2 MB 以上的文件只列出变化，不回退，需要时重渲染。
- **同一时间只有一个写入者。** 一轮对话进行中，渲染、拼接等按钮返回「项目正忙」；反过来也一样。进行中发的消息会排队，这一轮结束后合并成下一轮。
- **会话可以恢复。** 会话、事件和快照存在项目的 `production/studio/` 下，关掉客户端再打开都还在。CLI 会话续接失败时（例如会话过期），会带上之前的对话记录开新会话。

界面左边是预览，右边是对话。顶栏中间是按制作顺序编号的四步——口播稿、镜头、成片、发布（菜单「视图」里可用 ⌘1–⌘4 切换），合成、风格、复查、记忆、文件这些页面以小字列在右侧。编排工具需要你看某一页时会直接把界面切过去；页面上的文字、口播稿段落、镜头和文件都能右键「引用到对话」，输入框里 `@` 补全文件与镜头、`/` 补全常用命令。窗口在后台时，一轮对话或渲染任务结束会发系统通知，进行中的任务数显示在 Dock 图标上。

编排工具与渲染器经 onset 的工具服务（MCP）使用制作工具：配音对齐、按分镜计划推出镜头时长、渲染、拼接、校验、复查都是确定的工具调用，帧号、时间轴这些「算错了不报错、只会让成片对不上」的计算不交给模型。

## 制作流程

1. **定稿。** 编排工具按文章写口播稿，在口播稿页给你审。终稿里用 `<显示|朗读>` 标出显示与朗读不同的地方（如 `<2025年|二零二五年>`），用 `@{短语编号}…@{/短语编号}` 标出受保护短语。
2. **配音与字幕。** 配音之后，强制对齐的逐字结果匹配回终稿，写出字幕与短语时间轴；受保护短语对不上时报错并点出终稿行列号。确需修正短语边界时写进 `production/phrase-adjust.json`，每条带理由。
3. **分镜。** 分镜计划 `production/scene-plan.json` 只写每个镜头从哪条字幕或哪个短语开始、切在空白的哪一侧，整数帧区间由代码推出。计划里还可以写全片配色、章节与镜头交接：交接手法（接力、形状匹配、推进穿越、色块铺满、平移续接、退回底色）加一句交界那一帧的画面描述，两侧镜头拿到同一份约定，复查时比对交界前后两帧，没接上就判不合格。
4. **渲染。** 镜头并发渲染，按时长从长到短派发；每个镜头拿到自己的局部数据（画布、安全区、换算成镜头局部帧的字幕与短语），内置的 `scene-kit` 技能提供按帧驱动的字幕组件与工具函数。
5. **拼接、配乐、复查、封面与发布。**

已有合格产物且输入没变的镜头会跳过。产物通过校验时，输入指纹记在镜头目录的 `.onset-render.json`：组好的渲染提示词、`scene.json`、`prompt.md`、字幕、角色包、渲染工具、技能内容与版本，逐项记摘要。输入变了的镜头标记为 Stale，写明是哪几项变了，要明确重渲染才覆盖。每次渲染尝试记一份尝试记录（耗时、结果、能读到时的 token 用量），重跑前上一次的产物与日志先归档进 `attempts/`。

### 视觉方向

项目不预设或锁定视觉风格。画幅、帧率和渲染确定性由工具保证；配色、字体、版式、材质和动效由模型根据本片内容与每个镜头自主决定，镜头之间可以使用不同的视觉语言。项目根的 `frame.md` 只记画幅的技术信息：画布与帧率、安全区、烧录字幕的缺省样式与混音响度目标。

### 整片风格（可选）

想让全片统一画成一种风格时，从风格来源里选一种。目前登记的来源有 [lemo-opuscar](https://github.com/lemomo-ai/lemo-opuscar)（作者 LemoLab，66 种，[图鉴](https://lemomo-ai.github.io/lemo-opuscar/)）与 [anidoodle](https://github.com/alexgreensh/anidoodle)（作者 Alex Greenshpun，32 种代码画出的手绘画风，如铅笔淡彩、水墨、浮世绘木版、刺绣、刮画，[图鉴](https://github.com/alexgreensh/anidoodle/blob/main/skills/anidoodle/assets/styles.jpg)）与 [huashu-art-motion](https://github.com/alchaincyf/huashu-art-motion)（作者花叔，26 种艺术史画风，如梵高、莫奈、克里姆特、古埃及壁画、敦煌壁画、包豪斯、波普，每一帧都由代码画出，[总览图](https://github.com/alchaincyf/huashu-art-motion/blob/main/assets/%E5%85%A8%E9%A3%8E%E6%A0%BC%E6%80%BB%E8%A7%88.jpg)），之后可以接入更多来源。首页、新建对话框和「风格」页都能直接挑（按来源分组，带海报，可搜索），也能换或去掉；没选时，编排工具会在稿件审核关卡按题材推荐两三种。个别镜头可以点名另一种风格，相邻镜头风格不同时，分镜计划要写明交界怎么在画面里换过去。

选中的风格装进项目的 `.agents/skills/onset-film-style/`：`STYLE.md`（风格的不变量）、`SKILL.md`（怎么用、技法参考在哪）与 `onset-film-style.json`（来源与版本）。渲染器必须遵守 `STYLE.md`，内容仍来自每个镜头自己的文案。换风格或去掉风格会让已渲染的镜头 Stale。只接画面：配乐仍选授权素材。

### 技能

新建项目时，固定版本 0.10.85 的 HyperFrames 官方技能从本机缓存拷进项目的 `.agents/skills/`，与内置的 `text-to-lottie`（Lottie 图层：logo 演绎、图标、loader、SVG 描边、矢量特效）、`algorithmic-art`（算法与生成式视觉效果）、`scene-kit` 同处一个目录。技能装进项目而不是 HOME，项目之间才互不覆盖。

上游的 `hyperframes skills` 安装器直接克隆仓库默认分支，没有指定 tag 或 commit 的口子：实测 `hyperframes@0.8.1` 与 `0.8.14` 装出的技能逐字节相同、都等于当天 `main`。所以片场自己按 tag 浅克隆，校验 commit 与技能数量，并在 `.agents/skills/hyperframes-upstream.json` 记下版本、commit 与每个技能的内容摘要。

## 多角色叙事

「多角色对话」项目里，`cast.yaml`（登记班底）与 `cast/` 目录的存在本身就是模式开关。一个角色包是 `cast/<id>/` 下的一个目录：`character.yaml` 是唯一真相源（音色、rig 关节、姿势、可选的多视图与转身路径），配一份（或每个视图各一份）`rig.svg` 骨架图，`dna.md` 写人设供编排工具读、不参与渲染。分说话人合成的配音由工具重建成一条时间线，再按拆定的镜头切成节拍；作业规程是制作提示词末尾的「附：多角色叙事作业规程」。

## 渲染记忆

渲染记忆让项目随使用越来越懂你，也让下一次渲染比这一次好。默认打开，`MEMORY=off` 关闭。记忆存成纯文本放在用户级目录（默认 `~/.local/share/onset/memory`），不写进任何工具私有的记忆。

| 层 | 内容 | 怎么来 |
|---|---|---|
| 经历 | 一次渲染尝试或一条反馈：冻结的镜头输入、召回了哪些记忆、各项校验结果 | 每次渲染自动写入 |
| 经验 | 一条可检验的约束，配正例、反例，写明由哪个校验器判定 | 你在成片页「确认可用」（或在对话里确认）时，从反复出现的失败里整理，考试通过才生效 |
| 偏好 | 你的长期取向（「以后都…」「我不喜欢…」） | 对话里亲口说的当场记下并生效；编排工具推测的、反复提的、被回退的要你确认 |

每个镜头开工前，按镜头特征（中文、画幅、角色、卡点、交接手法……）和关键词召回相关的几条，注入提示词里固定的「记忆」段，经验最多 3 条。新经验先进入试用，只在考试里使用：试用组总分要严格高于对照组，且在任何一个渲染工具上、任何一道对照组做对的题都不能做错。不同模型犯的错不一样，经验可以限定只对某个渲染工具或模型成立，效果统计也按「渲染工具/模型」分开。记忆页用三步讲清它在做什么，渲染记录、效果对比、考试与存档回退收在「高级」里。

## 安全模式

编排工具与渲染器限制在项目工作区：只被放行文件编辑、制作工具和一组常用命令（只读查看、文本处理、工作区内的复制移动、下载字体与授权素材的 `curl`、跑脚本的 `python3` / `node`，以及当前对齐工具的命令），`.env` 禁读。`sh` / `bash`、`rm`、改权限与安装命令不在其中。

白名单外的命令不会直接被拒：对话框上方弹出卡片问你，可以允许这一次、以后都允许（记进这个项目的 `production/studio/permissions.json`）、以后都不用问，或拒绝。「以后都不用问」打开设置里的「自动批准」：之后不再弹卡片、直接允许，对话里留一行「已自动允许」记下跑了什么；自动批准可以全局开，也可以只给某个项目开，在设置里随时关掉。工具自己的沙箱（例如 codex 的 workspace-write）照旧生效。这几家编排工具都会这样问：claude、qoder（国内版与国际版）经一个审批服务；codebuddy、opencode、codex、MiniMax Code、Antigravity CLI、Grok 改用双向协议（`codebuddy --acp`、`opencode acp`、`codex app-server`、`mcode acp`、`agy acp`、`grok --permission-mode default agent`）。MiniMax Code 的 ACP 不报 token，它编排的那几轮用量记为未读到。opencode 与 codebuddy 被拒后会直接结束这一轮，对话里会说明，可以告诉它换个做法再继续。还要固定放行别的命令就写进项目配置的 `ORCHESTRATOR_ALLOW_COMMANDS`（逗号分隔的命令前缀，如 `uv run, pnpm, magick`）。放行解释器意味着脚本能做任何事，安全模式防的是误操作和越界命令，不可信的输入仍不要交给编排工具。

## 用量

每次渲染与每轮对话的 token 用量都记账，失败、重试与取消的调用照样计入。镜头时间线显示本项目累计用量（悬停看渲染与编排的分项），镜头工具栏显示每个镜头的累计用量。各工具的口径统一为：输入含缓存命中，输出含推理 token，跨工具可以比较、相加。

## 检查与校验

渲染成功不等于画面正确：文字压在图形上看不清、中文字体静默回退成方框、动画在中途就停住，这些都能拿到退出码 0。所以每一步都有机器检查：

- **镜头产物**：画幅、帧率、时长、无音轨，逐帧解码核对总帧数；扫描渲染实际加载的 HTML/JS/CSS，读时钟、`Math.random()`、`requestAnimationFrame`、无限循环、渲染时联网、在线字体、指向不存在文件或 `font-display: swap` 的 `@font-face` 都会让同一帧在两次渲染间不同或字体静默回退，命中即判失败且不重试。
- **拼接**：不提供缩放与变速。分辨率或帧率与母版不符时直接失败并要求重渲染，只统一编码与像素格式。
- **阅读时间**：每个可读元素的停留时长够不够读、是否早于口播出现、顺序是否与口播一致（阈值取 Netflix 简体中文字幕规范）。
- **字幕**：用能量包络独立判定每一刻有没有声音，拦下整体偏移与漏字幕。
- **整片复查**：音画时长、总帧数与镜头帧数之和、镜头交界帧，按镜头生成联系表；实测积分响度与真峰，只作提示。复查页显示问题数、帧数、响度与真峰。

## 平台封面

交付物里除了成片，还按发布平台另出封面图，各自构图，不拿成片截帧，也不互相缩放：

| 平台 | 封面比例 | 推荐尺寸 |
|---|---|---|
| 抖音 | 横 4:3 + 竖 3:4（两张都要） | 1440×1080、1080×1440 |
| 小红书 | 竖 3:4（也接受 1:1、4:3） | 1080×1440 |
| 微信视频号 | 竖 3:4（也接受 16:9） | 1080×1440 |
| B 站 | 横 16:10，标题放进居中 1600×1080 安全区 | 1920×1200 |
| 知乎 | 横 16:10 | 1920×1200 |

发布页按「状态 → 可复制的标题 / 简介 / 话题 → 登记的封面 → 还剩的人工检查」排列。发布校验核对封面比例、实测尺寸与声明一致、短边不小于 1080，状态为可发布时要求目标平台的封面齐全。规格依据 2026-10 的检索，官方帮助页多需登录，知乎一项来源单一。

## 可选：单人歌曲讲解

歌曲模式先按文章创作歌词与曲风、生成候选，你试听选定后再对齐、分镜；首版不支持歌曲与多角色、口播混排。

可以接 API 生成，也可以在网页上自己生成：选择网页模式时，编排工具给出两段可复制的歌词与风格文本并暂停，等你在网页生成后把 MP3/WAV 拖进对话。上传文件不等于选定，仍要试听确认。

| 平台 | 本机环境变量 / 接入条件 |
|---|---|
| 网页手动 | 无需 API Key |
| Mureka | `MUREKA_API_KEY`；默认 `mureka-9.5`，API 额度与网页会员分开 |
| Google Lyria | `GEMINI_API_KEY`；默认 `lyria-3.5`，需对应 Gemini API 权限及计费 |
| 百炼 | `DASHSCOPE_API_KEY`；北京地域普通按量 Key、Fun-Music 邀测；当前 Token Plan 不覆盖 |
| ElevenLabs | `ELEVENLABS_API_KEY`；Music API 权限及付费额度 |
| fal | `FAL_KEY`；托管 `fal-ai/ace-step`，无需部署 |
| MiniMax | `mmx` 登录；部分账户音乐 API 返回 410，不再向新用户开放 |
| 自建 ACE-Step | `ACESTEP_API_KEY`（按服务要求）；需已有服务 |

密钥只在本机设置，不写入 YAML 或项目 `.env`；安全模式下要经 `ONSET_PASSTHROUGH_ENV` 显式透传变量名。歌词对齐用 [Xingyu](https://github.com/wangjiqing/xingyu-lyrics-aligner)（固定 v0.6.1），需要另建 Python 3.11–3.13 环境，并把 `song.yaml` 的 `python` 设为该环境 Python 的绝对路径。对齐成功不代表唱词正确：人工核对核心知识和术语，抽查句首误差目标 ≤200 ms。镜头从零覆盖完整音频，不变速、不额外叠 BGM。

## 可选：无配音卡点（开发中）

画面上有文字、没有配音，镜头切点全部落在音乐重拍上。节拍页按六步带你走：故事与文案 → 导入音乐 → 分析节拍 → 试听确认 → 分镜计划 → 做镜头。节拍分析环境（beat-this + torch，约 1 GB）在安装页的「音乐卡点」里装一次，所有卡点项目共用。

节拍页画出波形、每拍刻度、重拍与小节号和分镜计划的镜头条，播放时带咔嗒声；重拍整体错位或拍号判错时，在页面上换「每小节几拍 / 重拍是第几拍」立刻能听到。草稿网格从不直接生效，听过、确认了才往下走。分镜计划只用小节数描述镜头，切点帧号只由「重拍秒数 × fps 四舍五入」一个公式算出。

节拍分析用 [beat-this](https://github.com/CPJKU/beat_this)（ISMIR 2024，代码与权重均为 MIT），同时给出普通拍与重拍，CPU 可跑；不依赖 madmom。

## 写插件

想给制作流程加一站（例如自动发布），按 [docs/plugin-authoring.md](docs/plugin-authoring.md) 写一份 `onset-station.json`，在客户端设置页的「我的插件」里装上：装一次，这台电脑上的所有项目都能用，它带来的做法与风格在新建项目时就能选。

## 外部 AI Agent 接入（CLI 与 MCP）

除了桌面客户端，外部 AI Agent（Claude Code、Codex、Antigravity、OpenCode、Grok 等）和自动化脚本可以直接使用独立 CLI（[`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)）或挂载 MCP 工具服务完成从建项、写稿、配音、对齐、分镜、渲染、质检到交付的全流程。

- npm 包：[`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)
- CLI 文档：[`packages/cli/README.md`](packages/cli/README.md)
- Agent Skill 手册（随 npm 包与仓库一并分发）：[`skills/onset-cli/SKILL.md`](skills/onset-cli/SKILL.md)

### 方式一：命令行（Agent-First CLI）

#### 核心命令速览

| 命令 | 用途 |
|---|---|
| `onset --help` / `onset --version` | 查看命令总览、退出码说明与版本号 |
| `onset setup [--check] [--only ...] --json` | 检查或下载本地前置资源（HyperFrames 技能与 CLI、浏览器、ffmpeg、配音/对齐工具、风格库） |
| `onset ops list --json` / `onset ops schema <cmd> --json` | 1 次自省全部操作目录与精确 JSON Schema（含参数、枚举与真实示例） |
| `onset init` / `onset status` / `onset config get\|set` | 初始化项目、查看画幅/制作进度/关卡状态、读写解析后的配置 |
| `onset film-style` / `onset voice` / `onset align` / `onset audio` | 选用整片风格、合成配音、强制对齐字幕、生成时长报告与声音混音 |
| `onset prompt show` / `onset prompt guide <stage>` | 输出完整制作提示词或按阶段读取规则（`--mode cli\|studio`，纯 CLI 默认 `--mode cli` 自主执行模式） |
| `onset scene prepare\|cues\|run\|run-all\|seams\|qa-probe` | 生成镜头骨架、换算帧区间、并发渲染（`--skip-pilot-gate` 跳过纯 CLI 打样硬闸门）、修复镜头交界接缝与质检 |
| `onset gate list\|confirm\|reset` | 纯 CLI 模式下查看、确认或重置审核关卡（桌面端托管会话内自动禁用以防绕过人工确认） |
| `onset concat` / `onset media frame-qc` / `onset review` / `onset validate video` | 拼接静音母版、帧级质检、整片复查与交付规格校验 |
| `onset split` / `onset series` | 长片零重渲多集拆分与跨期专栏资产管理 |
| `onset logs export [--output <zip>] [--project <dir>] [--no-project] --json` | 一键导出自动脱敏的诊断日志 ZIP 包（系统与依赖摘要、桌面端/安装日志与可选项目诊断） |
| `onset install-cli` | 从源码构建产物或已安装的桌面客户端安装用户级 shim 到 `~/.local/bin/onset` |

#### 常用操作与 AI Agent 自主制片

外部 AI Agent（如 Claude Code、Codex、Antigravity、Grok）装入 [`skills/onset-cli/SKILL.md`](skills/onset-cli/SKILL.md)（npm 包安装目录内自带同一份 `skills/onset-cli/SKILL.md`）后，即可在纯 CLI 模式下「开片一次对齐（题材、画幅、风格、音色），后续全自动闭环出片」：

```bash
# 安装（任选其一）：npm / npx / GitHub Releases 离线 .tgz / 源码构建
npm install -g @onset-vibemotion/cli
# npx @onset-vibemotion/cli --version
# npm install -g ./onset-vibemotion-cli-<版本>.tgz
# npm ci && npm run build -w @onset-vibemotion/cli && npm run onset -- install-cli

# 检查或准备前置资源（构建或安装 CLI 不会自动下载前置依赖）
onset setup --check --json
onset setup --json

# 1 次自省命令目录与精确 JSON Schema（无需逐个遍历 --help）
onset ops list --domain scene --json
onset ops schema scene run-all --json

# 初始化项目（离线测试或尚未准备 HyperFrames 缓存可追加 --skip-hyperframes）、查看进度与按阶段读规则
onset init my-video --canvas vertical-3x4 --json
onset status --project-root my-video --json
onset prompt guide render --project-root my-video --mode cli --json

# 完成写稿、配音对齐、分镜并通过 `onset scene prepare` 与 `onset scene cues` 生成 `my-video/scenes/<镜头 id>/scene.json` 后，
# 在项目目录内执行纯 CLI 批量渲染（确保读取 `my-video/onset.conf`；`--skip-pilot-gate` 跳过打样硬闸门，如需单镜打样可用 `onset gate confirm` 放行）
(cd my-video && onset scene run-all scenes --skip-pilot-gate --json)
(cd my-video && onset scene seams scenes/ --json && onset concat scenes/ --out production/silent-master.mp4 --json)
onset gate list --project-root my-video --json
onset gate confirm gate-pilot --said "代表镜确认通过" --project-root my-video --json

# 复杂参数支持 --input-json <file|-> 与 @<filepath> 自动读文件（@@ 转义字面 @）
onset presenter remap --segments-json @segments.json --cues-json @cues.json --json
```

### 方式二：MCP 工具服务（stdio）

在支持 MCP 的客户端（Claude Code、Codex、Antigravity、OpenCode、Grok 等）中配置（默认静态紧凑模式，核心工具直出 + `tool_search` / `tool_call` + `job_wait`）：

```json
{
  "mcpServers": {
    "onset": {
      "command": "onset",
      "args": ["studio", "tools-mcp", "--profile", "orchestrator", "--workdir", "/path/to/project"]
    }
  }
}
```

## 开发

从源码构建需要 Node.js 22.19+：

```bash
npm ci
npx tsc --noEmit -p packages/engine          # 引擎、onset、客户端分别做类型检查
npx tsc --noEmit -p packages/cli
npm run typecheck -w onset-desktop
npx vitest run --root packages/engine        # 单元与集成测试（缺 ffmpeg、rsvg-convert 的用例会跳过）
npx vitest run --root packages/cli
npm run build -w @onset-vibemotion/cli       # onset → packages/cli/dist/onset.cjs
npm run onset -- --version                   # 通过官方 bin 入口运行 onset CLI
npm run desktop                              # 构建并启动客户端（开发版开调试端口 9333：agent-browser --cdp 9333 可连）
npm run test:e2e -w onset-desktop            # 客户端端到端测试（Playwright，Electron 模式，窗口不弹出）
npm run dist -w onset-desktop                # 打出本机平台的应用目录（apps/desktop/release/）
```

`onset`（`packages/cli`，独立发布包 [`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)）与客户端共用同一份引擎与操作表：既作为桌面客户端的后台引擎与 MCP 工具服务（`onset studio tools-mcp`），也通过 npm 包、`packages/cli/bin/onset.mjs` 与 `onset install-cli` 提供面向外部 Agent 与终端的完整 CLI。改了画幅表或 `frame.md` 模板后要跑 `npm run generate -w @onset/engine` 并提交生成的 `assets/presets`。开发约定见 `AGENTS.md` 与 `packages/engine/CONVENTIONS.md`。

发布时推送 `v<版本>` tag，或在 GitHub 发布对应 tag 的 Release，会同步将版本号写入桌面客户端与 `@onset-vibemotion/cli`，构建 macOS arm64 / x64 DMG、Windows x64 安装程序以及独立 CLI `.tgz`；两平台都成功后才统一上传 GitHub Release 附件及 SHA-256 校验文件，并由 `publish-npm` 任务通过 OIDC Trusted Publishing（带 SLSA Provenance 溯源签名）自动同号发布 `@onset-vibemotion/cli` 到 npm（预发布版带 `-` 自动发往 `next` dist-tag，正式版发往 `latest`；已存在同版本时自动跳过）。重跑会更新同一 Release 的附件。

npm 自动发包采用官方 OIDC Trusted Publishing（无需长期 `NPM_TOKEN` Secret）：在 npmjs.com 的 `@onset-vibemotion/cli` 包设置中已绑定 Trusted Publisher（组织/仓库 `OnSet-VibeMotion/OnSet`、Workflow 文件名 `release.yml`）。macOS 发布前须配置签名证书与公证 Secrets，步骤见 [macOS 签名与公证](docs/macos-signing.md)。手动运行 Release 工作流（`workflow_dispatch`）也会执行 macOS 签名公证与 CLI 打包冒烟验证，只上传 Actions artifacts，不创建 Release、也不执行 `npm publish`。

项目采用 [Apache License 2.0](./LICENSE)。HyperFrames 是独立的 Apache-2.0 项目，片场初始化时使用固定版本，不在本仓库复制本机技能目录。

内置技能 `text-to-lottie` 的 `references/` 裁剪自 [diffusionstudio/lottie](https://github.com/diffusionstudio/lottie)（MIT），版权声明与改动记录见 `assets/shared/.agents/skills/text-to-lottie/` 下的 `LICENSE` 与 `ATTRIBUTION.md`。
