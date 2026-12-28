/**
 * 纯 TypeScript 有界统一行差异生成器（零 git 二进制依赖）。
 *
 * - 先剥离公共前后缀，缩小差异窗口；
 * - 中段规模 <= 250_000 单元格时跑精确 LCS，生成最小编辑脚本；
 * - 超大发散文件自动降级为有界线性块差异，避免内存与 CPU 爆炸；
 * - 按 contextLines 分组并合并相邻 hunk，严格按 maxLines 截断并标记 truncated。
 */
import { canonicalProjectRoot, isValidEntryId, readBlob, readManifest } from './storage';
import {
  type ActivityDiffResult,
  type ActivityFileStatus,
  ActivityNotFoundError,
  DEFAULT_DIFF_CONTEXT_LINES,
  DEFAULT_MAX_DIFF_LINES,
  type DiffHunk,
  type DiffLine,
  type UnifiedDiffOptions,
  type UnifiedDiffResult,
} from './types';

const MAX_LCS_CELLS = 250_000;

interface EditOp {
  type: 'context' | 'add' | 'remove';
  content: string;
  oldLine?: number;
  newLine?: number;
}

export function splitTextLines(text: string | null | undefined): string[] {
  if (text === null || text === undefined || text === '') return [];
  const normalized = text.replaceAll('\r\n', '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function computeEditOps(beforeLines: string[], afterLines: string[]): EditOp[] {
  const n = beforeLines.length;
  const m = afterLines.length;

  let prefix = 0;
  while (prefix < n && prefix < m && beforeLines[prefix] === afterLines[prefix]) prefix++;

  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && beforeLines[n - 1 - suffix] === afterLines[m - 1 - suffix]) {
    suffix++;
  }

  const ops: EditOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'context', content: beforeLines[i], oldLine: i + 1, newLine: i + 1 });
  }

  const midBefore = beforeLines.slice(prefix, n - suffix);
  const midAfter = afterLines.slice(prefix, m - suffix);
  const aLen = midBefore.length;
  const bLen = midAfter.length;

  if (aLen === 0 && bLen === 0) {
    // 无差异
  } else if (aLen === 0) {
    for (let j = 0; j < bLen; j++) {
      ops.push({ type: 'add', content: midAfter[j], newLine: prefix + j + 1 });
    }
  } else if (bLen === 0) {
    for (let i = 0; i < aLen; i++) {
      ops.push({ type: 'remove', content: midBefore[i], oldLine: prefix + i + 1 });
    }
  } else if (aLen * bLen <= MAX_LCS_CELLS) {
    const stride = bLen + 1;
    const dp = new Uint32Array((aLen + 1) * stride);
    for (let i = aLen - 1; i >= 0; i--) {
      const row = i * stride;
      const nextRow = (i + 1) * stride;
      for (let j = bLen - 1; j >= 0; j--) {
        if (midBefore[i] === midAfter[j]) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const down = dp[nextRow + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < aLen && j < bLen) {
      if (midBefore[i] === midAfter[j]) {
        ops.push({ type: 'context', content: midBefore[i], oldLine: prefix + i + 1, newLine: prefix + j + 1 });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        ops.push({ type: 'remove', content: midBefore[i], oldLine: prefix + i + 1 });
        i++;
      } else {
        ops.push({ type: 'add', content: midAfter[j], newLine: prefix + j + 1 });
        j++;
      }
    }
    while (i < aLen) {
      ops.push({ type: 'remove', content: midBefore[i], oldLine: prefix + i + 1 });
      i++;
    }
    while (j < bLen) {
      ops.push({ type: 'add', content: midAfter[j], newLine: prefix + j + 1 });
      j++;
    }
  } else {
    // 超大发散区间：按行删后增，保持 O(N+M) 线性时间与常数内存开销。
    for (let i = 0; i < aLen; i++) {
      ops.push({ type: 'remove', content: midBefore[i], oldLine: prefix + i + 1 });
    }
    for (let j = 0; j < bLen; j++) {
      ops.push({ type: 'add', content: midAfter[j], newLine: prefix + j + 1 });
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = n - suffix + k;
    const newIdx = m - suffix + k;
    ops.push({ type: 'context', content: beforeLines[oldIdx], oldLine: oldIdx + 1, newLine: newIdx + 1 });
  }
  return ops;
}

function buildHunks(ops: EditOp[], contextLines: number, maxLines: number): { hunks: DiffHunk[]; truncated: boolean } {
  const changeIndices: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type !== 'context') changeIndices.push(i);
  }
  if (changeIndices.length === 0) return { hunks: [], truncated: false };

  const ranges: Array<[number, number]> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const hunks: DiffHunk[] = [];
  let emitted = 0;
  let truncated = false;

  for (const [start, end] of ranges) {
    if (emitted >= maxLines) {
      truncated = true;
      break;
    }
    const slice = ops.slice(start, end + 1);
    const remaining = maxLines - emitted;
    let usedSlice = slice;
    if (slice.length > remaining) {
      usedSlice = slice.slice(0, remaining);
      truncated = true;
    }
    const lines: DiffLine[] = usedSlice.map((op) => ({
      type: op.type,
      prefix: op.type === 'add' ? '+' : op.type === 'remove' ? '-' : ' ',
      content: op.content,
      oldLine: op.oldLine,
      newLine: op.newLine,
    }));

    let oldLines = 0;
    let newLines = 0;
    let oldStart = 0;
    let newStart = 0;
    for (const line of lines) {
      if (line.type !== 'add') {
        if (oldStart === 0 && line.oldLine !== undefined) oldStart = line.oldLine;
        oldLines++;
      }
      if (line.type !== 'remove') {
        if (newStart === 0 && line.newLine !== undefined) newStart = line.newLine;
        newLines++;
      }
    }
    if (oldLines === 0) oldStart = 0;
    if (newLines === 0) newStart = 0;

    const header = `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`;
    hunks.push({ oldStart, oldLines, newStart, newLines, header, lines });
    emitted += lines.length;
    if (truncated) break;
  }

  return { hunks, truncated };
}

