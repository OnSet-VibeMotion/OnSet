/** Pre-render editorial plan, vertical safe-zone, and aligned-word retiming operations. */
import fs from 'node:fs';
import path from 'node:path';
import {
  checkPlatformSafeZones,
  lintEditorialPlan,
  retimeWordAnchors,
  type SafeZonePlatform,
  SafeZonePlatforms,
} from '@onset/engine/editorial';
import { atomicWrite } from '@onset/engine/fsutil';
import { marshalIndent } from '@onset/engine/gojson';
import { num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

function readJson(file: string): unknown {
  const resolved = path.resolve(file);
  try {
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (error) {
    throw new ParamError(`无法读取 JSON ${resolved}：${error instanceof Error ? error.message : String(error)}`);
  }
}

function requireFile(value: unknown, label: string): string {
  const file = str(value).trim();
  if (!file) throw new ParamError(`${label} 不能为空`);
  return file;
}

defineOp({
  name: 'shot_plan_lint',
  cli: ['shot', 'plan-lint'],
  summary: '渲染前静态检查分镜 hook、节奏、字幕阅读速度、时间轴、转场与画幅一致性',
  description:
    '读取 shots/scenes/storyboard JSON，输出结构化 FIX（阻断）与 CONSIDER（建议）及确定性 0..100 分数；默认 pass 要求 score>=90 且没有 FIX，不启动渲染。',
  examples: ['shot_plan_lint({"plan": "production/plan.json", "min_score": 90})'],
  params: {
    plan: { type: 'string', description: '分镜/计划 JSON 路径', required: true, positional: 0 },
    min_score: { type: 'number', description: '通过所需最低分数（0..100）', default: 90 },
  },
  run: (p, { out }) => {
    const plan = requireFile(p.plan, 'plan');
    const result = lintEditorialPlan(readJson(plan), { minScore: num(p.min_score) });
    out.write(
      `分镜静态编辑检查：score=${result.score}，FIX=${result.fixCount}，CONSIDER=${result.considerCount}，pass=${result.pass}\n`,
    );
    for (const finding of result.findings) {
      out.write(
        `  [${finding.severity}] ${finding.rule}${finding.shotId ? ` (${finding.shotId})` : ''}: ${finding.message}\n`,
      );
    }
    return { data: { ...result, plan: path.resolve(plan) } };
  },
});

defineOp({
  name: 'shot_safe_zone',
  cli: ['shot', 'safe-zone'],
  summary: '检查 9:16 字幕/标题/CTA/图形是否撞上平台顶部、右侧交互栏与底部信息栏',
  description:
    '接受归一化或像素包围盒；支持 reels、shorts、tiktok、douyin、xiaohongshu 以及 all 最保守并集，返回 safeRect 和逐区域重叠。',
  examples: ['shot_safe_zone({"boxes": "production/boxes.json", "platform": "all", "width": 1080, "height": 1920})'],
  params: {
    boxes: {
      type: 'string',
      description: '包围盒 JSON 路径（数组或含 boxes/canvas 的对象）',
      required: true,
      positional: 0,
    },
    platform: { type: 'string', description: '目标平台或 all 最坏并集', default: 'all', enum: SafeZonePlatforms },
    width: { type: 'integer', description: '9:16 画布宽（像素）', default: 1080 },
    height: { type: 'integer', description: '9:16 画布高（像素）', default: 1920 },
  },
  run: (p, { out }) => {
    const boxes = requireFile(p.boxes, 'boxes');
    const result = checkPlatformSafeZones(readJson(boxes) as Parameters<typeof checkPlatformSafeZones>[0], {
      platform: str(p.platform) as SafeZonePlatform,
      width: num(p.width),
      height: num(p.height),
    });
    out.write(
      `9:16 ${result.platform} 安全区：pass=${result.pass}，重叠=${result.violations.length}，safeRect=${JSON.stringify(result.safeRect)}\n`,
    );
    for (const violation of result.violations) out.write(`  [FIX] ${violation.message}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'shot_retime',
  cli: ['shot', 'retime'],
  summary: '按新配音的词/短语/节拍锚点确定性重算镜头与 cue 起止时间',
  description:
    '读取锚点 JSON 和对齐词 JSON 或 SRT；未命中使用 fallbackSec 并明确计数，同时验证严格时间顺序、时长与重叠。可用 out 落盘完整结果。',
  examples: [
    'shot_retime({"anchors": "production/anchors.json", "words": "scenes/scene-001/words.json", "out": "production/retimed.json"})',
  ],
  params: {
    anchors: { type: 'string', description: '锚点数组 JSON 路径', required: true, positional: 0 },
    words: { type: 'string', description: '对齐词 JSON 或 SRT 路径', required: true },
    out: { type: 'string', description: '可选：完整重定时结果 JSON 输出路径' },
  },
  run: (p, { out }) => {
    const anchors = requireFile(p.anchors, 'anchors');
    const wordsFile = requireFile(p.words, 'words');
    let words: string;
    try {
      words = fs.readFileSync(path.resolve(wordsFile), 'utf8');
    } catch (error) {
      throw new ParamError(`无法读取对齐词 ${wordsFile}：${error instanceof Error ? error.message : String(error)}`);
    }
    const result = retimeWordAnchors(readJson(anchors) as Parameters<typeof retimeWordAnchors>[0], words);
    const outFile = str(p.out).trim();
    if (outFile) atomicWrite(path.resolve(outFile), `${marshalIndent(result)}\n`);
    out.write(
      `词锚点重定时：valid=${result.valid}，matched=${result.matchedCount}，fallback=${result.fallbackCount}，issues=${result.issues.length}\n`,
    );
    for (const cue of result.cues) out.write(`  ${cue.id}: ${cue.startSec}s → ${cue.endSec}s\n`);
    if (outFile) out.write(`结果：${path.resolve(outFile)}\n`);
    return { data: { ...result, ...(outFile ? { out: path.resolve(outFile) } : {}) } };
  },
});
