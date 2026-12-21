/**
 * 声明式迷你乐谱记法解析器与循环展开器（clean-room recursive-descent parser）。
 *
 * 支持记法：
 * - 空格分隔均分槽位：`"bd sd hh sd"`、`"Cm7 Abmaj7 Fm7 G7"`
 * - 休止符：`~`、`.`、`-`；延音：`_`
 * - 方括号细分：`"[~ sd]"`、嵌套 `"[bd [~ sd]]"`；逗号同时叠音：`"[C4,E4,G4]"`
 * - 尖括号逐循环轮换：`"<Cm7 Abmaj7 Fm7 G7>"`（第 k 周期选第 k % n 项）
 * - 倍速重复：`*N`（如 `"bd*2"`、`"[C4 E4]*2"`），降速：`/N`（每 N 周期触发一次）
 * - 欧几里得节奏：`atom(pulses,steps[,rotation])`（如 `"x(3,8)"`、`"hh(11,16)"`、`"C3(5,16,1)"`）
 * - 可选力度修饰：`@0.6`（如 `"hh@0.5"`、`"bd*2@0.9"`）
 */
import { bjorklund } from './theory';
import { MusicScoreError } from './types';

export type PatternNode =
  | { kind: 'rest'; pos: number }
  | { kind: 'hold'; pos: number }
  | { kind: 'atom'; text: string; pos: number; velocityScale: number }
  | { kind: 'seq'; items: PatternNode[]; pos: number }
  | { kind: 'stack'; items: PatternNode[]; pos: number }
  | { kind: 'alt'; items: PatternNode[]; pos: number }
  | { kind: 'repeat'; node: PatternNode; count: number; pos: number }
  | { kind: 'slow'; node: PatternNode; factor: number; pos: number }
  | { kind: 'euclid'; node: PatternNode; pulses: number; steps: number; rotation: number; pos: number };

export interface ExpandedPatternHit {
  /** 在当前周期内的相对起点 [0, 1)。 */
  offset: number;
  /** 在当前周期内的相对时长 (0, 1]。 */
  span: number;
  /** 原子记号原文（如 "bd"、"Cm7"、"C4"、"x"）。 */
  token: string;
  /** 局部力度倍率 (0, 1.5]。 */
  velocityScale: number;
  /** 在 pattern 字符串中的 0-indexed 列偏移，用于错误精确定位。 */
  pos: number;
}

class Parser {
  private idx = 0;

  constructor(
    private readonly src: string,
    private readonly pathPrefix: string,
    private readonly trackName: string,
  ) {}

  private fail(msg: string, pos = this.idx): never {
    throw new MusicScoreError(msg, {
      path: `${this.pathPrefix}.pattern`,
      track: this.trackName,
      field: 'pattern',
      line: 1,
      column: pos + 1,
    });
  }

  private skipWs(): void {
    while (this.idx < this.src.length && /[\t\n\r ]/.test(this.src[this.idx]!)) {
      this.idx++;
    }
  }

  parseRoot(): PatternNode {
    const seq = this.parseSeq(null);
    this.skipWs();
    if (this.idx < this.src.length) {
      this.fail(`意外的字符 "${this.src[this.idx]}"`);
    }
    if (seq.items.length === 0) {
      this.fail('pattern 不能为空', 0);
    }
    return seq;
  }

  private parseSeq(stopChar: string | null): { kind: 'seq'; items: PatternNode[]; pos: number } {
    const start = this.idx;
    const items: PatternNode[] = [];
    while (true) {
      this.skipWs();
      if (this.idx >= this.src.length) {
        if (stopChar !== null) this.fail(`缺少闭合符号 "${stopChar}"`, start);
        break;
      }
      const ch = this.src[this.idx]!;
      if (ch === stopChar) {
        this.idx++;
        break;
      }
      if (ch === ',' && stopChar === ']') {
        break;
      }
      if (ch === ']' || ch === '>' || ch === ')') {
        this.fail(`多余的闭合符号 "${ch}"`);
      }
      items.push(this.parseElement());
    }
    return { kind: 'seq', items, pos: start };
  }

