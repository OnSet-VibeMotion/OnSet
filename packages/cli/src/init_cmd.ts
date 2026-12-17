/**
 * onset init：初始化一个可复现的视频项目（支持 --series 继承专栏默认配置与资产、全局 --json）。
 */
import path from 'node:path';
import * as filmstyle from '@onset/engine/filmstyle';
import { marshalIndent } from '@onset/engine/gojson';
import '@onset/engine/plugin';
import * as hyperframes from '@onset/engine/hyperframes';
import * as preset from '@onset/engine/preset';
import * as projectinit from '@onset/engine/projectinit';
import * as series from '@onset/engine/series';
import * as story from '@onset/engine/story';
import { canvasOptions, resolveCanvas } from './canvas';
import { currentEnvironment, maxArgs, skillsProgressPrinter } from './cli';
import { Command, type Out, type Ref, ref } from './cobra';
import { reportFilmStyle } from './filmstyle';

const narrationSolo = projectinit.NarrationSolo;

export function newInitCommand(stdout: Out, stderr: Out, jsonMode: Ref<boolean> = ref(false)): Command {
  const skipHyperframes = ref(false);
  const canvasID = ref('');
  const narration = ref('');
  const delivery = ref('');
  const filmStyleName = ref('');
  const seriesID = ref('');
  const episodeNum = ref(0);
  const fpsNum = ref(0);
  const initCmd = new Command({
    use: 'init [DIR]',
    short: '初始化一个可复现的视频项目',
    long:
      `在 DIR（省略则为当前目录）写入视频项目骨架。

画幅在初始化时一次性选定并写入 frame.md，之后不再更改；改画幅意味着重建项目。
可选画幅（均 30fps）：
` +
      canvasOptions() +
      `
非交互环境（CI、管道）必须显式传 --canvas，不会静默取默认值；不传且无法交互时报错退出。

视觉风格不属于初始化契约：画幅决定画布与安全区，配色、字体、版式、材质和动效
由模型根据本片内容与各镜头文案自由决定，或用 --film-style 选一种整片风格。

frame.md 只记画幅的技术信息：画布与帧率、安全区、烧录字幕的缺省样式与混音响度目标。

写入内容：
  onset.conf、.env.example、onset.flow.json（记下讲解形式对应的流程与画幅；
  制作提示词不写进项目，开工时按这份记录组合）
  frame.md（画幅技术信息）、assets/fonts/ 中文正文字体
  templates/project-rules.md（编排或渲染开工时据此派生 AGENTS.md / CLAUDE.md 等）
  .agents/skills/ 内置技能树（text-to-lottie、algorithmic-art），随二进制下发

不覆盖内容不同的已有文件：目标已存在且字节不同就整体失败并回滚，不做合并。
字节相同则视为已存在并跳过，因此对同一画幅重复执行是幂等的，可安全用于补齐缺失文件。

默认把固定版本 ` +
      hyperframes.PinnedVersion +
      ` 的 HyperFrames 官方技能从本机缓存拷进项目的
.agents/skills/，与内置技能树同一个目录。onset init 不联网：技能是前置资源，先运行一次
onset setup 把它下载进缓存；缓存里没有时 onset init 写完项目文件后报错，提示先 onset setup
再重跑 onset init 补齐。--skip-hyperframes 跳过这一步；它不影响内置技能树，那随二进制下发。

技能装进项目而不是装进 HOME，是因为项目之间互不覆盖只有这样才成立：上游
安装器只认 homedir，一台机器上只有一份技能，两个项目固定不同版本时谁后
初始化谁说了算。装进项目还让项目自包含——整个目录拷到另一台机器就能渲染。
安装不写任何 agent 的技能目录。校验过的技能树按 commit 缓存在
~/.local/share/onset/hyperframes/（遵循 XDG_DATA_HOME），所有项目从这里拷贝。

技能不走上游安装器：它只克隆仓库默认分支，没有指定 tag 的口子，同一个版本号
隔几天装出来的技能可以不同。onset 自己按 tag 浅克隆并校验 commit 与技能数量，
两次初始化的技能树逐字节一致。安装后在 .agents/skills/` +
      hyperframes.ManifestFile +
      `
里记下版本、上游 commit 与每个技能的内容摘要。

上游技能与内置技能重名时保留内置版本并告警，不会覆盖本仓库 fork 过的技能。

叙事模式由 --narration 一次性选定，默认 solo（单口播）。传 cast 会额外在
项目根写 cast.yaml 并建出空的 cast/ 目录，进入多角色对话叙事模式；此时
配音与时间线装配改为遵守制作提示词末尾的「附：多角色叙事作业规程」。cast.yaml 刚建出时 packs 为空
列表，这是预期状态：项目在第一次 onset cast add / onset cast new 之前本来就还
没有可用角色。

--film-style 给全片选一种整片风格（各风格来源的风格，onset film-style list 查看），
等同于初始化后运行 onset film-style use；不传时各镜头自主定视觉，之后也可以再选。
风格库同样是前置资源（onset setup 下载），这里不联网，不受 --skip-hyperframes 影响。

--series 指定已有专栏 ID 时，新建后自动归入该专栏、继承未显式覆盖的默认画幅/讲解形式/叙事模式/整片风格，
并同步专栏跨期资产。`,
    example: `  # 交互选择画幅
  onset init my-video

  # 非交互环境必须显式指定画幅
  onset init my-video --canvas vertical-9x16

  # 离线或 CI：跳过联网安装 HyperFrames 技能
  onset init my-video --canvas vertical-3x4 --skip-hyperframes

  # 在当前目录补齐缺失的骨架文件（幂等）
  onset init --canvas vertical-3x4

  # 多角色对话叙事：额外写出 cast.yaml 与 cast/
  onset init my-story --canvas vertical-3x4 --narration cast

  # 全片用同一种风格（油画厚涂）
  onset init my-video --canvas landscape-16x9 --film-style lemo-opuscar/impasto

  # 在指定专栏下新建一期项目（自动继承专栏默认配置与资产）
  onset init ep01 --series my-series --skip-hyperframes --json`,
    args: maxArgs(1, 'DIR'),
    runE: async (cmd, args) => {
      const env = currentEnvironment();
      const seriesRoot = series.defaultDir(env);
      const wantedSeries = seriesID.value.trim();
      const explicitEpisode = cmd.flags().changed('episode');
      if (explicitEpisode && (!Number.isInteger(episodeNum.value) || episodeNum.value < 1)) {
        throw new Error('--episode 必须是正整数');
      }
      const explicitFps = cmd.flags().changed('fps');
      if (explicitFps && !preset.isSupportedFps(fpsNum.value)) {
        throw new Error(`无效的 --fps: ${fpsNum.value}（可选：${preset.SupportedFps.join(' | ')}）`);
      }
      const resolvedFps = explicitFps ? fpsNum.value : 0;
      let seriesCfg: series.SeriesConfig | null = null;
      if (wantedSeries !== '') {
        seriesCfg = series.getSeries(seriesRoot, wantedSeries);
        if (!seriesCfg) throw new Error(`找不到专栏：${wantedSeries}（用 \`onset series list\` 查看已有专栏）`);
      }
      const resolvedCanvas =
        !cmd.flags().changed('canvas') && seriesCfg?.defaults.canvas ? seriesCfg.defaults.canvas : canvasID.value;
      const resolvedDelivery =
        !cmd.flags().changed('delivery') && seriesCfg?.defaults.delivery ? seriesCfg.defaults.delivery : delivery.value;
      const resolvedNarration =
        !cmd.flags().changed('narration') && seriesCfg?.defaults.narration
          ? seriesCfg.defaults.narration
          : narration.value;
      const resolvedFilmStyle =
        !cmd.flags().changed('film-style') && seriesCfg?.defaults.film_style
          ? seriesCfg.defaults.film_style
          : filmStyleName.value;

      const modes = projectinit.narrations().map((n) => n.id);
      if (!modes.includes(resolvedNarration))
        throw new Error(`无效的 --narration: ${resolvedNarration}（可选：${modes.join(' ')}）`);
      const target = path.resolve(args.length === 1 ? args[0] : '.');
      // 讲解形式就是项目的流程：可选值来自内置流程与内置插件登记的流程。
      const ids = projectinit.deliveryFlows().map((f) => f.id);
      if (!ids.includes(resolvedDelivery))
        throw new Error(`--delivery 必须为 ${ids.slice(0, -1).join('、')} 或 ${ids[ids.length - 1]}`);
      projectinit.validate({ target, canvas: '', delivery: resolvedDelivery, narration: resolvedNarration });
      const filmStyle = resolvedFilmStyle !== '' ? filmstyle.lookup(resolvedFilmStyle) : undefined;
      const uiOut = jsonMode.value ? stderr : stdout;
      const chosen = await resolveCanvas(resolvedCanvas, process.stdin, uiOut);
      let plannedEpisode: number | undefined;
      if (seriesCfg) {
        const existingBinding = series.readBinding(target);
        const reuseEpisode =
          !explicitEpisode && existingBinding?.series_id === seriesCfg.id && existingBinding.episode !== undefined;
        plannedEpisode = explicitEpisode
          ? episodeNum.value
          : reuseEpisode
            ? existingBinding.episode
            : seriesCfg.next_episode;
      }
      const extra: Record<string, string> = {};
      if (resolvedDelivery === story.StoryFlow && seriesCfg) {
        extra[story.StoryConfigFile] = story.formatStoryConfig({
          schema: 1,
          mode: 'series',
          input_mode: 'source',
          series_id: seriesCfg.id,
          ...(plannedEpisode !== undefined ? { episode: plannedEpisode } : {}),
          recap_opening: (plannedEpisode ?? 1) > 1,
          cliffhanger_ending: true,
        });
      }
      const result = projectinit.create({
        target,
        canvas: chosen.id,
        delivery: resolvedDelivery,
        narration: resolvedNarration,
        ...(resolvedFps > 0 ? { fps: resolvedFps } : {}),
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
      });
      const effectiveFps = resolvedFps || chosen.canvas.fps;
      uiOut.write(
        `项目已初始化：${target}（画幅 ${chosen.label}${effectiveFps !== chosen.canvas.fps ? ` @ ${effectiveFps}fps` : ''}，新增 ${result.created}，未变 ${result.unchanged}）\n`,
      );
      let styleKey = '';
      if (filmStyle) {
        let installed: filmstyle.InstallResult;
        try {
          installed = filmstyle.install({ projectDir: target, style: filmStyle, env });
        } catch (err) {
          throw new Error(
            `项目文件已写入，但整片风格安装失败（之后可用 onset film-style use ${filmstyle.styleKey(filmStyle)} 重试）：${(err as Error).message}`,
          );
        }
        styleKey = filmstyle.styleKey(filmStyle);
        reportFilmStyle(uiOut, filmStyle, installed);
      }
      let binding: series.ProjectSeriesBinding | null = null;
      let syncedAssets = 0;
      if (seriesCfg) {
        binding = series.bindProject(seriesRoot, seriesCfg.id, target, { episode: plannedEpisode });
        series.applySeriesDefaultsToProject(target, seriesCfg);
        syncedAssets = series.materializeSeriesIntoProject(seriesRoot, target).length;
        const storySync = story.syncSeriesStoryOnBind(seriesRoot, target, binding);
        uiOut.write(
          `已归入专栏「${seriesCfg.name}」（${seriesCfg.id}${binding.episode ? ` · 第 ${binding.episode} 期` : ''}，同步跨期资产 ${syncedAssets} 项${storySync.synced_bible ? '，已继承 Story Bible' : ''}）\n`,
        );
      }
      let hfInstalled = 0;
      if (skipHyperframes.value) {
        stderr.write('警告：已跳过 HyperFrames 技能安装\n');
      } else {
        let installed: hyperframes.Result;
        try {
          installed = await projectinit.installSkills(
            target,
            env,
            stderr,
            skillsProgressPrinter(stderr),
            cmd.context(),
          );
        } catch (err) {
          throw new Error(
            `项目文件已写入，但 HyperFrames 技能没装进项目（准备好后重跑 onset init 补齐）：${(err as Error).message}`,
          );
        }
        hfInstalled = installed.installed.length;
        uiOut.write(
          `HyperFrames ${hyperframes.PinnedVersion} 技能已装入 ${hyperframes.SkillsSubdir}（${hfInstalled} 个）\n`,
        );
        try {
          hyperframes.requireCLI(env);
        } catch (cliErr) {
          stderr.write(`警告：${(cliErr as Error).message}\n`);
        }
        for (const name of installed.protected) stderr.write(`警告：上游技能 ${name} 与内置技能重名，已保留内置版本\n`);
      }
      if (jsonMode.value) {
        stdout.write(
          marshalIndent({
            ok: true,
            command: 'init',
            data: {
              target,
              canvas: chosen.id,
              canvas_label: chosen.label,
              fps: effectiveFps,
              delivery: resolvedDelivery,
              narration: resolvedNarration,
              created: result.created,
              unchanged: result.unchanged,
              ...(styleKey ? { film_style: styleKey } : {}),
              ...(binding ? { series: binding, series_synced_assets: syncedAssets } : {}),
              hyperframes_skipped: skipHyperframes.value,
              ...(skipHyperframes.value ? {} : { hyperframes_installed: hfInstalled }),
            },
          }) + '\n',
        );
      }
    },
  });
  const flags = initCmd.flags();
  flags.boolVar(
    skipHyperframes,
    'skip-hyperframes',
    false,
    '跳过从本机缓存拷入 HyperFrames 官方技能；不影响随二进制下发的内置技能树',
  );
  flags.stringVar(canvasID, 'canvas', '', '画幅预设：' + preset.ids().join(' | ') + '；不传则在终端里交互选择');
  flags.stringVar(
    narration,
    'narration',
    narrationSolo,
    '叙事模式：' +
      projectinit
        .narrations()
        .map((n) => `${n.id}（${n.name}${n.id === narrationSolo ? '，默认' : ''}）`)
        .join(' | '),
  );
  flags.stringVar(
    filmStyleName,
    'film-style',
    '',
    '整片风格：来源/目录名，或唯一的目录名、中文名、英文名（onset film-style list）；不传则各镜头自主定视觉',
  );
  flags.stringVar(
    delivery,
    'delivery',
    'speech',
    '讲解形式：' +
      projectinit
        .deliveryFlows()
        .map((f) => `${f.id}（${f.name}${f.id === 'speech' ? '，默认' : ''}）`)
        .join('、'),
  );
  flags.stringVar(seriesID, 'series', '', '新建后归入指定专栏 ID，自动继承专栏默认配置并同步跨期资产');
  flags.intVar(episodeNum, 'episode', 0, '配合 --series 指定期号（正整数；省略时取专栏 next_episode）');
  flags.intVar(fpsNum, 'fps', 0, '目标帧率（可选：30 | 60；缺省 30fps，音乐卡点可设 60fps）');
  return initCmd;
}
