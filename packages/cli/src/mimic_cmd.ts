/** CLI-only local video reverse engineering and clean-room OnSet style compiler. */
import './mimic_clip2rig_cmd';
import './mimic_stage3d_cmd';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mimic from '@onset/engine/mimic';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, num, str } from './ops/common';
import { defineOp, isParamProvided, type OpContext, type OpResult, ParamError, type ParamValues } from './ops/op';

defineGroup({
  path: ['mimic'],
  summary: '本地视频逆向与净室整片风格提取',
  description:
    '只使用本机 Node 与 FFmpeg/FFprobe，从参考视频测量镜头、色板、运动、布局、转场和音频能量。probe 保留外部分析产物；extract-style 只编译设计 token 和净化后的 Style DNA，生成真实可加载的 OnSet 用户风格插件，不复制源视频或分析帧。',
});

function sensitivity(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new ParamError('--sensitivity 必须在 0..1 之间');
  return value;
}

function maxShots(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new ParamError('--max-shots 必须是 1..100 的整数');
  return value;
}

function notesFrom(params: Record<string, unknown>): string {
  const inline = str(params.notes);
  const file = str(params.notes_file).trim();
  if (!file) return inline;
  const resolved = fs.realpathSync(path.resolve(file));
  if (!fs.statSync(resolved).isFile()) throw new ParamError('--notes-file 必须是文件');
  const body = fs.readFileSync(resolved, 'utf8');
  if (Buffer.byteLength(body) > 65536) throw new ParamError('--notes-file 不能超过 64 KiB');
  return [inline, body].filter((part) => part.trim() !== '').join('\n\n');
}

const probeParams = {
  video: { type: 'string' as const, description: '要本地逆向分析的视频文件', required: true, positional: 0 },
  out: { type: 'string' as const, description: '分析产物目录（默认 <video>.mimic）' },
  max_shots: { type: 'integer' as const, description: '生成关键帧/轨迹/切缝图的最大镜头数（1..100）', default: 24 },
  sensitivity: { type: 'number' as const, description: '切镜灵敏度 0..1；越高越容易捕获 punch-in', default: 0.45 },
};

defineOp({
  name: 'mimic_probe',
  cli: ['mimic', 'probe'],
  summary: '100% 本地 Node + FFmpeg 视频逆向：Style DNA、VIDEO.md、运动轨迹与切缝图',
  description:
    '确定性检测硬切与同场景 jump cut / punch-in，提取 OKLab 色板、镜头节奏、运动方向、转场、字幕带与音频能量。所有时间戳来自整数帧号；不调用云端模型，不复制源视频。',
  examples: ['mimic_probe({"video":"reference.mp4","out":"reference-mimic","max_shots":24})'],
  scopes: ['cli'],
  params: probeParams,
  run: async (p, { out, signal }) => {
    const result = await mimic.probeVideo(str(p.video), {
      outDir: str(p.out) || undefined,
      maxShots: maxShots(num(p.max_shots)),
      sensitivity: sensitivity(num(p.sensitivity)),
      env: currentEnvironment(),
      signal,
    });
    out.write(
      `Style DNA：${result.styleDNAPath}\nVIDEO.md：${result.videoMDPath}\n检测到 ${result.dna.cadence.shotCount} 个镜头；source_assets_copied=false\n`,
    );
    return { data: result };
  },
});