function inferStatus(
  beforeText: string | null | undefined,
  afterText: string | null | undefined,
  explicit?: ActivityFileStatus,
): ActivityFileStatus {
  if (explicit) return explicit;
  if (beforeText === null || beforeText === undefined) return 'added';
  if (afterText === null || afterText === undefined) return 'deleted';
  return 'modified';
}

function formatUnifiedText(
  filePath: string,
  status: ActivityFileStatus,
  hunks: DiffHunk[],
  truncated: boolean,
): string {
  if (hunks.length === 0) return '';
  const fromPath = status === 'added' ? '/dev/null' : `a/${filePath}`;
  const toPath = status === 'deleted' ? '/dev/null' : `b/${filePath}`;
  const out: string[] = [`--- ${fromPath}`, `+++ ${toPath}`];
  for (const hunk of hunks) {
    out.push(hunk.header);
    for (const line of hunk.lines) {
      out.push(`${line.prefix}${line.content}`);
    }
  }
  if (truncated) out.push('... (diff truncated)');
  return out.join('\n') + '\n';
}

export function computeLineStats(
  beforeText: string | null | undefined,
  afterText: string | null | undefined,
): { linesAdded: number; linesRemoved: number } {
  const ops = computeEditOps(splitTextLines(beforeText), splitTextLines(afterText));
  let linesAdded = 0;
  let linesRemoved = 0;
  for (const op of ops) {
    if (op.type === 'add') linesAdded++;
    else if (op.type === 'remove') linesRemoved++;
  }
  return { linesAdded, linesRemoved };
}

export function computeUnifiedDiff(
  beforeText: string | null | undefined,
  afterText: string | null | undefined,
  filePath: string,
  options: UnifiedDiffOptions = {},
): UnifiedDiffResult {
  const maxLines = Math.max(1, Math.floor(options.maxLines ?? DEFAULT_MAX_DIFF_LINES));
  const contextLines = Math.max(0, Math.floor(options.contextLines ?? DEFAULT_DIFF_CONTEXT_LINES));
  const status = inferStatus(beforeText, afterText, options.status);
  const ops = computeEditOps(splitTextLines(beforeText), splitTextLines(afterText));

  let linesAdded = 0;
  let linesRemoved = 0;
  for (const op of ops) {
    if (op.type === 'add') linesAdded++;
    else if (op.type === 'remove') linesRemoved++;
  }

  const { hunks, truncated } = buildHunks(ops, contextLines, maxLines);
  const unified = formatUnifiedText(filePath, status, hunks, truncated);

  return {
    path: filePath,
    status,
    linesAdded,
    linesRemoved,
    hunks,
    truncated,
    unified,
  };
}

export function getActivityDiff(
  projectDir: string,
  entryId: string,
  options: Omit<UnifiedDiffOptions, 'status'> = {},
): ActivityDiffResult {
  if (!isValidEntryId(entryId)) {
    throw new ActivityNotFoundError(entryId);
  }
  const root = canonicalProjectRoot(projectDir);
  const manifest = readManifest(root);
  const entry = manifest.entries.find((item) => item.id === entryId);
  if (!entry) {
    throw new ActivityNotFoundError(entryId);
  }

  const files: UnifiedDiffResult[] = entry.files.map((file) => {
    if (file.binary || file.oversized) {
      return {
        path: file.path,
        status: file.status,
        linesAdded: file.linesAdded,
        linesRemoved: file.linesRemoved,
        hunks: [],
        truncated: false,
        unified: '',
        binary: file.binary,
        oversized: file.oversized,
        skippedReason: file.skippedReason,
      };
    }
    const beforeBuf = file.beforeSha ? readBlob(root, file.beforeSha) : null;
    const afterBuf = file.afterSha ? readBlob(root, file.afterSha) : null;
    const beforeText = beforeBuf !== null ? beforeBuf.toString('utf8') : null;
    const afterText = afterBuf !== null ? afterBuf.toString('utf8') : null;
    return computeUnifiedDiff(beforeText, afterText, file.path, { ...options, status: file.status });
  });

  return { entryId: entry.id, files };
}
