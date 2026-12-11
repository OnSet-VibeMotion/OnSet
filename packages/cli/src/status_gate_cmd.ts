/**
 * 纯 CLI 项目状态查看与审核关卡管理：
 * - onset status：汇总当前项目画幅、流程进度、审核关卡与关键产物状态
 * - onset gate list|confirm|reset：纯 CLI 模式下安全查看、确认与重置 production/studio/gates.json
 */
import fs from 'node:fs';
import path from 'node:path';
import * as flow from '@onset/engine/flow';
import * as preset from '@onset/engine/preset';
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import * as series from '@onset/engine/series';
import * as studio from '@onset/engine/studio';
import * as studioview from '@onset/engine/studioview';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, projectRoot, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

defineGroup({
  path: ['gate'],
  summary: '纯 CLI 审核关卡管理（列出、确认、重置 production/studio/gates.json）',
  description: `在纯命令行模式下查看、确认或重置项目的审核关卡（如 gate-storyboard、gate-pilot、gate-script）。
客户端托管会话（存在 ONSET_STUDIO_INBOX）内禁止绕过用户原话校验，必须改用 studio_confirm 或界面确认按钮。`,
});

interface GateView {
  id: string;
  label: string;
  status: 'confirmed' | 'passed' | 'changed' | 'todo';
  bound_files: string[];
  existing_files: string[];
  can_confirm: boolean;
  at?: string;
  said?: string;
}

function resolveProjectDir(raw: unknown): string {
  const dir = path.resolve(str(raw) || '.');
  if (!fs.existsSync(path.join(dir, 'onset.conf'))) {
    throw new Error(
      `${dir} 不是 onset 项目（缺少 onset.conf）；请切换到项目根目录或传 --project-root，新建项目请用 \`onset init <dir> --canvas vertical-3x4\``,
    );
  }
  return dir;
}

function collectGates(root: string, progress: studio.ProgressResponse | null): GateView[] {
  const boundMap = studio.gateFilesFor(root);
  const records = studio.readGates(root);
  const stationById = new Map<string, studio.ProgressResponse['stations'][number]>();
  const flowGateIds = new Set<string>();
  if (progress) {
    for (const st of progress.stations) {
      if (st.gate) {
        stationById.set(st.id, st);
        flowGateIds.add(st.id);
      }
    }
  }
  const ids = new Set<string>(
    flowGateIds.size > 0
      ? [...flowGateIds, ...(flow.isPilotGateEnabled(root) ? [flow.PilotGateID] : []), ...Object.keys(records)]
      : [...Object.keys(boundMap), ...Object.keys(records)],
  );
  const out: GateView[] = [];
  for (const id of [...ids].sort()) {
    const bound = boundMap[id] ?? [];
    const existing = bound.filter((rel) => fs.existsSync(path.join(root, rel)));
    const rec = records[id];
    const station = stationById.get(id);
    let status: GateView['status'] = 'todo';
    if (station) {
      // 复用 readProgress 计算出的权威状态（涵盖 approval.json 的 gate-final、grid.json 的 gate-grid 及 passed）。
      if (station.status === 'confirmed' || station.status === 'passed' || station.status === 'changed') {
        status = station.status;
      } else {
        status = 'todo';
      }
    } else if (rec) {
      status = studio.gateChanged(root, rec, id) ? 'changed' : 'confirmed';
    }
    const at = station?.at ?? rec?.at;
    const said = station?.said ?? rec?.said;
    out.push({
      id,
      label: station?.label ?? (id === flow.PilotGateID ? flow.pilotGateNode.label : id),
      status,
      bound_files: bound,
      existing_files: existing,
      can_confirm: bound.length > 0 && existing.length > 0,
      ...(at ? { at } : {}),
      ...(said ? { said } : {}),
    });
  }
  return out;
}

function resolveGateId(root: string, raw: string): string {
  const input = raw.trim();
  const files = studio.gateFilesFor(root);
  if (files[input]) return input;
  if (files[`gate-${input}`]) return `gate-${input}`;
  const available = studio.gateIDs(root);
  throw new ParamError(`没有这个审核关卡：${input}（可选：${available.join(' | ')}）`);
}

function assertNotStudioSession(action: string): void {
  if ((currentEnvironment()[studioview.ViewInboxEnv] ?? '') !== '') {
    throw new Error(
      `当前处于客户端托管会话（ONSET_STUDIO_INBOX 已设置），不能用 CLI ${action} 绕过界面确认；请改用 studio_confirm 或由用户在客户端页面点击确认按钮`,
    );
  }
}