defineOp({
  name: 'mimic_extract_style',
  cli: ['mimic', 'extract-style'],
  summary: '把视频或 probe 目录编译成真实可加载的 OnSet 用户整片风格插件',
  description:
    '生成 onset-station.json + film_styles 风格库（STYLE.md/SKILL.md/tokens.css/motion-presets.js/template.html/净化 style-dna.json）。--install 写入 OnSet 用户站注册表并立即验证加载；只提取设计 token，不复制任何帧、标识、人脸、水印或媒体。',
  examples: [
    'mimic_extract_style({"input":"reference.mp4","name":"clean-tech","install":true})',
    'mimic_extract_style({"input":"reference-mimic","name":"clean-tech","out":"./clean-tech-plugin"})',
  ],
  scopes: ['cli'],
  params: {
    input: { type: 'string', description: '视频文件或含 style-dna.json 的 probe 目录', required: true, positional: 0 },
    name: { type: 'string', description: '风格 slug（1–32 位小写字母/数字/连字符）', required: true },
    title: { type: 'string', description: '风格显示名称' },
    notes: { type: 'string', description: '可选人类/VLM 设计说明' },
    notes_file: { type: 'string', description: '可选设计说明文本文件（≤64 KiB）' },
    out: { type: 'string', description: '插件输出目录；缺省为 probe/compiled/<id> 或用户插件目录' },
    install: { type: 'boolean', description: '安装到 OnSet 用户站注册表并验证真实加载', default: false },
    plugins_dir: { type: 'string', description: '覆盖 OnSet 用户站目录（隔离测试用）' },
    max_shots: probeParams.max_shots,
    sensitivity: probeParams.sensitivity,
  },
  run: async (p, { out, signal }) => {
    const input = fs.realpathSync(path.resolve(str(p.input)));
    const install = bool(p.install);
    const common = {
      name: mimic.validateStyleSlug(str(p.name)),
      title: str(p.title) || undefined,
      notes: notesFrom(p),
      outDir: str(p.out) || undefined,
      install,
      pluginsDir: str(p.plugins_dir) || undefined,
      env: currentEnvironment(),
    };
    if (fs.statSync(input).isDirectory()) {
      const result = mimic.compileStyle({ probeDir: input, ...common });
      out.write(`已编译并验证风格 ${result.styleKey}：${result.pluginDir}${install ? '（已安装）' : ''}\n`);
      return { data: result };
    }
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-mimic-extract-'));
    try {
      const probe = await mimic.probeVideo(input, {
        outDir: temporary,
        maxShots: maxShots(num(p.max_shots)),
        sensitivity: sensitivity(num(p.sensitivity)),
        env: currentEnvironment(),
        signal,
      });
      let outDir = common.outDir;
      if (!outDir && !install) {
        const outputRoot = `${input}.mimic`;
        mimic.prepareProbeOutput(input, outputRoot);
        outDir = path.join(outputRoot, 'compiled', `mimic-${common.name}`);
      }
      const result = mimic.compileStyle({ probeDir: probe.outDir, ...common, outDir });
      out.write(`已逆向并编译风格 ${result.styleKey}：${result.pluginDir}${install ? '（已安装）' : ''}\n`);
      return { data: result };
    } finally {
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  },
});

defineOp({
  name: 'mimic_inspect',
  cli: ['mimic', 'inspect'],
  summary: '读取并校验 probe 目录里的 style-dna.json',
  description:
    '按 Style DNA schema 1 逐字段校验 probe 产物，拒绝不安全颜色、easing、分析图路径与不连续镜头时间轴；结构化输出只保留公开 schema 字段。',
  examples: ['mimic_inspect({"probe_dir":"reference-mimic"})'],
  scopes: ['cli'],
  params: { probe_dir: { type: 'string', description: '含 style-dna.json 的目录', required: true, positional: 0 } },
  run: (p, { out }) => {
    const dna = mimic.readStyleDNA(str(p.probe_dir));
    out.write(`${dna.source.filename}：${dna.cadence.shotCount} 镜头，${dna.palette.mood}，${dna.cadence.pacing}\n`);
    return { data: dna };
  },
});

defineOp({
  name: 'mimic_list',
  cli: ['mimic', 'list'],
  summary: '列出 OnSet 真实用户站注册表中由 mimic 编译的整片风格',
  description:
    '通过 OnSet 用户站与 film-style 来源加载器枚举已安装的 mimic 风格，返回可传给 film-style use 的完整来源/目录名；可用 --plugins-dir 指定隔离的用户站目录。',
  examples: ['mimic_list({})'],
  scopes: ['cli'],
  params: { plugins_dir: { type: 'string', description: '覆盖 OnSet 用户站目录' } },
  run: (p, { out }) => {
    const styles = mimic.listMimicStyles({ pluginsDir: str(p.plugins_dir) || undefined, env: currentEnvironment() });
    for (const style of styles) out.write(`${style.styleKey}\t${style.title}\t${style.pluginDir}\n`);
    if (styles.length === 0) out.write('没有已安装的 mimic 风格\n');
    return { data: { styles, count: styles.length } };
  },
});

function modeOf(value: string): mimic.MimicMode {
  if (value !== 'clone' && value !== 'remix') throw new ParamError('--mode 必须是 clone 或 remix');
  return value;
}

function brandKitFrom(p: ParamValues): mimic.MimicBrandKit | undefined {
  const kit = {
    primary: str(p.brand_primary) || undefined,
    accent: str(p.brand_accent) || undefined,
    background: str(p.brand_bg) || undefined,
    ink: str(p.brand_ink) || undefined,
    brandName: str(p.brand_name) || undefined,
    font: str(p.brand_font) || undefined,
  };
  return Object.values(kit).some((value) => value !== undefined) ? kit : undefined;
}

const brandParams = {
  brand_primary: { type: 'string' as const, description: 'Brand Kit 主色 #rrggbb' },
  brand_accent: { type: 'string' as const, description: 'Brand Kit 强调色 #rrggbb' },
  brand_bg: { type: 'string' as const, description: 'Brand Kit 背景色 #rrggbb' },
  brand_ink: { type: 'string' as const, description: 'Brand Kit 文字色 #rrggbb（低对比会自动修正）' },
  brand_name: { type: 'string' as const, description: 'Brand Kit 品牌名' },
  brand_font: { type: 'string' as const, description: 'Brand Kit 本地字体 token' },
};

const diffParams = {
  reference: {
    type: 'string' as const,
    description: '参考视频或含 style-dna.json 的 probe 目录',
    required: true,
    positional: 0,
  },
  candidate: { type: 'string' as const, description: '候选渲染 MP4', required: true, positional: 1 },
  mode: {
    type: 'string' as const,
    description: 'clone 做 1:1 重建门禁；remix 只检查风格保真',
    enum: ['clone', 'remix'],
    default: 'clone',
  },
  min_score: { type: 'number' as const, description: '通过分数 0..100（clone 默认 75，remix 默认 70）' },
  out: { type: 'string' as const, description: '可选报告目录，写 mimic-diff.json 与可用时的对照条' },
  strict: { type: 'boolean' as const, description: '未通过门禁时以非零状态退出', default: false },
  ...brandParams,
  sensitivity: probeParams.sensitivity,
};

async function runDiff(p: ParamValues, { out, signal }: OpContext): Promise<OpResult> {
  const result = await mimic.mimicDiff(str(p.reference), str(p.candidate), {
    mode: modeOf(str(p.mode)),
    minScore: isParamProvided(p, 'min_score') ? num(p.min_score) : undefined,
    brandKit: brandKitFrom(p),
    outDir: str(p.out) || undefined,
    sensitivity: sensitivity(num(p.sensitivity)),
    env: currentEnvironment(),
    signal,
  });
  const report = result.report;
  out.write(
    `mimic ${report.mode} diff：${report.overallScore}/100（门槛 ${report.minScore}），${report.passed ? '通过' : '未通过'}\n`,
  );
  if (result.reportPath) out.write(`报告：${result.reportPath}\n`);
  if (result.stripPath) out.write(`对照条：${result.stripPath}\n`);
  if (bool(p.strict) && !report.passed) {
    const diagnostics = (report.shots ?? [])
      .filter((shot) => shot.verdict !== 'pass')
      .map((shot) => `shot ${shot.index + 1}: ${shot.reasons.join(',')}`)
      .join('; ');
    const gates = report.deliveryGates?.failures.join(',');
    throw new ParamError(
      `mimic diff 未通过：得分 ${report.overallScore}，门槛 ${report.minScore}，或存在 repair 镜头/交付规格差异${gates ? `；gates: ${gates}` : ''}${diagnostics ? `；${diagnostics}` : ''}`,
    );
  }
  return { data: report };
}

defineOp({
  name: 'mimic_clone',
  cli: ['mimic', 'clone'],
  summary: '生成 1:1 净室克隆或 SRT 单词锚点 remix 制作蓝图',
  description:
    '从参考视频、probe 目录或 style-dna.json 生成 schema 校验的 clone-plan.json 与 CLONE.md。clone 保留镜头时间轴；remix 可把切点锚到 voice.srt cue/单词区间并应用安全 Brand Kit。只输出设计指令与 scene 元数据，不复制源帧、标识、人脸或媒体。',
  examples: [
    'mimic_clone({"input":"reference.mp4","mode":"clone","out":"clone-blueprint"})',
    'mimic_clone({"input":"reference-mimic","mode":"remix","script":"script.md","srt":"voice.srt","brand_primary":"#246bfe","out":"remix-blueprint"})',
  ],
  scopes: ['cli'],
  params: {
    input: { type: 'string', description: '参考视频、probe 目录或 style-dna.json', required: true, positional: 0 },
    mode: { type: 'string', description: 'clone 或 remix', enum: ['clone', 'remix'], default: 'clone' },
    script: { type: 'string', description: 'remix 新文稿文件' },
    srt: { type: 'string', description: 'remix voice.srt；按 cue/单词锚定切点与强调' },
    ...brandParams,
    out: { type: 'string', description: '蓝图输出目录（默认 <input>.clone）' },
    max_shots: probeParams.max_shots,
    sensitivity: probeParams.sensitivity,
  },
  run: async (p, { out, signal }) => {
    const result = await mimic.createClonePlan(str(p.input), {
      mode: modeOf(str(p.mode)),
      scriptFile: str(p.script) || undefined,
      srtPath: str(p.srt) || undefined,
      brandKit: brandKitFrom(p),
      outDir: str(p.out) || undefined,
      maxShots: maxShots(num(p.max_shots)),
      sensitivity: sensitivity(num(p.sensitivity)),
      env: currentEnvironment(),
      signal,
    });
    out.write(
      `蓝图：${result.clonePlanPath}\nCLONE.md：${result.cloneMDPath}\n${result.plan.shots.length} 镜头；source_assets_copied=false\n`,
    );
    return { data: result };
  },
});

defineOp({
  name: 'mimic_diff',
  cli: ['mimic', 'diff'],
  summary: '本地帧级 1:1 相似度或新主题风格保真 QA 门禁',
  description:
    'clone 对时长、切点、对齐 RGB MAD、OKLab 色板和节奏打分并给逐镜头 repair 原因；remix 不比较新主题像素，只检查色板、明暗、节奏、运动能量分布和接缝黑帧。--out 写报告与对照条，--strict 未通过时退出非零。',
  examples: ['mimic_diff({"reference":"reference.mp4","candidate":"candidate.mp4","mode":"clone","strict":true})'],
  scopes: ['cli'],
  params: diffParams,
  run: runDiff,
});

/** Called by review_cmd after the parent review operation, so CLI mounting never creates a shadow group. */
export function registerReviewMimicDiffAlias(): void {
  defineOp({
    name: 'review_mimic_diff',
    cli: ['review', 'mimic-diff'],
    summary: 'mimic diff 的 review QA 工作流别名',
    description: '与 mimic diff 完全相同的本地净室帧级相似度/风格保真门禁；参数与报告格式一致。',
    examples: [
      'review_mimic_diff({"reference":"reference-mimic","candidate":"candidate.mp4","mode":"remix","strict":true})',
    ],
    scopes: ['cli'],
    params: diffParams,
    run: runDiff,
  });
}
