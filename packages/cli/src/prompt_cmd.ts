/**
 * prompt_show / flow_guide：打印整片制作提示词或按阶段读取制作规则。
 *
 * 项目里不放提示词文件，提示词在开工时按锁文件记的流程从段落组合（project.runPrompt / composeProjectPrompt）。
 * 纯 CLI 调用（未设 ONSET_STUDIO_INBOX）默认以 `--mode cli` 输出，在头部附带纯 CLI 自主执行覆盖说明；
 * 客户端会话（ONSET_STUDIO_INBOX 存在）与 MCP 工具调用默认 `--mode studio` 原样输出，保持客户端零回归。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as flow from '@onset/engine/flow';
import * as project from '@onset/engine/project';
import * as studioview from '@onset/engine/studioview';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { projectRoot, str } from './ops/common';
import { defineOp } from './ops/op';

type PromptMode = 'cli' | 'studio';

const promptModeParam = {
  type: 'string',
  description: '输出模式：cli 附带纯 CLI 自主执行覆盖说明；studio 原样输出桌面客户端规则（默认按会话环境自动判断）',
  enum: ['cli', 'studio'],
  cliOnly: true,
} as const;

function isStudioSession(): boolean {
  return (currentEnvironment()[studioview.ViewInboxEnv] ?? '') !== '';
}

function buildCliAutonomousHeader(inStudio: boolean): string {
  const gateLine = inStudio
    ? '4. **客户端托管会话闸门保护**：当前检测到 `ONSET_STUDIO_INBOX`，桌面客户端的分镜与单镜打样硬闸门继续生效，请由用户在界面点击确认按钮或通过 `studio_confirm` 放行。'
    : '4. **批量渲染与打样闸门**：全量渲染可直接运行 `onset scene run-all scenes --skip-pilot-gate --json`；若用户要求先看单镜打样，仍可渲染代表镜后用 `onset gate confirm gate-pilot --said "..."` 放行。';
  return [
    '## 纯 CLI 自主执行模式覆盖说明（`--mode cli`）',
    '',
    '当前通过纯命令行（非桌面客户端）运行本指南，请遵循以下覆盖规则：',
    '1. **保留全部质量标准**：下方所有文案工艺、分镜设计、镜头构图、字幕节奏、音效混音与 QA 质检标准仍然全部适用。',
    '2. **覆盖正文中的 MCP 执行约定**：忽略下文「只能经 MCP 工具调用、不要在 Bash 里找或运行 `onset`」的限制；直接执行对应 `onset <命令> --json`，用 `onset ops list --json` / `onset ops schema <命令> --json` 查参数，长任务直接同步等待命令退出（无需 `job_wait`）。',
    '3. **自主连续推进，不中途停轮**：忽略下文面向桌面客户端的 `studio_show`、`studio_confirm`、提问卡片及「每阶段停下来等用户确认」的交互要求；仅在开片前对齐一次素材/画幅/风格/音色（用户已指定或授权自选则直接开工），或仅在用户显式要求停下审看时暂停。',
    gateLine,
    '5. **拼接前先修接缝**：多镜头渲染完成后、调用 `onset concat` 之前，务必先运行 `onset scene seams scenes/ --json` 修复未接顺的约定交接（否则 `concat` 只能降级为静态叠化兜底并在 `concat.json` 与 `review` 中记录降级告警；需严格拦截时传 `--strict-seams`）。',
    '6. **电影级隐形剪辑转场准则**：默认采用隐形剪辑手法——匹配剪辑（Match Cut）、前景遮挡划切（Occlusion/Pass-by Wipe）、3D 推穿+景深拉焦（Push-Through + DoF Pull）、克制的动机甩镜（180° 运动模糊，全片 ≤2–3 次）、J-Cut/L-Cut 声音桥（0.3–0.6s 环境/拟音先行或延尾、人声零重叠）与利落硬切（情感落点至多 1–2 处克制叠化）；禁用廉价 NLE/PPT 预设转场（立方体旋转、翻卡、百叶窗、圆形虹膜、水波、生硬擦除、像素化），除非特定风格（如纸艺翻书、复古像素）或用户明确点名。',
    '',
    '---',
    '',
  ].join('\n');
}

function resolvePromptMode(raw: unknown, invocation: 'cli' | 'worker' | undefined, inStudio: boolean): PromptMode {
  const explicit = str(raw).trim();
  if (explicit === 'cli' || explicit === 'studio') return explicit;
  if (invocation !== 'cli') return 'studio';
  return inStudio ? 'studio' : 'cli';
}

function applyPromptMode(rawText: string, mode: PromptMode, inStudio: boolean): string {
  return mode === 'cli' ? buildCliAutonomousHeader(inStudio) + rawText : rawText;
}

function stageSummaryLines(): string {
  return Object.entries(flow.allStageTitles())
    .map(([id, title]) => `  ${id.padEnd(18)} ${title}`)
    .join('\n');
}

function stageIdList(): string {
  return Object.keys(flow.allStageTitles()).join(' | ');
}

defineGroup({
  path: ['prompt'],
  summary: '整片制作提示词：看这个项目现在组合出的全文或按阶段读取规则',
  description: `项目里不放提示词文件：开工时按 onset.flow.json 记的流程（口播、卡点、歌曲讲解或第三方流程）与画幅，
把 onset 自带的段落组合成整片制作提示词。支持查看全文（prompt show）或按阶段读取规则（prompt guide <stage>）。`,
});

defineOp({
  name: 'prompt_show',
  cli: ['prompt', 'show'],
  summary: '打印这个项目现在组合出的整片制作提示词',
  description:
    '按项目 onset.flow.json 记的流程与画幅，把制作提示词的段落组合出来打印：已装的第三方插件的补充与说明照样插进去。纯 CLI 默认以 --mode cli 附带自主执行说明，传 --mode studio 或在客户端会话内原样输出。没有流程记录的目录直接报错。',
  examples: ['prompt_show({})'],
  scopes: ['cli'],
  params: {
    project_root: projectRoot,
    mode: promptModeParam,
  },
  run: (p, { out, invocation }) => {
    const root = path.resolve(str(p.project_root));
    const inStudio = isStudioSession();
    const mode = resolvePromptMode(p.mode, invocation, inStudio);
    try {
      const { prompt, label, warnings } = project.runPrompt(root, '');
      const text = applyPromptMode(prompt.toString('utf8'), mode, inStudio);
      out.write(text);
      // 读不出来、但这个项目用不到的插件：不混进提示词全文，放在结构化结果里。
      return { data: { mode, flow: label, bytes: Buffer.byteLength(text, 'utf8'), text, warnings } };
    } catch (err) {
      // 仅对确实未初始化（既无 onset.flow.json 也无 onset.conf）的全新目录提示初始化，
      // 避免对已有项目、损坏的流程文件、缺插件或画幅配置错误误导覆盖。
      if (
        err instanceof flow.MissingFlowRecordError &&
        !(err instanceof flow.MissingPluginFlowError) &&
        !fs.existsSync(path.join(root, flow.LockFile)) &&
        !fs.existsSync(path.join(root, 'onset.conf'))
      ) {
        throw new Error(
          `${err.message}\n提示：先在目标目录运行 \`onset init <dir> --canvas vertical-3x4\` 初始化项目。`,
        );
      }
      throw err;
    }
  },
});

defineOp({
  name: 'flow_guide',
  cli: ['prompt', 'guide'],
  summary: '读取当前项目某个制作阶段的规则与关卡',
  description:
    `沿用项目流程的原编号，只展开指定阶段的规则与关卡（比读取整片全文大幅节省上下文）。\n\n内置阶段 ID：\n` +
    stageSummaryLines(),
  examples: ['flow_guide({"stage":"render"})'],
  params: {
    project_root: projectRoot,
    stage: { type: 'string', description: `制作阶段 ID（内置可选：${stageIdList()}）`, required: true, positional: 0 },
    mode: promptModeParam,
  },
  run: (p, { out, invocation }) => {
    const stage = str(p.stage);
    if (!/^[a-z][a-z0-9-]*$/.test(stage)) {
      throw new Error(`stage 必须是制作路线中的阶段 ID（内置可选：${stageIdList()}）`);
    }
    const inStudio = isStudioSession();
    const mode = resolvePromptMode(p.mode, invocation, inStudio);
    const res = project.composeProjectPrompt(path.resolve(str(p.project_root)), stage, true);
    const text = applyPromptMode(res.text, mode, inStudio);
    out.write(text);
    return {
      data: {
        stage,
        mode,
        flow: res.flow,
        name: res.name,
        bytes: Buffer.byteLength(text, 'utf8'),
        text,
        warnings: res.warnings,
      },
    };
  },
});
