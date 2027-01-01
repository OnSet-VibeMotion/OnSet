/**
 * config_set、config_get、archive（init 已拆至 init_cmd.ts 并由此再导出）。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as archive from '@onset/engine/archive';
import * as config from '@onset/engine/config';
import '@onset/engine/plugin';
import * as toolinstall from '@onset/engine/toolinstall';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, str } from './ops/common';
import { defineOp } from './ops/op';

export { newInitCommand } from './init_cmd';

defineGroup({
  path: ['config'],
  summary: '读取解析后的配置',
  description: `读取 onset 解析后的配置值。

不要自己去读 onset.conf 或 .env——解析涉及五层优先级
（环境变量 > 项目 .env > onset.conf > 客户端设置页的全局设置 > 内置默认），只有 config_get 的
结果等于 onset 实际会用的值。`,
});

/**
 * config_set：改项目 onset.conf 里设置页管的那几项（客户端「设置」页的「这个项目」一栏）。
 * 只给命令行与客户端后端（scopes 只有 cli）：用哪个工具是用户的选择，不让编排工具自己改。
 * 原地改那一行、保留注释；值为空写成 KEY=，表示跟随全局设置。
 */
defineOp({
  name: 'config_set',
  cli: ['config', 'set'],
  summary: '改这个项目的一项设置；值为空表示跟随全局设置',
  description: `只改设置页管的几项：${config.GlobalKeys.join('、')}。
写进项目的 onset.conf，只对这个项目生效；值为空时写成 KEY=，这个项目改为跟随全局设置。`,
  examples: [
    'config_set({"key": "TTS_PROVIDER", "value": "breeze"})',
    'config_set({"key": "TTS_PROVIDER", "value": ""})',
  ],
  scopes: ['cli'],
  params: {
    key: {
      type: 'string',
      description: '设置项',
      required: true,
      positional: 0,
      enum: config.GlobalKeys,
    },
    value: { type: 'string', description: '值；留空表示跟随全局设置', positional: 1 },
    project_root: { type: 'string', description: '项目根目录', default: '.' },
  },
  run: (p, { out }) => {
    const key = str(p.key);
    const value = str(p.value).trim();
    if (config.isMachineKey(key)) throw new Error(`${key} 只属于这台电脑，在设置页「网络」里改，不能写进项目`);
    const problem = config.validateSetting(key, value);
    if (problem !== '') throw new Error(problem);
    const file = path.join(str(p.project_root), 'onset.conf');
    let body = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const lineOf = (k: string) => new RegExp(`^(\\s*(?:export\\s+)?)${k}\\s*=(.*)$`, 'm');
    const line = lineOf(key);
    // 换了工具：这个项目里给原来那家写的模型与选项一起清掉，不然会交给新的那家（本来就没写时不加行）。
    const previous = config.parseConfFile(file)[key] ?? '';
    for (const companion of config.ToolCompanionKeys[key] ?? []) {
      if (previous !== value && lineOf(companion).test(body)) body = body.replace(lineOf(companion), `$1${companion}=`);
    }
    const next = line.test(body)
      ? body.replace(line, `$1${key}=${value}`)
      : body + (body === '' || body.endsWith('\n') ? '' : '\n') + `${key}=${value}\n`;
    fs.writeFileSync(file, next);
    out.write(value === '' ? `${key} 改为跟随全局设置\n` : `这个项目的 ${key} 改为 ${value}\n`);
    return { data: { key, value } };
  },
});

defineOp({
  name: 'config_get',
  cli: ['config', 'get'],
  summary: '读取单个配置键',
  description:
    `返回单个配置键的解析结果，只有值本身加一个换行。

可用键：
  ORCHESTRATOR   编排工具：codex | claude | qoder | qoder-intl | codebuddy | opencode | mcode | agy | grok | director
  RENDERER       渲染工具：同上取值范围
  TTS_PROVIDER   语音合成：` +
    config.ttsProviderIDs().split(' ').join(' | ') +
    `
  TTS_MODEL      语音合成用的本机模型（目前只有 breeze）：客户端工具准备页下好的本地目录；
                 还没下好时返回模型的仓库名，请用户先在工具准备页安装配音；不用本机模型时为空
  ALIGN_PROVIDER 已知文本强制对齐：` +
    config.alignerIDs().split(' ').join(' | ') +
    `
                 auto 在 Apple Silicon 上解析为 mlx，其余平台为 funasr；
                 返回的是解析后的具体工具，不会是 auto
  ALIGN_MODEL    对齐工具用的模型：客户端工具准备页下好的本地目录；还没下好时返回模型的仓库名
                 （此时工具会在第一次运行时自己去下，网络不好会失败，请用户先在工具准备页安装字幕）

在项目根解析配置。键名未知或解析出的值非法时报错。`,
  examples: ['config_get({"key": "RENDERER"})', 'config_get({"key": "ALIGN_MODEL"})'],
  params: {
    key: {
      type: 'string',
      description:
        'ORCHESTRATOR、RENDERER、TTS_PROVIDER、TTS_MODEL、ALIGN_PROVIDER、ALIGN_MODEL、BRAND_INTRO 或 BRAND_OUTRO',
      required: true,
      positional: 0,
      enum: [
        'ORCHESTRATOR',
        'RENDERER',
        'TTS_PROVIDER',
        'TTS_MODEL',
        'ALIGN_PROVIDER',
        'ALIGN_MODEL',
        'BRAND_INTRO',
        'BRAND_OUTRO',
      ],
    },
  },
  run: (p, { out }) => {
    const key = str(p.key);
    const cfg = config.load('.', null);
    const values: Record<string, string> = {
      ORCHESTRATOR: cfg.orchestrator,
      RENDERER: cfg.renderer,
      TTS_PROVIDER: cfg.ttsProvider,
      ALIGN_PROVIDER: cfg.alignProvider,
      BRAND_INTRO: cfg.brandIntro ? 'on' : 'off',
      BRAND_OUTRO: cfg.brandOutro ? 'on' : 'off',
    };
    const env = currentEnvironment();
    const local = (model: toolinstall.ModelSpec | undefined) =>
      !model ? '' : toolinstall.modelReady(model, env) ? toolinstall.modelDir(model, env) : model.repo;
    values.TTS_MODEL = local(config.TTSProviders.find((x) => x.id === cfg.ttsProvider)?.model);
    values.ALIGN_MODEL = local(config.Aligners.find((a) => a.id === cfg.alignProvider)?.model);
    if (!Object.hasOwn(values, key)) throw new Error(`未知配置键：${key}`);
    out.write(values[key] + '\n');
    return { data: { key, value: values[key] } };
  },
});

