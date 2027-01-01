// hyperframes 的常量（单独成文件，免得 manifest 与安装逻辑循环导入）。

/** 技能在项目里的落点，与 scene.portableSkillsDir 一致。 */
export const SkillsSubdir = '.agents/skills';

/**
 * onset init 安装的 HyperFrames 上游版本。
 *
 * 固定版本不自动前进是刻意的：技能内容变化会直接改变成片动效。升级前要对比
 * 两版 skills/ 树与自动内联字体清单（CANONICAL_FONTS / FONT_ALIAS_MAP），确认 scene
 * 注册的技能与提示词点名的参考文件都还在、字体清单同步到
 * packages/engine/src/validate/fonts.ts（autoEmbeddedFonts）。
 *
 * 0.8.14 → 0.8.225 是一次结构性升级：0.8.185 起上游把 hyperframes-animation、
 * hyperframes-core、hyperframes-creative 等技能并进入口技能 hyperframes，原子
 * rule 索引随之消失，scene 的注册与提示词片段因此重写过一遍。
 *
 * 0.8.225 → 0.10.46：最低 Node 版本升至 22.19.0（0.10.0 起），新增中文/韩文
 * CANONICAL_FONTS 与别名映射（0.10.43 起），skills/ 下新增第 15 个技能
 * style-sampling（面向 HyperFrames Pro 服务端模板并触发 events 遥测，片场在
 * 安装进项目时按 ExcludedUpstreamSkills 排除，同时在提示词与 MCP 策略中拦截
 * events / share / auth / billing / templates / memory / plugin-cli.mjs）。
 *
 * 0.10.46 → 0.10.71：两处技能目录仍是 9 + 6，21 个 CANONICAL_FONTS 字体族与
 * FONT_ALIAS_MAP 未变。新增 render --background、check --no-faces 等选项经现有 CLI
 * 透传，@hf-progress / @hf-result 与 JSON 输出契约未变；usage 改为读取本机 coding
 * tool 登录文件，仍由提示词与 MCP 策略按交互 / 遥测命令拦截。
 *
 * 0.10.71 → 0.10.85：对照 v0.10.85（95e633ab88b0f741a1834702057b062b5adad968）
 * 的 skills/ 与 .agents/skills/，含 SKILL.md 的目录仍是 9 + 6（含 style-sampling）。
 * CANONICAL_FONTS 与 FONT_ALIAS_MAP 与 0.10.71 逐字相同，未新增字体族。style-sampling
 * 继续经 ExcludedUpstreamSkills 排除，不拷进用户项目。
 *
 * ⚠️ 这个版本号固定的是 CLI 二进制，不是技能内容：上游 `hyperframes skills`
 * 直接 git clone 仓库默认分支取 skills/，安装器没有任何指定 ref 的口子。
 * 实测 0.8.1 与 0.8.14 装出来的 26 个技能逐字节相同，且都等于当天 main 的
 * 状态——所以两次 onset init 之间技能可能已经变了，与这里的版本号无关。
 * 详见 README「HyperFrames 版本固定的边界」。
 *
 * 这里是唯一来源：命令行、错误信息、--help 与下发提示词里的锁定指令都从它
 * 取值（提示词经 preset/gen 的 {{HYPERFRAMES_VERSION}} 占位符注入，
 * 由根目录 assets_test.go 的 TestPresetsPinSameHyperFramesVersionAsBinary 守住）。
 */
export const PinnedVersion = '0.10.85';

/** 上游技能的来源仓库。 */
export const SkillsRepoURL = 'https://github.com/heygen-com/hyperframes.git';

/**
 * v<PinnedVersion> 这个 tag 指向的 commit。
 *
 * 只钉 tag 不够：tag 可以被 force-push 移动，移动之后按 tag 克隆会静默拿到
 * 另一份技能而版本号一个字没变。解析出的 commit 与这里对不上就拒装。
 */
export const PinnedSkillsCommit = '95e633ab88b0f741a1834702057b062b5adad968';

/**
 * 该 commit 上应当拼装出的技能数。
 *
 * 技能来自 skills/ 与 .agents/skills/ 两处含 SKILL.md 的目录。上游哪天挪动
 * 目录，这套拼装会静默少装一批——而渲染 agent 找不到技能不会报错，只会自己
 * 发明一套多半不挂在 paused timeline 上的写法。数量对不上就拒装，顺带让
 * 「升版本时顺手核对一遍」这件事自己会响。
 */
export const PinnedSkillsCount = 15;

/**
 * 上游仓库里存放技能的两个位置（以 / 分隔）。
 *
 * 实测依据：0.8.14 时按这两处筛出含 SKILL.md 的目录（20 + 6），与上游安装器
 * `hyperframes skills` 在同一个 commit 上的产出逐字节相同；0.8.225 上是 8 + 6；
 * 0.10.46 上是 9 + 6（新增 skills/style-sampling）；0.10.71 与 0.10.85 仍是 9 + 6。
 */
export const skillsSubdirsInRepo = ['skills', SkillsSubdir];

/**
 * 上游存在但默认不拷进用户项目 .agents/skills/ 的技能（仍计入 PinnedSkillsCount 校验）。
 *
 * style-sampling（0.10.x 新增）面向 HyperFrames Pro 服务端模板，会引导用户执行
 * `auth status` / `billing subscribe` / `templates pull` 并上报 `hyperframes events` 遥测；
 * 排除后既保持上游 commit 与 15 技能完整性校验，又避免外部 Agent 在片场项目里自动命中 Pro 推销与遥测流程。
 */
export const ExcludedUpstreamSkills: ReadonlySet<string> = new Set(['style-sampling']);

/** 判定一个目录是不是技能的依据，与 scene 包一致。 */
export const manifestFile = 'SKILL.md';
