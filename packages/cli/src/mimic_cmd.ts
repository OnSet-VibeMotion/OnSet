/** CLI-only local video reverse engineering and clean-room OnSet style compiler. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mimic from '@onset/engine/mimic';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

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