  private parseElement(): PatternNode {
    const start = this.idx;
    const ch = this.src[this.idx]!;
    let node: PatternNode;

    if (ch === '[') {
      this.idx++;
      const layers: PatternNode[] = [];
      while (true) {
        const layer = this.parseSeq(']');
        if (layer.items.length === 0) this.fail('方括号 [] 内不能为空', start);
        layers.push(layer.items.length === 1 ? layer.items[0]! : layer);
        // parseSeq 遇 ',' 停止时未消费 ','；遇 ']' 时已消费 ']'
        if (this.idx < this.src.length && this.src[this.idx] === ',') {
          this.idx++;
          continue;
        }
        break;
      }
      node = layers.length === 1 ? layers[0]! : { kind: 'stack', items: layers, pos: start };
    } else if (ch === '<') {
      this.idx++;
      const alt = this.parseSeq('>');
      if (alt.items.length === 0) this.fail('尖括号 <> 内不能为空', start);
      node = { kind: 'alt', items: alt.items, pos: start };
    } else {
      node = this.parseAtom();
    }

    return this.parsePostfix(node);
  }

  private parseAtom(): PatternNode {
    const start = this.idx;
    while (this.idx < this.src.length) {
      const ch = this.src[this.idx]!;
      if (/[\t\n\r \[\]<>,()*@]/.test(ch)) break;
      // 保留和弦转位斜杠（如 A/C#），但 `/2` 形式作为降速后缀留给 parsePostfix
      if (ch === '/' && this.idx + 1 < this.src.length && /[0-9]/.test(this.src[this.idx + 1]!)) {
        break;
      }
      this.idx++;
    }
    const text = this.src.slice(start, this.idx);
    if (text === '') this.fail(`此处缺少有效音符或节拍记号`, start);
    if (text === '~' || text === '.' || text === '-') return { kind: 'rest', pos: start };
    if (text === '_') return { kind: 'hold', pos: start };
    return { kind: 'atom', text, pos: start, velocityScale: 1 };
  }

  private parseIntArg(label: string): number {
    const start = this.idx;
    if (this.src[this.idx] === '-') this.idx++;
    while (this.idx < this.src.length && /[0-9]/.test(this.src[this.idx]!)) this.idx++;
    const raw = this.src.slice(start, this.idx);
    if (raw === '' || raw === '-') this.fail(`期望整数（${label}）`, start);
    return Number(raw);
  }

  private parseFloatArg(label: string): number {
    const start = this.idx;
    while (this.idx < this.src.length && /[0-9.]/.test(this.src[this.idx]!)) this.idx++;
    const raw = this.src.slice(start, this.idx);
    const val = Number(raw);
    if (raw === '' || !Number.isFinite(val)) this.fail(`期望合法数字（${label}）`, start);
    return val;
  }

  private parsePostfix(base: PatternNode): PatternNode {
    let node = base;
    while (this.idx < this.src.length) {
      const ch = this.src[this.idx]!;
      if (ch === '(') {
        const pos = this.idx;
        this.idx++;
        this.skipWs();
        const pulses = this.parseIntArg('pulses');
        this.skipWs();
        if (this.src[this.idx] !== ',') this.fail('欧几里得记法格式应为 atom(pulses,steps[,rotation])', pos);
        this.idx++;
        this.skipWs();
        const steps = this.parseIntArg('steps');
        this.skipWs();
        let rotation = 0;
        if (this.src[this.idx] === ',') {
          this.idx++;
          this.skipWs();
          rotation = this.parseIntArg('rotation');
          this.skipWs();
        }
        if (this.src[this.idx] !== ')') this.fail('欧几里得记法缺少闭合括号 ")"', pos);
        this.idx++;
        if (steps < 1 || steps > 64) this.fail(`欧几里得步数 steps 必须在 1..64 之间，收到 ${steps}`, pos);
        if (pulses < 0 || pulses > steps) {
          this.fail(`欧几里得脉冲数 pulses 必须在 0..${steps} 之间，收到 ${pulses}`, pos);
        }
        node = { kind: 'euclid', node, pulses, steps, rotation, pos };
      } else if (ch === '*') {
        const pos = this.idx;
        this.idx++;
        const count = this.parseIntArg('repeat');
        if (!Number.isInteger(count) || count < 1 || count > 64) {
          this.fail(`倍速重复 *N 的 N 必须是 1..64 的整数，收到 ${count}`, pos);
        }
        node = { kind: 'repeat', node, count, pos };
      } else if (ch === '/') {
        const pos = this.idx;
        this.idx++;
        const factor = this.parseIntArg('slow');
        if (!Number.isInteger(factor) || factor < 1 || factor > 32) {
          this.fail(`降速因子 /N 的 N 必须是 1..32 的整数，收到 ${factor}`, pos);
        }
        node = { kind: 'slow', node, factor, pos };
      } else if (ch === '@') {
        const pos = this.idx;
        this.idx++;
        const scale = this.parseFloatArg('velocity');
        if (scale <= 0 || scale > 1.5) {
          this.fail(`力度修饰 @v 必须在 (0, 1.5] 范围内，收到 ${scale}`, pos);
        }
        node = applyVelocityScale(node, scale);
      } else {
        break;
      }
    }
    return node;
  }
}

