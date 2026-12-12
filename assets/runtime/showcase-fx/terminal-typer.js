/**
 * showcase-fx/terminal-typer.js — CLI / AI Terminal Typing Demo.
 * Crisp macOS/modern terminal chrome, deterministic token-by-token prompt typing,
 * execution spinner/progress, syntax-highlighted diff/output lines, frame-synced cursor.
 */
import {
  clamp,
  drawRoundedRect,
  easeOutCubic,
  get2DContext,
  mountCanvas,
  normalizeTime,
  resolveSize,
  SYSTEM_MONO,
  SYSTEM_SANS,
} from './common.js';

const SPINNER_GLYPHS = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const DEFAULT_STEPS = [
  {
    type: 'command',
    prompt: '~/onset-project $ ',
    text: 'onset scene encode scenes/scene-001 --preview',
    start: 0.15,
    duration: 1.35,
  },
  {
    type: 'spinner',
    label: 'Rendering half-res preview (960x540 ultrafast)...',
    doneLabel: 'Preview ready: .onset/preview/out.preview.mp4 (0.82s)',
    start: 1.55,
    duration: 0.95,
  },
  {
    type: 'progress',
    label: 'blink_map flicker scan',
    start: 2.55,
    duration: 0.85,
  },
  {
    type: 'diff',
    start: 3.45,
    lineInterval: 0.14,
    lines: [
      '@@ scenes/scene-001/index.html @@',
      '- const jitter = unseededJitter();',
      '+ const rand = createPRNG(42);',
      '+ const fx = createTerminalTyper(stage, { fps: 30 });',
      '✓ passed: true  flickerScore: 0.0  maxDelta: 4.2',
    ],
  },
];

function colorForLine(text, kind) {
  if (kind === 'diff') {
    if (text.startsWith('@@')) return { fg: '#38bdf8', bg: 'rgba(56,189,248,0.12)' };
    if (text.startsWith('+')) return { fg: '#4ade80', bg: 'rgba(74,222,128,0.12)' };
    if (text.startsWith('-')) return { fg: '#fb7185', bg: 'rgba(251,113,133,0.12)' };
    if (text.startsWith('✓')) return { fg: '#34d399', bg: null };
  }
  if (text.startsWith('✓') || text.startsWith('OK')) return { fg: '#34d399', bg: null };
  if (text.startsWith('!')) return { fg: '#fbbf24', bg: null };
  return { fg: '#cbd5e1', bg: null };
}

function buildVisibleLines(steps, t) {
  const rows = [];
  let cursorRow = -1;
  let cursorXText = '';

  for (const step of steps) {
    const start = step.start ?? 0;
    if (t < start) continue;
    const elapsed = t - start;

    if (step.type === 'command') {
      const prompt = step.prompt ?? '$ ';
      const text = step.text ?? '';
      const dur = Math.max(0.05, step.duration ?? 1.2);
      const frac = clamp(elapsed / dur, 0, 1);
      const chars = Math.floor(frac * text.length);
      const shown = text.slice(0, chars);
      rows.push({ kind: 'command', prompt, text: shown, fg: '#f8fafc', bg: null });
      if (frac < 1 || step.keepCursor) {
        cursorRow = rows.length - 1;
        cursorXText = prompt + shown;
      }
    } else if (step.type === 'spinner') {
      const dur = Math.max(0.1, step.duration ?? 0.9);
      const done = elapsed >= dur;
      const glyph = done ? '✓' : SPINNER_GLYPHS[Math.floor(elapsed * 12) % SPINNER_GLYPHS.length];
      rows.push({
        kind: 'spinner',
        text: `${glyph} ${done ? step.doneLabel || step.label : step.label}`,
        fg: done ? '#34d399' : '#38bdf8',
        bg: null,
      });
    } else if (step.type === 'progress') {
      const dur = Math.max(0.1, step.duration ?? 0.8);
      const p = easeOutCubic(clamp(elapsed / dur, 0, 1));
      const slots = 22;
      const filled = Math.round(p * slots);
      const bar = '█'.repeat(filled) + '░'.repeat(slots - filled);
      const pct = String(Math.round(p * 100)).padStart(3, ' ');
      rows.push({
        kind: 'progress',
        text: `${step.label || 'Progress'}  [${bar}] ${pct}%`,
        fg: p >= 1 ? '#34d399' : '#fbbf24',
        bg: null,
      });
    } else {
      const interval = Math.max(0.02, step.lineInterval ?? 0.12);
      const lines = step.lines || [];
      const count = Math.min(lines.length, Math.floor(elapsed / interval) + 1);
      for (let i = 0; i < count; i++) {
        const line = lines[i];
        const styled = colorForLine(line, step.type);
        rows.push({ kind: step.type || 'output', text: line, fg: step.color || styled.fg, bg: styled.bg });
      }
    }
  }

  if (cursorRow < 0 && rows.length > 0) {
    rows.push({ kind: 'command', prompt: '~/onset-project $ ', text: '', fg: '#f8fafc', bg: null });
    cursorRow = rows.length - 1;
    cursorXText = '~/onset-project $ ';
  }
  return { rows, cursorRow, cursorXText };
}

