/**
 * Unified CLI & MCP operations for structured Visual Shot Design (`onset shot ...`):
 *   - shot recommend <scene-id>
 *   - shot brainstorm <scene-id> [--apply 1|2|3]
 *   - shot design <scene-id> [--pattern ... --fx ... --subject ... --camera ... --mood ...]
 *   - shot show [scene-id]
 *   - shot clear <scene-id>
 *   - shot preview <scene-id> [--out <file.html>]
 *
 * Kept outside CompactCoreOps (+0 B eager compact MCP schema budget) and discovered via tool_search.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '@onset/engine/fsutil';
import * as shotdesign from '@onset/engine/shotdesign';
import { defineGroup } from './ops/cli';
import './shot_editorial_cmd';
import { bool, num, projectRoot, str, strs } from './ops/common';
import { defineOp, ParamError } from './ops/op';
import {
  executeShotHalfResPreview,
  parseBlockFlag,
  parseBoxFlag,
  parseOptionalRatio,
  ratioChoices,
  resolvePreviewOutPath,
} from './shot_cmd_parse';

defineGroup({
  path: ['shot'],
  summary: '结构化视觉镜头设计：按文案智能推荐招式、生成 3 套差异方案、配置运镜/节奏/布局与 0-Token 动态骨架预览',
  description: `用结构化镜头视觉契约（production/shot-designs.json）替代从零手写画面描述：
结合 67 种确定性镜头模式与 10 种离线特效组件，自动推荐匹配方案、生成 3 套差异化构思、映射 Disney 12 动效参数，
并自动注入镜头渲染提示词与 0-Token 离线动态预览。`,
});

function resolveRoot(p: Record<string, unknown>): string {
  const raw = str(p.project_root).trim();
  return raw ? path.resolve(raw) : process.cwd();
}

function wrapValidation<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof shotdesign.ShotDesignValidationError) throw new ParamError(err.message);
    throw err;
  }
}

defineOp({
  name: 'shot_recommend',
  cli: ['shot', 'recommend'],
  summary: '按镜头口播或查询词智能推荐匹配的镜头模式与离线特效（带 ASCII 构图草图）',
  description: `读取指定镜头在分镜计划或 scene.json 中的口播与画面概要，结合 67 种确定性镜头模式与 10 种离线特效组件打分排序，
返回推荐理由、预设运镜/节奏/布局与 ASCII 空间草图。`,
  examples: [
    'shot_recommend({"scene_id": "scene-001"})',
    'shot_recommend({"scene_id": "scene-002", "query": "终端命令行对比", "top": 5, "ratio": "16:9"})',
  ],
  params: {
    scene_id: { type: 'string', description: '镜头 ID（如 scene-001）', required: true, positional: 0 },
    query: { type: 'string', description: '可选额外视觉意图关键词（补充或覆盖口播语义）' },
    top: { type: 'integer', description: '返回推荐条数（1–20）', default: 5 },
    ratio: { type: 'string', description: '画幅比例（16:9 | 9:16 | 1:1 | 3:4）', enum: ratioChoices },
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const root = resolveRoot(p);
    const sceneId = wrapValidation(() => shotdesign.validateSceneId(str(p.scene_id)));
    const top = num(p.top);
    if (top < 1 || top > 20) throw new ParamError('top 必须在 1 到 20 之间');
    const ratio = parseOptionalRatio(str(p.ratio));
    const query = str(p.query).trim() || undefined;

    const { context, recommendations } = shotdesign.recommendShotDesigns(root, sceneId, { top, ratio, query });
    out.write(`镜头 ${sceneId}（${context.ratio}）智能视觉推荐（共 ${recommendations.length} 项）：\n`);
    if (context.narration) out.write(`口播/摘要：${context.narration.slice(0, 120)}\n`);
    for (let i = 0; i < recommendations.length; i++) {
      const r = recommendations[i]!;
      const tag = r.kind === 'fx' ? `FX:${r.fxComponent}` : `PATTERN:${r.patternId}`;
      out.write(`\n[${i + 1}] ${r.title.zh} / ${r.title.en} (${tag}, score=${r.score})\n`);
      out.write(`    理由：${r.rationale.zh}\n`);
      for (const line of r.asciiPreview.split('\n')) out.write(`    ${line}\n`);
      out.write(`    应用：${r.cliCommand}\n`);
    }
    return {
      data: {
        scene_id: sceneId,
        ratio: context.ratio,
        narration: context.narration,
        query_used: context.combinedQuery,
        count: recommendations.length,
        recommendations,
      },
    };
  },
});

defineOp({
  name: 'shot_brainstorm',
  cli: ['shot', 'brainstorm'],
  summary: '为镜头确定性生成 3 套差异化视觉构思方案，支持 --apply 直接落盘应用',
  description: `一次给出 3 套互补的视觉方向（1 直观聚焦 / 2 结构对比图解 / 3 电影感离线特效隐喻），每套含完整构图与 ASCII 草图。
传入 apply=1|2|3 可直接将所选方案写入 production/shot-designs.json。`,
  examples: [
    'shot_brainstorm({"scene_id": "scene-001"})',
    'shot_brainstorm({"scene_id": "scene-001", "apply": 1, "ratio": "16:9"})',
  ],
  params: {
    scene_id: { type: 'string', description: '镜头 ID（如 scene-001）', required: true, positional: 0 },
    apply: { type: 'integer', description: '直接应用第几套方案（1 | 2 | 3；0 表示只查看不保存）', default: 0 },
    query: { type: 'string', description: '可选额外视觉意图提示' },
    ratio: { type: 'string', description: '画幅比例（16:9 | 9:16 | 1:1 | 3:4）', enum: ratioChoices },
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const root = resolveRoot(p);
    const sceneId = wrapValidation(() => shotdesign.validateSceneId(str(p.scene_id)));
    const apply = num(p.apply);
    if (apply !== 0 && apply !== 1 && apply !== 2 && apply !== 3) {
      throw new ParamError(`apply 只能是 1、2 或 3（收到 ${apply}）`);
    }
    const ratio = parseOptionalRatio(str(p.ratio));
    const query = str(p.query).trim() || undefined;
    const res = shotdesign.brainstormShotDesigns(root, sceneId, { ratio, query });

    out.write(`镜头 ${sceneId}（${res.ratio}）3 套差异化视觉构思：\n`);
    for (const opt of res.options) {
      out.write(`\n[${opt.index}] ${opt.label.zh}\n`);
      out.write(`    视角：${opt.angle.zh}\n`);
      out.write(`    说明：${opt.rationale.zh}\n`);
      for (const line of opt.asciiPreview.split('\n')) out.write(`    ${line}\n`);
      out.write(`    命令：${opt.cliCommand}\n`);
    }

    let appliedDesign: shotdesign.ShotDesign | null = null;
    if (apply >= 1 && apply <= 3) {
      const picked = res.options[apply - 1]!;
      appliedDesign = wrapValidation(() => shotdesign.writeSceneShotDesign(root, picked.design));
      out.write(`\n已将方向 ${apply} 保存到 ${shotdesign.ShotDesignsRelPath}（sceneId=${sceneId}）。\n`);
    }

    return {
      data: {
        scene_id: sceneId,
        ratio: res.ratio,
        narration: res.narration,
        options: res.options,
        applied: appliedDesign,
      },
    };
  },
});

defineOp({
  name: 'shot_design',
  cli: ['shot', 'design'],
  summary: '为镜头配置或更新结构化视觉设计（模式、特效、主角、运镜、节奏、字量、布局块与聚焦框）',
  description: `校验全部枚举与坐标参数后合并写入 production/shot-designs.json，并输出编译后的 Disney 12 动效参数与渲染契约摘要。
缺省在已有设计上增量更新；传入 replace=true 可完全覆盖旧配置。`,
  examples: [
    'shot_design({"scene_id": "scene-001", "pattern": "ui-command-palette", "camera": "focus-zoom", "mood": "crisp-explainer"})',
    'shot_design({"scene_id": "scene-002", "fx": "dolly-zoom-3d", "subject": "scene-3d", "camera": "dolly-zoom", "density": "minimal"})',
  ],
  params: {
    scene_id: { type: 'string', description: '镜头 ID（如 scene-001）', required: true, positional: 0 },
    pattern: { type: 'string', description: '镜头模式 ID（来自 67 种 shotpatterns）' },
    fx: { type: 'string', description: '离线视觉特效组件 ID', enum: shotdesign.SHOWCASE_FX_IDS },
    subject: { type: 'string', description: '画面主角形态', enum: shotdesign.SHOT_SUBJECTS },
    camera: { type: 'string', description: '运镜方式', enum: shotdesign.CAMERA_MOVES },
    mood: { type: 'string', description: '节奏与情绪（映射 Disney 12 参数）', enum: shotdesign.PACING_MOODS },
    density: { type: 'string', description: '画面字量密度', enum: shotdesign.TEXT_DENSITIES },
    transition: { type: 'string', description: '入场转场手法', enum: shotdesign.TRANSITIONS_IN },
    block: {
      type: 'strings',
      description: '布局块列表，格式 "<role>:<preset|x,y,w,h>[:label]"（可重复传入）',
    },
    focus_start: { type: 'string', description: '相机起始聚焦框 "x,y,w,h"（0..1）' },
    focus_end: { type: 'string', description: '相机终点聚焦框 "x,y,w,h"（0..1）' },
    ref: { type: 'strings', description: '项目内参考素材相对路径（可重复传入，拒绝越界路径）' },
    sketch: {
      type: 'string',
      description: '项目内手绘构图草图 PNG 相对路径（校验 PNG 魔数与 <=2MB 后安全复制到 production/shot-sketches/）',
    },
    note: { type: 'string', description: '简短补充说明（最多 600 字）' },
    replace: { type: 'boolean', description: '完全覆盖该镜头既有设计而非增量合并', default: false },
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const root = resolveRoot(p);
    const sceneId = wrapValidation(() => shotdesign.validateSceneId(str(p.scene_id)));
    const existing = bool(p.replace) ? null : shotdesign.readSceneShotDesign(root, sceneId);
    const draft: shotdesign.ShotDesign = existing ? { ...existing, sceneId } : { sceneId };

    const pattern = str(p.pattern).trim();
    const fx = str(p.fx).trim();
    const subject = str(p.subject).trim();
    const camera = str(p.camera).trim();
    const mood = str(p.mood).trim();
    const density = str(p.density).trim();
    const transition = str(p.transition).trim();
    const blocksRaw = strs(p.block);
    const focusStartRaw = str(p.focus_start).trim();
    const focusEndRaw = str(p.focus_end).trim();
    const refsRaw = strs(p.ref);
    const sketchRaw = str(p.sketch).trim();
    const note = str(p.note).trim();

    if (pattern) draft.patternId = pattern;
    if (fx) draft.fxComponent = fx as shotdesign.ShowcaseFxId;
    if (subject) draft.subject = subject as shotdesign.ShotSubject;
    if (camera) draft.cameraMove = camera as shotdesign.CameraMove;
    if (mood) draft.pacingMood = mood as shotdesign.PacingMood;
    if (density) draft.textDensity = density as shotdesign.TextDensity;
    if (transition) draft.transitionIn = transition as shotdesign.TransitionIn;
    if (blocksRaw.length > 0) draft.layoutBlocks = blocksRaw.map((b, i) => parseBlockFlag(b, i));
    if (focusStartRaw) draft.focusStart = parseBoxFlag(focusStartRaw, 'focus_start');
    if (focusEndRaw) draft.focusEnd = parseBoxFlag(focusEndRaw, 'focus_end');
    if (refsRaw.length > 0) draft.referenceAssets = refsRaw;
    if (note) draft.notes = note;

    const saved = wrapValidation(() =>
      sketchRaw
        ? shotdesign.writeSceneShotDesignWithSketch(root, draft, sketchRaw)
        : shotdesign.writeSceneShotDesign(root, draft),
    );
    const motion = shotdesign.mapShotDesignMotion(saved);
    const promptSection = shotdesign.formatShotDesignForPrompt(saved);
    const ascii = shotdesign.renderAsciiWireframe(saved);

    out.write(`已保存镜头 ${sceneId} 视觉设计 -> ${shotdesign.ShotDesignsRelPath}\n`);
    out.write(`${ascii}\n`);
    out.write(`${promptSection}\n`);

    return {
      data: {
        file: shotdesign.ShotDesignsRelPath,
        design: saved,
        motion,
        prompt_section: promptSection,
        ascii_preview: ascii,
      },
    };
  },
});

defineOp({
  name: 'shot_show',
  cli: ['shot', 'show'],
  summary: '查看单个或全部镜头的已保存结构化视觉设计',
  description: `传入 scene_id 查看单个镜头的详细视觉设计、Disney 12 参数与渲染契约；省略 scene_id 列出项目内全部已配置的镜头设计。`,
  examples: ['shot_show({})', 'shot_show({"scene_id": "scene-001"})'],
  params: {
    scene_id: { type: 'string', description: '可选镜头 ID；留空列出全部', positional: 0 },
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const root = resolveRoot(p);
    const rawId = str(p.scene_id).trim();
    if (rawId) {
      const sceneId = wrapValidation(() => shotdesign.validateSceneId(rawId));
      const design = shotdesign.readSceneShotDesign(root, sceneId);
      if (!design) {
        out.write(`镜头 ${sceneId} 尚未配置自定义视觉设计（当前由 AI 自动规划）。\n`);
        return { data: { scene_id: sceneId, design: null } };
      }
      const motion = shotdesign.mapShotDesignMotion(design);
      const promptSection = shotdesign.formatShotDesignForPrompt(design);
      const ascii = shotdesign.renderAsciiWireframe(design);
      out.write(`${ascii}\n${promptSection}\n`);
      return { data: { scene_id: sceneId, design, motion, prompt_section: promptSection, ascii_preview: ascii } };
    }

    const store = wrapValidation(() => shotdesign.readShotDesigns(root));
    const list = Object.values(store.scenes);
    if (list.length === 0) {
      out.write(`当前项目尚未配置任何镜头视觉设计（${shotdesign.ShotDesignsRelPath} 为空）。\n`);
    } else {
      out.write(`已配置 ${list.length} 个镜头的视觉设计（${shotdesign.ShotDesignsRelPath}）：\n`);
      for (const d of list) {
        const parts = [d.patternId, d.fxComponent, d.subject, d.cameraMove, d.pacingMood].filter(Boolean).join(' · ');
        out.write(`- ${d.sceneId}: ${parts || 'custom'}\n`);
      }
    }
    return { data: { file: shotdesign.ShotDesignsRelPath, count: list.length, scenes: store.scenes } };
  },
});

defineOp({
  name: 'shot_clear',
  cli: ['shot', 'clear'],
  summary: '清除指定镜头的自定义视觉设计，恢复为 AI 自动规划',
  description: `从 production/shot-designs.json 移除指定镜头的视觉设计记录，不影响 scene-plan.json 或镜头源码。`,
  examples: ['shot_clear({"scene_id": "scene-001"})'],
  params: {
    scene_id: { type: 'string', description: '镜头 ID（如 scene-001）', required: true, positional: 0 },
    project_root: projectRoot,
  },
  run: (p, { out }) => {
    const root = resolveRoot(p);
    const sceneId = wrapValidation(() => shotdesign.validateSceneId(str(p.scene_id)));
    wrapValidation(() => shotdesign.deleteSceneSketch(root, sceneId));
    const res = wrapValidation(() => shotdesign.clearSceneShotDesign(root, sceneId));
    out.write(
      res.removed
        ? `已清除镜头 ${sceneId} 的自定义视觉设计，恢复 AI 自动规划。\n`
        : `镜头 ${sceneId} 本来就没有自定义视觉设计。\n`,
    );
    return { data: { scene_id: sceneId, removed: res.removed } };
  },
});

defineOp({
  name: 'shot_preview',
  cli: ['shot', 'preview'],
  summary: '生成 0-Token 离线 HTML 动态骨架预览，或加 --render 执行半分辨率 ultrafast 实拍试渲',
  description: `缺省为指定镜头生成独立离线 HTML/SVG/CSS 动态骨架预览文件，直观呈现布局块、运镜轨迹、聚焦框与 Disney 12 动效节奏。
传入 render=true（--render）且镜头已生成 index.html 时，直接执行隔离的半清 ultrafast 快速试渲（不覆盖正式高清产物）。`,
  examples: [
    'shot_preview({"scene_id": "scene-001"})',
    'shot_preview({"scene_id": "scene-001", "out": "production/preview-01.html", "ratio": "16:9"})',
    'shot_preview({"scene_id": "scene-001", "render": true})',
  ],
  params: {
    scene_id: { type: 'string', description: '镜头 ID（如 scene-001）', required: true, positional: 0 },
    out: { type: 'string', description: '输出 HTML 文件路径（默认 production/shot-previews/<scene_id>.html）' },
    ratio: { type: 'string', description: '画幅比例（16:9 | 9:16 | 1:1 | 3:4）', enum: ratioChoices },
    render: {
      type: 'boolean',
      description: '当镜头已有 index.html 时执行隔离半清 ultrafast 实拍试渲（--preview 管道，不覆盖正式产物）',
      default: false,
    },
    project_root: projectRoot,
  },
  run: async (p, { out, signal, unsafe }) => {
    const root = resolveRoot(p);
    const sceneId = wrapValidation(() => shotdesign.validateSceneId(str(p.scene_id)));
    if (bool(p.render)) {
      const data = await executeShotHalfResPreview(root, sceneId, unsafe, out, signal);
      return { data };
    }
    const ratio = parseOptionalRatio(str(p.ratio));
    const ctx = shotdesign.readSceneVisualContext(root, sceneId, ratio);
    const saved = shotdesign.readSceneShotDesign(root, sceneId);
    const design = saved ??
      shotdesign.recommendShotDesigns(root, sceneId, { top: 1, ratio: ctx.ratio }).recommendations[0]
        ?.suggestedDesign ?? {
        sceneId,
        subject: 'hero-callout',
        cameraMove: 'push-in',
        pacingMood: 'crisp-explainer',
      };

    const html = shotdesign.renderShotPreviewHtml(design, {
      ratio: ctx.ratio,
      title: `Shot Preview · ${sceneId}`,
      narration: ctx.narration,
    });
    const outFile = resolvePreviewOutPath(root, sceneId, str(p.out));
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    atomicWrite(outFile, html, 0o644);
    out.write(
      `已生成 0-Token 离线动态骨架预览：${outFile}（${ctx.ratio}，${saved ? '使用已保存设计' : '使用智能推荐草稿'}）\n`,
    );
    return {
      data: {
        scene_id: sceneId,
        out: outFile,
        ratio: ctx.ratio,
        from_saved: Boolean(saved),
        bytes: Buffer.byteLength(html),
      },
    };
  },
});
