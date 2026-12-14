/**
 * Compact 16x7 ASCII spatial layout renderer and one-line CLI command builder
 * for agent-friendly & terminal-friendly shot recommendations.
 */
import type { ShotAspectRatio } from '../shotpatterns';
import { defaultLayoutBlocksFor } from './catalog';
import type { LayoutBlockRole, NormalizedBox, ShotDesign, ShotLayoutBlock } from './types';

const ROLE_CHAR: Readonly<Record<LayoutBlockRole, string>> = {
  hero: 'H',
  title: 'T',
  bullets: 'B',
  callout: 'C',
  chart: 'G',
  arrow: '>',
};

function drawBox(
  grid: string[][],
  cols: number,
  rows: number,
  box: NormalizedBox,
  fill: string,
  borderOnly = false,
): void {
  const x0 = Math.max(0, Math.min(cols - 1, Math.floor(box.x * cols)));
  const y0 = Math.max(0, Math.min(rows - 1, Math.floor(box.y * rows)));
  const x1 = Math.max(x0, Math.min(cols - 1, Math.ceil((box.x + box.w) * cols) - 1));
  const y1 = Math.max(y0, Math.min(rows - 1, Math.ceil((box.y + box.h) * rows) - 1));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (borderOnly) {
        if (x === x0 && y === y0) grid[y]![x] = '[';
        else if (x === x1 && y === y1) grid[y]![x] = ']';
        else if (y === y0 || y === y1 || x === x0 || x === x1) grid[y]![x] = '*';
      } else {
        grid[y]![x] = fill;
      }
    }
  }
}

/**
 * Render a deterministic 16x7 interior ASCII spatial wireframe diagram showing
 * layout block roles (`H` hero, `T` title, `B` bullets, `C` callout, `G` chart, `>` arrow)
 * and optional focus-zoom endpoints (`[`/`]`).
 */
export function renderAsciiWireframe(
  design: Pick<ShotDesign, 'subject' | 'layoutBlocks' | 'focusStart' | 'focusEnd'>,
  ratio: ShotAspectRatio = '16:9',
): string {
  const cols = ratio === '9:16' || ratio === '3:4' ? 12 : 16;
  const rows = 7;
  const grid: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => '.'));
  const blocks: readonly ShotLayoutBlock[] =
    design.layoutBlocks && design.layoutBlocks.length > 0
      ? design.layoutBlocks
      : defaultLayoutBlocksFor(design.subject ?? 'hero-callout', ratio);

  for (const b of blocks) {
    drawBox(grid, cols, rows, b, ROLE_CHAR[b.role] ?? '#');
  }
  if (design.focusEnd) {
    drawBox(grid, cols, rows, design.focusEnd, '*', true);
  }

  const top = `┌${'─'.repeat(cols)}┐`;
  const bottom = `└${'─'.repeat(cols)}┘`;
  const body = grid.map((row) => `│${row.join('')}│`);
  return [top, ...body, bottom].join('\n');
}

function fmtCoordBox(box: NormalizedBox): string {
  return `${box.x},${box.y},${box.w},${box.h}`;
}

function shellQuoteIfNeeded(arg: string): string {
  if (/^[a-zA-Z0-9_./,:@=-]+$/.test(arg)) return arg;
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

/** Build a one-line copyable CLI command that faithfully reproduces the full ShotDesign (including blocks & focus boxes). */
export function formatShotDesignCliCommand(design: ShotDesign): string {
  const parts: string[] = ['onset', 'shot', 'design', shellQuoteIfNeeded(design.sceneId), '--replace'];
  if (design.patternId) parts.push('--pattern', design.patternId);
  if (design.fxComponent) parts.push('--fx', design.fxComponent);
  if (design.subject) parts.push('--subject', design.subject);
  if (design.cameraMove) parts.push('--camera', design.cameraMove);
  if (design.pacingMood) parts.push('--mood', design.pacingMood);
  if (design.textDensity) parts.push('--density', design.textDensity);
  if (design.transitionIn && design.transitionIn !== 'auto') parts.push('--transition', design.transitionIn);
  if (design.layoutBlocks && design.layoutBlocks.length > 0) {
    for (const b of design.layoutBlocks) {
      const spec = `${b.role}:${fmtCoordBox(b)}${b.label ? `:${b.label}` : ''}`;
      parts.push('--block', shellQuoteIfNeeded(spec));
    }
  }
  if (design.focusStart) parts.push('--focus-start', fmtCoordBox(design.focusStart));
  if (design.focusEnd) parts.push('--focus-end', fmtCoordBox(design.focusEnd));
  if (design.sketchPath) parts.push('--sketch', shellQuoteIfNeeded(design.sketchPath));
  return parts.join(' ');
}