/** Go 的 time.Now().Format("20060102-150405")（本地时间）。 */
function archiveStamp(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

/** 从 stdin 读一行（Go 的 bufio.Reader.ReadString('\n')）；读不到返回空串。 */
function readLine(): string {
  const buf = Buffer.alloc(1);
  let line = '';
  try {
    while (fs.readSync(0, buf, 0, 1, null) === 1) {
      const ch = buf.toString('utf8');
      line += ch;
      if (ch === '\n') break;
    }
  } catch {
    // stdin 关闭或不可读：当作没有回答。
  }
  return line;
}

defineOp({
  name: 'archive',
  cli: ['archive'],
  summary: '归档当前项目并复位到 main',
  description: `把本片的单片文件连同 SHA-256 清单移出仓库，并把工作区复位到冻结的 main 提交。

破坏性操作，且不属于成片验收的一部分。未经用户明确确认不要执行：
先用 "dry_run": true 看计划，把结果原样汇报给用户，由用户决定是否继续。

会把相对 main 的改动分成三类，只有第一类会被归档：
  候选文件   main 提交里不存在的新增文件，以及全部未跟踪文件 → 移入归档目录
  共享修改   main 提交里已存在却被改动的文件 → 视为阻断
  ignored   被 .gitignore 忽略但存在于工作区的文件 → 视为阻断

存在共享修改或 ignored 文件时拒绝执行并报告。不要为了让它通过而删文件、移文件、
改 .gitignore 或重置工作区——那会掩盖问题。也不要删除项目分支或改写 Git 历史。

archive_name 缺省为 project-<年月日-时分秒>。成功后工作区 detach 到 main_ref
指向的提交。没有交互确认的地方（工具调用就是）必须在用户明确确认后传 "yes": true，否则取消。`,
  examples: [
    'archive({"dry_run": true})',
    '# 用户确认后执行',
    'archive({"yes": true})',
    'archive({"yes": true, "archive_root": "~/video-archive", "archive_name": "my-video-2026-08"})',
  ],
  params: {
    main_ref: { type: 'string', description: '冻结的 main ref，归档后工作区 detach 到它指向的提交', default: 'main' },
    archive_root: { type: 'string', description: '归档父目录，须在仓库之外' },
    archive_name: { type: 'string', description: '归档目录名，缺省为 project-<年月日-时分秒>' },
    yes: { type: 'boolean', description: '跳过交互确认；没有交互（工具调用）时执行归档必须传，且要用户先明确确认' },
    dry_run: { type: 'boolean', description: '只打印计划，不移动任何文件、不改动工作区' },
  },
  run: (p, { out }) => {
    const name = str(p.archive_name) || 'project-' + archiveStamp();
    const plan = archive.buildPlan('.', str(p.main_ref), str(p.archive_root), name);
    out.write(
      `归档目标：${plan.destination}\n候选文件：${plan.candidates.length}\n共享修改：${plan.shared.length}\nignored：${plan.ignored.length}\n`,
    );
    const data = {
      destination: plan.destination,
      candidates: plan.candidates.length,
      shared: plan.shared,
      ignored: plan.ignored,
      archived: false,
    };
    if (bool(p.dry_run)) return { data };
    if (!bool(p.yes)) {
      out.write('确认归档并复位到 main？[y/N] ');
      if (readLine().trim().toLowerCase() !== 'y') throw new Error('用户取消归档');
    }
    archive.execute(plan);
    return { data: { ...data, archived: true } };
  },
});