function applyVelocityScale(node: PatternNode, scale: number): PatternNode {
  switch (node.kind) {
    case 'atom':
      return { ...node, velocityScale: node.velocityScale * scale };
    case 'seq':
    case 'stack':
    case 'alt':
      return { ...node, items: node.items.map((item) => applyVelocityScale(item, scale)) };
    case 'repeat':
    case 'slow':
    case 'euclid':
      return { ...node, node: applyVelocityScale(node.node, scale) };
    default:
      return node;
  }
}

/** 解析乐谱模式字符串为 AST。 */
export function parsePattern(pattern: string, pathPrefix: string, trackName: string): PatternNode {
  return new Parser(pattern, pathPrefix, trackName).parseRoot();
}

/** 递归收集 AST 中全部原子节点，供编译器在编译期 fail-fast 校验每个记号（即使在某周期未轮到）。 */
export function collectPatternAtoms(
  node: PatternNode,
  out: Array<{ text: string; pos: number }> = [],
): Array<{ text: string; pos: number }> {
  switch (node.kind) {
    case 'atom':
      out.push({ text: node.text, pos: node.pos });
      break;
    case 'seq':
    case 'stack':
    case 'alt':
      for (const item of node.items) collectPatternAtoms(item, out);
      break;
    case 'repeat':
    case 'slow':
    case 'euclid':
      collectPatternAtoms(node.node, out);
      break;
    case 'rest':
    case 'hold':
      break;
  }
  return out;
}

/** 将 AST 展开为指定周期（0-indexed cycleIndex）内的确定性事件切片列表。 */
export function expandPatternCycle(node: PatternNode, cycleIndex: number): ExpandedPatternHit[] {
  const hits: ExpandedPatternHit[] = [];

  function walk(cur: PatternNode, start: number, span: number): void {
    switch (cur.kind) {
      case 'rest':
        return;
      case 'hold': {
        // 延音符号 `_` 延长紧邻前一条事件的时值
        if (hits.length > 0) {
          const last = hits[hits.length - 1]!;
          if (Math.abs(last.offset + last.span - start) < 1e-6) {
            last.span += span;
          }
        }
        return;
      }
      case 'atom':
        hits.push({ offset: start, span, token: cur.text, velocityScale: cur.velocityScale, pos: cur.pos });
        return;
      case 'seq': {
        const n = cur.items.length;
        if (n === 0) return;
        const step = span / n;
        for (let i = 0; i < n; i++) {
          walk(cur.items[i]!, start + i * step, step);
        }
        return;
      }
      case 'stack': {
        for (const item of cur.items) {
          walk(item, start, span);
        }
        return;
      }
      case 'alt': {
        const n = cur.items.length;
        if (n === 0) return;
        const picked = cur.items[((cycleIndex % n) + n) % n]!;
        walk(picked, start, span);
        return;
      }
      case 'repeat': {
        const step = span / cur.count;
        for (let i = 0; i < cur.count; i++) {
          walk(cur.node, start + i * step, step);
        }
        return;
      }
      case 'slow': {
        if (cycleIndex % cur.factor === 0) {
          walk(cur.node, start, span * cur.factor);
        }
        return;
      }
      case 'euclid': {
        const mask = bjorklund(cur.pulses, cur.steps, cur.rotation);
        const step = span / cur.steps;
        for (let i = 0; i < mask.length; i++) {
          if (mask[i]) walk(cur.node, start + i * step, step);
        }
        return;
      }
    }
  }

  walk(node, 0, 1);
  return hits;
}
