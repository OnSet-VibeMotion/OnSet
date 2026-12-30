/**
 * 发音词典参数解析与合成后轻量级 ASR 专有名词抽查 CLI 命令（scopes: ['cli']，+0 B 紧凑 MCP 增量）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '@onset/engine/fsutil';
import { marshalIndent } from '@onset/engine/gojson';
import * as voice from '@onset/engine/voice';
import { ExitError } from './cobra';
import { bool, projectRoot, str, strs } from './ops/common';
import { defineOp, ParamError } from './ops/op';

export type ProjectFileResolver = (root: string, value: string) => string;

/** 分离 MiniMax 内联「原词/读法」与发音词典 JSON 路径，未显式传 JSON 时自动发现根目录 pronunciation.json。 */
export function resolvePronunciationInputs(
  root: string,
  rawValues: readonly string[],
  projectFileFn: ProjectFileResolver,
): { dictionary: voice.PronunciationDictionary | null; inlineRules: string[] } {
  const inlineRules: string[] = [];
  const dictPaths: string[] = [];
  for (const raw of rawValues) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.toLowerCase().endsWith('.json')) dictPaths.push(trimmed);
    else inlineRules.push(trimmed);
  }
  if (dictPaths.length > 1) {
    throw new ParamError('一次只能指定一个发音词典 JSON 文件');
  }
  const explicitFile = dictPaths.length === 1 ? projectFileFn(root, dictPaths[0]) : undefined;
  const dictionary = voice.discoverPronunciationDictionary(root, explicitFile);
  return { dictionary, inlineRules };
}

export interface PostSynthesisVerifyResult {
  skipped?: boolean;
  reason?: string;
  source?: string;
  report?: voice.PronunciationVerifyReport;
}

/** 合成完成后的可选 ASR 抽查：优先使用显式 asr，其次 synthesis.alignment，最后项目已有 align.json。 */
export function runPostSynthesisAsrVerify(
  root: string,
  result: voice.SynthesisResult,
  opts: { asrPath?: string; dict: voice.PronunciationDictionary | null; projectFileFn: ProjectFileResolver },
): PostSynthesisVerifyResult {
  let targetFile: string | null = null;
  if (opts.asrPath && opts.asrPath.trim()) {
    targetFile = opts.projectFileFn(root, opts.asrPath.trim());
  } else if (result.alignment && fs.existsSync(result.alignment)) {
    targetFile = result.alignment;
  } else {
    const fallback = path.join(root, 'production/audio/align.json');
    if (fs.existsSync(fallback)) targetFile = fallback;
  }
  if (!targetFile) {
    return {
      skipped: true,
      reason: '未提供 ASR 结果且项目内暂无 production/audio/align.json，已跳过发音抽查',
    };
  }
  const evidence = voice.loadAsrEvidence(targetFile);
  const chunks = voice.loadSynthesisReportChunks(result.report);
  const report = voice.verifyPronunciation({
    chunks,
    asrItems: evidence.items,
    alignIrregular: evidence.irregular,
    dictionary: opts.dict,
  });
  return { source: evidence.source, report };
}

/** 合成完成后执行并输出可选 ASR 抽查摘要。 */
export function printPostSynthesisAsrVerify(
  out: { write(chunk: string): void },
  verification: PostSynthesisVerifyResult,
): void {
  if (verification.skipped) {
    out.write(`发音抽查已跳过：${verification.reason}\n`);
    return;
  }
  const vr = verification.report;
  if (!vr) return;
  out.write(`发音抽查：${vr.matched_occurrences}/${vr.checked_occurrences} 处通过，疑似异常 ${vr.flagged_count} 处\n`);
  for (const flag of vr.flags) {
    out.write(
      `  - [块 ${flag.chunk_index} / 句 ${flag.sentence_index} @ ${flag.start_seconds.toFixed(3)}s] ${flag.term}：${flag.suggestion}\n`,
    );
  }
}