function inspectArtifacts(root: string): Record<string, unknown> {
  const check = (rel: string) => fs.existsSync(path.join(root, rel));
  let sceneTotal = 0;
  let sceneRendered = 0;
  const scenesDir = path.join(root, 'scenes');
  if (fs.existsSync(scenesDir)) {
    try {
      const planned = schedule.plan(scenesDir);
      sceneTotal = planned.length;
      sceneRendered = planned.filter((s) => fs.existsSync(scene.outputPath(s))).length;
    } catch {
      // 镜头目录尚不完整时降级为空统计。
    }
  }
  const isStory = check('story.yaml') || check('production/story/story-bible.json');
  const isLaunch = check('launch.yaml') || check('production/launch/launch-brief.json');
  return {
    frame_md: check('frame.md'),
    ...(isStory
      ? {
          story_bible: check('production/story/story-bible.json'),
          story_outline: check('production/story/outline.json'),
        }
      : {}),
    ...(isLaunch
      ? {
          launch_brief: check('production/launch/launch-brief.json'),
          launch_storyboard: check('production/launch/storyboard.json'),
          launch_cues: check('production/launch/cues.json'),
        }
      : {}),
    script_final: check('production/script-final.md'),
    voice_wav: check('production/audio/voice.wav'),
    transcription_srt: check('transcription.srt'),
    scene_plan: check('production/scene-plan.json'),
    scenes_total: sceneTotal,
    scenes_rendered: sceneRendered,
    silent_master: check('production/silent-master.mp4'),
    candidate_mp4: check('production/audio/candidate.mp4'),
    final_mp4: check('final.mp4'),
    publish_md: check('publish.md'),
  };
}

defineOp({
  name: 'project_status',
  cli: ['status'],
  summary: '查看当前项目的画幅、制作进度、审核关卡与关键产出状态',
  description: `汇总读取项目根目录下的 onset.flow.json、frame.md、制作路线进度（readProgress）、审核关卡（production/studio/gates.json）、
专栏绑定与关键产物文件存在性，便于终端用户与外部 AI Agent 一次掌握项目全貌并决定下一步动作。`,
  examples: ['project_status({})', 'project_status({"project_root": "."})'],
  scopes: ['cli'],
  params: {
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const root = resolveProjectDir(p.project_root);
    const rec = flow.flowRecord(root);
    const canvasInfo = rec?.canvas ? preset.byID(rec.canvas) : undefined;
    const pilotCfg = flow.readPilotConfig(root);
    let progress: studio.ProgressResponse | null = null;
    let progressError = '';
    try {
      progress = studio.readProgress(root);
    } catch (err) {
      progressError = (err as Error).message;
    }
    const gates = collectGates(root, progress);
    const artifacts = inspectArtifacts(root);
    let binding: series.ProjectSeriesBinding | null = null;
    try {
      binding = series.readBinding(root);
    } catch {
      binding = null;
    }
    const stations = (progress?.stations ?? []).map((st) => ({
      id: st.id,
      label: st.label,
      step: st.step,
      gate: Boolean(st.gate),
      optional: Boolean(st.optional),
      status: st.status,
      ...(st.detail ? { detail: st.detail } : {}),
      ...(st.at ? { at: st.at } : {}),
    }));
    const currentStation = stations.find((st) => st.id === progress?.current);
    const pendingGates = gates.filter((g) => g.status !== 'confirmed' && g.status !== 'passed');
    const data = {
      project_root: root,
      flow: rec?.id ?? progress?.mode ?? '',
      canvas: rec?.canvas ?? '',
      canvas_label: canvasInfo?.label ?? '',
      pilot_gate: pilotCfg,
      series: binding ? { id: binding.series_id, name: binding.series_name, episode: binding.episode } : null,
      progress: progress
        ? {
            mode: progress.mode,
            current: progress.current,
            current_label: currentStation?.label ?? '',
            waiting_on: progress.waiting_on,
            done_count: stations.filter((s) => s.status === 'done' || s.status === 'confirmed' || s.status === 'passed')
              .length,
            total_count: stations.length,
            stations,
          }
        : null,
      ...(progressError ? { progress_error: progressError } : {}),
      gates,
      pending_gates: pendingGates.map((g) => g.id),
      artifacts,
    };

    out.write(`项目：${root}\n`);
    out.write(
      `流程：${data.flow || '（未记录）'} | 画幅：${data.canvas || '（未记录）'}${data.canvas_label ? `（${data.canvas_label}）` : ''}\n`,
    );
    if (binding)
      out.write(
        `专栏：${binding.series_name}（${binding.series_id}${binding.episode ? ` · 第 ${binding.episode} 期` : ''}）\n`,
      );
    if (pilotCfg.enabled) out.write(`单镜打样闸门：已开启（代表镜：${pilotCfg.scene || '自动第 1 镜'}）\n`);
    if (progress) {
      const curr = currentStation ? `${currentStation.label}（${currentStation.id}）` : '全部完成';
      const waitText =
        progress.waiting_on === 'user' ? '等待用户确认' : progress.waiting_on === 'ai' ? '等待继续制作' : '无';
      out.write(
        `当前进度：${curr}（${waitText}，已完成 ${data.progress!.done_count}/${data.progress!.total_count} 站）\n`,
      );
    } else if (progressError) {
      out.write(`进度解析提示：${progressError}\n`);
    }
    out.write(
      `镜头产物：${artifacts.scenes_rendered}/${artifacts.scenes_total} 已渲染 | 成片：${artifacts.final_mp4 ? 'final.mp4 已生成' : artifacts.candidate_mp4 ? 'candidate.mp4 已生成' : '未生成'}\n`,
    );
    if (gates.length > 0) {
      out.write('审核关卡：\n');
      for (const g of gates) {
        const tag =
          g.status === 'confirmed'
            ? '已确认'
            : g.status === 'passed'
              ? '已通过'
              : g.status === 'changed'
                ? '已变更需重确认'
                : '待确认';
        out.write(`  - ${g.id}（${g.label}）：${tag}${g.at ? ` @ ${g.at}` : ''}\n`);
      }
    }
    return { data };
  },
});

