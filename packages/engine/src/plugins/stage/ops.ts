/**
 * 共享舞台与多机位操作：stage_promote、stage_validate、stage_state_extract。
 * 由内置 stage 插件在 apply() 里经 ctx.op 登记；不进入 CompactCoreOps（顶层 MCP Schema 0 字节增量）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { goRound } from '../../gofmt';
import { bool, num, ParamError, positiveDuration, projectRoot, str, timeout, withTimeoutSignal } from '../../opkit';
import type { PluginContext } from '../../plugin/types';
import * as scene from '../../scene';
import {
  extractStageExitState,
  loadStagePlan,
  MaxStageBytes,
  promoteStage,
  resolveSceneStageSha256,
  StageExportPrefix,
  StagePlanFile,
  StagesDir,
  stageDir,
  stageExitStatePath,
  validateStageDirectory,
  verifyStageId,
} from '../../stage';

function formatStageWaitHint(stageId: string, root: string): string {
  const entry = loadStagePlan(root).find((row) => row.id === stageId);
  if (!entry)
    return `其余机位在 scene.json 中写 "stage": {"stage_id": "${stageId}", "role": "shot", "camera": "<机位>"} 即可复用。\n`;
  const shots = entry.shots.filter((s) => s.role === 'shot').map((s) => s.scene_id);
  return shots.length > 0 ? `计划中的消费机位将自动挂载 stage/：${shots.join('、')}\n` : '';
}

export function stageOps(ctx: PluginContext): void {
  ctx.opGroup({
    path: ['stage'],
    summary: '共享舞台与多机位分镜操作',
    description: `管理持久化共享舞台（${StagesDir}/<id>/）与跨机位确定性状态交接（state-exit.json）：
主镜头在 ${StageExportPrefix}<id>/ 构建可复用舞台后调用 stage_promote() 原子登记；
用 stage_validate() 核对全片 ${StagePlanFile} 拓扑与舞台契约；
用 stage_state_extract() 从指定帧抽取确定性 state-exit.json 供下游机位承接。`,
  });

  ctx.op({
    name: 'stage_promote',
    cli: ['stage', 'promote'],
    verb: '登记共享舞台',
    summary: '将主镜头导出的共享舞台原子升级至项目 production/stages/<id>/',
    description: `把主镜头渲染器交付的 ${StageExportPrefix}<stage_id>/（含 stage.json、README.md 与入口 ESM）校验并原子复制到项目的 ${StagesDir}/<stage_id>/。
强制校验 schema: 1 契约、入口文件、无符号链接且总大小不超过 ${MaxStageBytes / 1024 / 1024} MB。
已登记同名舞台且内容不同时须传 "replace": true（替换后所有消费该舞台的机位镜头会标为 Stale）。`,
    examples: [
      'stage_promote({"scene": "scenes/scene-001", "stage_id": "lab"})',
      'stage_promote({"scene": "scenes/scene-001", "stage_id": "lab", "replace": true})',
    ],
    params: {
      scene: { type: 'string', description: '产出共享舞台的主镜头目录', required: true, positional: 0 },
      stage_id: { type: 'string', description: '舞台 ID（小写字母开头，仅含小写字母、数字与 -）', required: true },
      from: { type: 'string', description: `镜头目录内的相对源目录，缺省 ${StageExportPrefix}<stage_id>` },
      replace: { type: 'boolean', description: '已登记同名舞台且内容不同时强制替换', default: false },
    },
    run: (p, { out }) => {
      const dir = path.resolve(str(p.scene));
      const root = scene.findProjectRoot(dir);
      if (!root) throw new Error(`找不到 ${dir} 所在的项目（缺少 onset.conf）`);
      const stageId = str(p.stage_id);
      const result = promoteStage(root, dir, stageId, str(p.from), bool(p.replace));
      if (result.unchanged) {
        out.write(`共享舞台 ${stageId} 内容未变化：${result.dir}（sha256=${result.sha256.slice(0, 12)}）\n`);
      } else {
        out.write(
          `${result.replaced ? '已替换' : '已登记'}共享舞台 ${stageId}：${result.dir}（${result.files} 个文件，${result.bytes} 字节，入口 ${result.entry}）\n`,
        );
      }
      out.write(formatStageWaitHint(stageId, root));
      return { data: result };
    },
  });

  ctx.op({
    name: 'stage_validate',
    cli: ['stage', 'validate'],
    verb: '校验共享舞台契约',
    summary: '校验 production/stage-plan.json DAG 拓扑与已登记共享舞台目录契约',
    description: `检查项目的 ${StagePlanFile}（无循环依赖、主镜头与状态链合法）以及 ${StagesDir}/ 下已登记舞台的 stage.json、入口文件、README.md、无符号链接与 10 MB 体积上限。
可指定 stage_id 仅校验单个舞台；开启 strict 时要求计划中的全部舞台均已登记且全部机位名存在于 stage.json。`,
    examples: ['stage_validate()', 'stage_validate({"stage_id": "lab", "strict": true})'],
    params: {
      project_root: projectRoot,
      stage_id: { type: 'string', description: '可选：仅校验指定的舞台 ID' },
      strict: { type: 'boolean', description: '严格模式：计划中声明的舞台必须已全部登记', default: false },
    },
    run: (p, { out }) => {
      const root = fs.realpathSync(str(p.project_root));
      const onlyId = str(p.stage_id).trim();
      if (onlyId) verifyStageId(onlyId);
      const strict = bool(p.strict);
      const plan = loadStagePlan(root);

      const idsToCheck = new Set<string>();
      if (onlyId) {
        idsToCheck.add(onlyId);
      } else {
        for (const entry of plan) idsToCheck.add(entry.id);
        const stagesRoot = path.join(root, StagesDir);
        if (fs.existsSync(stagesRoot)) {
          for (const dirent of fs.readdirSync(stagesRoot, { withFileTypes: true })) {
            if (!dirent.name.startsWith('.') && dirent.isDirectory()) idsToCheck.add(dirent.name);
          }
        }
      }

      const validated: Array<{ id: string; promoted: boolean; entry?: string; cameras?: string[]; bytes?: number }> =
        [];
      for (const id of [...idsToCheck].sort()) {
        const dir = stageDir(root, id);
        if (!fs.existsSync(dir)) {
          if (strict || onlyId) throw new Error(`共享舞台 ${id} 尚未登记：${dir}`);
          validated.push({ id, promoted: false });
          continue;
        }
        const { contract, bytes } = validateStageDirectory(dir, id);
        const cameras = contract.cameras.map((c) => c.id);
        const camSet = new Set(cameras);
        const planEntry = plan.find((e) => e.id === id);
        if (planEntry) {
          for (const shot of planEntry.shots) {
            if (!camSet.has(shot.camera)) {
              throw new Error(
                `舞台 ${id} 的镜头 ${shot.scene_id} 引用了未在 stage.json 声明的机位：${shot.camera}（已声明：${cameras.join('、')}）`,
              );
            }
          }
        }
        validated.push({ id, promoted: true, entry: contract.entry, cameras, bytes });
      }

      out.write(`共享舞台校验通过：计划 ${plan.length} 个舞台，核验 ${validated.length} 项。\n`);
      return { data: { ok: true, plan_count: plan.length, stages: validated } };
    },
  });

  ctx.op({
    name: 'stage_state_extract',
    cli: ['stage', 'state-extract'],
    verb: '抽取共享舞台末帧状态',
    summary: '通过原生 CDP 管道调用 window.__onsetStage.exportState(frame) 抽取确定性 state-exit.json',
    description: `在片场自带无头浏览器中加载镜头合成并 seek 至指定帧（默认末帧），调用 window.__onsetStage.exportState(frame) 抽取相机位姿、演员变换与光照状态，校验无 NaN/越界并计算确定性 SHA-256 后写入 state-exit.json 供下游机位承接。`,
    examples: [
      'stage_state_extract({"scene": "scenes/scene-001"})',
      'stage_state_extract({"scene": "scenes/scene-001", "frame": 59, "output": "scenes/scene-001/state-exit.json"})',
    ],
    params: {
      scene: { type: 'string', description: '镜头目录（缺省为当前目录）', default: '.', positional: 0 },
      frame: { type: 'integer', description: '要抽取状态的本镜头帧号（缺省 -1 表示末帧）', default: -1 },
      output: { type: 'string', description: '输出路径（缺省为镜头目录内的 state-exit.json）' },
      entry: { type: 'string', description: '可选：指定合成入口 HTML 相对路径' },
      timeout: timeout('20s', '舞台状态抽取'),
    },
    run: async (p, { out, signal }) => {
      const dir = path.resolve(str(p.scene) || '.');
      const s = scene.load(dir);
      const { fps, widthPx, heightPx } = scene.sceneCanvas(s);
      const last = Math.max(0, goRound(s.duration_seconds * fps) - 1);
      const reqFrame = num(p.frame);
      const frame = reqFrame < 0 ? last : reqFrame;
      if (!Number.isSafeInteger(frame) || frame < 0 || frame > last) {
        throw new ParamError(`frame 必须为 0–${last} 之间的整数，收到 ${reqFrame}`);
      }
      const timeoutNs = positiveDuration(p.timeout, 'timeout');
      const effectiveSignal = withTimeoutSignal(signal, timeoutNs);
      const outFile = str(p.output).trim() ? path.resolve(str(p.output)) : stageExitStatePath(s.directory);
      const root = scene.findProjectRoot(s.directory);
      const stageSha256 = resolveSceneStageSha256(root, s.directory, s.stage ?? null);
      const state = await extractStageExitState({
        sceneDir: s.directory,
        frame,
        fps,
        widthPx,
        heightPx,
        stageId: s.stage?.stage_id,
        stageSha256,
        sceneId: s.id,
        entry: str(p.entry) || undefined,
        outputPath: outFile,
        env: process.env,
        signal: effectiveSignal,
        timeoutMs: Math.max(1000, Math.ceil(timeoutNs / 1e6)),
      });
      out.write(
        `已抽取舞台状态：f${state.frame} → ${outFile}（sha256=${state.sha256.slice(0, 12)}，耗时 ${state.extract_elapsed_ms}ms）\n`,
      );
      return { data: state };
    },
  });
}