export function createTerminalTyper(container, config = {}) {
  let { width, height, fps } = resolveSize(container, config);
  const { canvas, owned } = mountCanvas(container, width, height, config.canvas || null);
  const ctx = get2DContext(canvas);
  const steps = config.steps || DEFAULT_STEPS;
  const title = config.title || 'onset — zsh — 112×32';
  const accent = config.accent || '#38bdf8';

  function render(tInput) {
    const t = normalizeTime(tInput, fps);
    const portrait = height > width;
    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, config.backdropStart || '#070b14');
    bgGrad.addColorStop(1, config.backdropEnd || '#111827');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const glow = ctx.createRadialGradient(
      width * 0.5,
      height * 0.42,
      Math.min(width, height) * 0.05,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.6,
    );
    glow.addColorStop(0, `${accent}1e`);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);

    const winW = Math.round(width * (portrait ? 0.9 : 0.78));
    const winH = Math.round(height * (portrait ? 0.62 : 0.72));
    const winX = Math.round((width - winW) * 0.5);
    const winY = Math.round((height - winH) * 0.5);
    const radius = Math.round(Math.min(width, height) * 0.02);
    const barH = Math.round(Math.min(width, height) * (portrait ? 0.048 : 0.054));

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 46;
    ctx.shadowOffsetY = 20;
    drawRoundedRect(ctx, winX, winY, winW, winH, radius);
    ctx.fillStyle = '#0d1321';
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRect(ctx, winX, winY, winW, winH, radius);
    ctx.clip();

    ctx.fillStyle = '#182135';
    ctx.fillRect(winX, winY, winW, barH);
    ctx.fillStyle = 'rgba(148,163,184,0.16)';
    ctx.fillRect(winX, winY + barH - 1, winW, 1);

    const dotR = Math.max(5, Math.round(barH * 0.145));
    const dotColors = ['#ff5f56', '#ffbd2e', '#27c93f'];
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = dotColors[i];
      ctx.beginPath();
      ctx.arc(winX + 24 + i * (dotR * 3.1), winY + barH * 0.5, dotR, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = '#94a3b8';
    ctx.font = `600 ${Math.round(barH * 0.34)}px ${SYSTEM_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, winX + winW * 0.5, winY + barH * 0.5);

    const fontSize = Math.round(Math.min(width, height) * (portrait ? 0.024 : 0.025));
    const lineH = Math.round(fontSize * 1.62);
    const padX = Math.round(winW * 0.04);
    const padY = Math.round(fontSize * 1.1);
    const bodyTop = winY + barH + padY;
    const maxVisible = Math.max(3, Math.floor((winH - barH - padY * 2) / lineH));

    const { rows, cursorRow, cursorXText } = buildVisibleLines(steps, t);
    const scrollStart = Math.max(0, rows.length - maxVisible);

    ctx.font = `500 ${fontSize}px ${SYSTEM_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';

    for (let i = scrollStart; i < rows.length; i++) {
      const row = rows[i];
      const ry = bodyTop + (i - scrollStart) * lineH;
      if (row.bg) {
        ctx.fillStyle = row.bg;
        ctx.fillRect(winX + padX * 0.5, ry - 4, winW - padX, lineH - 2);
      }
      if (row.kind === 'command') {
        ctx.fillStyle = accent;
        ctx.fillText(row.prompt, winX + padX, ry);
        const pw = ctx.measureText(row.prompt).width;
        ctx.fillStyle = row.fg;
        ctx.fillText(row.text, winX + padX + pw, ry);
      } else {
        ctx.fillStyle = row.fg;
        ctx.fillText(row.text, winX + padX, ry);
      }

      if (i === cursorRow && Math.floor(t * 2.2) % 2 === 0) {
        const cx = winX + padX + ctx.measureText(cursorXText).width + 3;
        ctx.fillStyle = accent;
        ctx.fillRect(cx, ry + 1, Math.max(9, Math.round(fontSize * 0.52)), Math.round(fontSize * 1.08));
      }
    }
    ctx.restore();

    drawRoundedRect(ctx, winX, winY, winW, winH, radius);
    ctx.strokeStyle = 'rgba(148,163,184,0.24)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    return { time: t, visibleLines: rows.length };
  }

  function resize(w, h) {
    width = Math.max(64, Math.round(w));
    height = Math.max(64, Math.round(h));
    canvas.width = width;
    canvas.height = height;
  }

  function dispose() {
    if (owned && canvas.parentNode) canvas.parentNode.removeChild(canvas);
  }

  return { canvas, render, resize, dispose };
}