defineOp({
  name: 'gate_list',
  cli: ['gate', 'list'],
  summary: '列出当前项目的全部审核关卡与确认状态',
  description: `查看本项目当前流程下的全部审核关卡（含开启 pilot_gate 时的 gate-pilot），显示每关状态（confirmed / changed / todo）、绑定产物文件是否存在、确认时间与用户原话。`,
  examples: ['gate_list({})', 'gate_list({"project_root": "."})'],
  scopes: ['cli'],
  params: {
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const root = resolveProjectDir(p.project_root);
    let progress: studio.ProgressResponse | null = null;
    try {
      progress = studio.readProgress(root);
    } catch {
      progress = null;
    }
    const gates = collectGates(root, progress);
    for (const g of gates) {
      const filesNote = g.bound_files.length > 0 ? `绑定：${g.bound_files.join(', ')}` : '尚无绑定文件';
      out.write(`- ${g.id}（${g.label}）[${g.status}] ${filesNote}${g.said ? ` | said="${g.said}"` : ''}\n`);
    }
    if (gates.length === 0) out.write('当前项目没有配置审核关卡。\n');
    return { data: { project_root: root, count: gates.length, gates } };
  },
});

defineOp({
  name: 'gate_confirm',
  cli: ['gate', 'confirm'],
  summary: '在纯 CLI 模式下确认指定审核关卡并写入 production/studio/gates.json',
  description: `在纯命令行模式下安全记录指定审核关卡（如 gate-pilot、gate-storyboard、gate-script）的确认状态到 production/studio/gates.json，
并按绑定文件摘要防篡改。支持写短名（例如 pilot 自动解析为 gate-pilot）。仅在非客户端会话（无 ONSET_STUDIO_INBOX）下可用。`,
  examples: [
    'gate_confirm({"gate": "gate-pilot", "said": "代表镜效果满意，开始全量渲染"})',
    'gate_confirm({"gate": "gate-storyboard", "said": "分镜确认通过"})',
  ],
  scopes: ['cli'],
  params: {
    gate: {
      type: 'string',
      description: '关卡 ID（如 gate-pilot、gate-storyboard、gate-script，支持省略 gate- 前缀）',
      required: true,
      positional: 0,
    },
    said: { type: 'string', description: '确认说明或用户原话（会写入 gates.json 留档）' },
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    assertNotStudioSession('gate confirm');
    const root = resolveProjectDir(p.project_root);
    const id = resolveGateId(root, str(p.gate));
    const said = str(p.said).trim();
    const record = studio.recordGate(root, id, new Date(), said);
    out.write(`已确认审核关卡 ${id}（时间 ${record.at}，绑定文件 ${Object.keys(record.files).length} 个）\n`);
    return { data: { gate: id, record } };
  },
});

defineOp({
  name: 'gate_reset',
  cli: ['gate', 'reset'],
  summary: '重置一个或全部审核关卡确认记录',
  description: `从 production/studio/gates.json 移除指定关卡（传 gate 参数）或全部关卡（传 --all）的确认记录，
用于重新走确认流程或清理过期的确认状态。仅在非客户端会话（无 ONSET_STUDIO_INBOX）下可用。`,
  examples: ['gate_reset({"gate": "gate-pilot"})', 'gate_reset({"all": true})'],
  scopes: ['cli'],
  params: {
    gate: { type: 'string', description: '要重置的关卡 ID（与 --all 二选一）', positional: 0 },
    all: { type: 'boolean', description: '重置全部已确认关卡' },
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    assertNotStudioSession('gate reset');
    const root = resolveProjectDir(p.project_root);
    const target = str(p.gate).trim();
    const resetAll = bool(p.all);
    if (!resetAll && target === '') {
      throw new ParamError('请指定要重置的关卡 ID，或传 --all 重置全部关卡');
    }
    if (resetAll && target !== '') {
      throw new ParamError('指定关卡 ID 与 --all 不能同时使用');
    }
    const res = studio.resetGate(root, resetAll ? '' : target);
    if (res.removed.length === 0) out.write('没有需要重置的已确认关卡记录。\n');
    else out.write(`已重置审核关卡：${res.removed.join('、')}\n`);
    return { data: { removed: res.removed } };
  },
});