defineOp({
  name: 'voice_verify_pronunciation',
  cli: ['voice', 'verify-pronunciation'],
  scopes: ['cli'],
  summary: '对照发音词典或专有名词表抽查配音 ASR/对齐结果，定位疑似误读的分块编号与时间戳',
  description: `读取配音报告（*.tts/report.json）与 ASR/对齐证据（align.json、FunASR JSON、SRT 或 align-report.json），
对照项目根目录 pronunciation.json（或显式指定的词典/词表）逐块检查专有名词是否疑似误读或缺失。

发现异常时会输出精确的 1-based 分块编号（chunk_index）、句号（sentence_index）、起止时间戳与观测文本，
提示仅针对该分块用 --re-synth-chunk <index> 单独重合成，避免整条 6 分钟配音全部重跑。
传入 strict=true 时，只要存在疑似误读即返回退出码 1。`,
  examples: [
    'voice_verify_pronunciation({"report":"production/audio/voice.tts/report.json","asr":"production/audio/align.json"})',
    'voice_verify_pronunciation({"report":"production/audio/voice.tts/report.json","align_report":"production/audio/align-report.json","strict":true})',
  ],
  params: {
    project_root: projectRoot,
    report: {
      type: 'string',
      default: 'production/audio/voice.tts/report.json',
      description: '配音合成报告 JSON 路径（默认为 production/audio/voice.tts/report.json）',
    },
    asr: {
      type: 'string',
      description: 'ASR 或对齐时间戳文件（支持规范 JSON、FunASR JSON、SRT）',
    },
    align_report: {
      type: 'string',
      description: '可选 align-report.json 路径，用于补充 replacement / source-omission 异常定位',
    },
    pronunciation: {
      type: 'string',
      description: '可选发音词典 JSON 路径（缺省自动读取项目根目录 pronunciation.json）',
    },
    terms: {
      type: 'strings',
      description: '额外要抽查的专有名词（可重复传入）',
    },
    out: {
      type: 'string',
      description: '可选 JSON 报告输出路径',
    },
    strict: {
      type: 'boolean',
      default: false,
      description: '发现疑似误读时以退出码 1 失败',
    },
  },
  run: (p, { out }) => {
    const root = fs.realpathSync(str(p.project_root));
    const reportPath = path.resolve(root, str(p.report) || 'production/audio/voice.tts/report.json');
    const chunks = voice.loadSynthesisReportChunks(reportPath);

    const dictPath = str(p.pronunciation) ? path.resolve(root, str(p.pronunciation)) : undefined;
    const dictionary = voice.discoverPronunciationDictionary(root, dictPath);

    let asrItems: voice.VerifyAsrItem[] = [];
    const alignIrregular: voice.VerifyAlignIrregular[] = [];
    const asrFile = str(p.asr);
    const alignReportFile = str(p.align_report);

    if (asrFile) {
      const loaded = voice.loadAsrEvidence(path.resolve(root, asrFile));
      asrItems = loaded.items;
      alignIrregular.push(...loaded.irregular);
    } else if (!alignReportFile) {
      const defaultAlign = path.join(root, 'production/audio/align.json');
      if (fs.existsSync(defaultAlign)) {
        const loaded = voice.loadAsrEvidence(defaultAlign);
        asrItems = loaded.items;
        alignIrregular.push(...loaded.irregular);
      }
    }
    if (alignReportFile) {
      const loaded = voice.loadAsrEvidence(path.resolve(root, alignReportFile));
      alignIrregular.push(...loaded.irregular);
    }

    if (asrItems.length === 0 && alignIrregular.length === 0) {
      throw new ParamError('缺少可校验的 ASR 或对齐报告：请提供 --asr 或 --align-report');
    }

    const report = voice.verifyPronunciation({
      chunks,
      asrItems,
      alignIrregular,
      dictionary,
      terms: strs(p.terms),
    });

    if (str(p.out)) {
      const dest = path.resolve(root, str(p.out));
      atomicWrite(dest, marshalIndent(report) + '\n', 0o644);
    }

    out.write(
      `发音抽查完成：检查 ${report.checked_terms.length} 个词 / ${report.checked_occurrences} 处出现，` +
        `通过 ${report.matched_occurrences} 处，疑似异常 ${report.flagged_count} 处\n`,
    );
    for (const flag of report.flags) {
      out.write(
        `  - [块 ${flag.chunk_index} / 句 ${flag.sentence_index} @ ${flag.start_seconds.toFixed(3)}–${flag.end_seconds.toFixed(3)}s] ` +
          `${flag.term}（期望：${flag.expected_spoken}，观测：${flag.observed_asr}）→ ${flag.suggestion}\n`,
      );
    }
    if (bool(p.strict) && !report.ok) {
      throw new ExitError(
        1,
        `发现 ${report.flagged_count} 处疑似误读（涉及分块：${report.flagged_chunks.join(', ')}）`,
      );
    }
    return { data: report };
  },
});
