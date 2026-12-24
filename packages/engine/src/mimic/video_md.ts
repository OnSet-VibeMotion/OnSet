import { formatFixed } from '../gofmt';
import type { StyleDNA } from './types';

const fixed = (n: number) => formatFixed(n, 6);
const link = (label: string, target: string) => (target ? `[${label}](${target})` : '—');

function shotTable(dna: StyleDNA): string[] {
  const lines = [
    '| Shot | Frames (end exclusive) | Seconds | Duration | Palette | Motion | Seam in | Visuals |',
    '|---:|---:|---:|---:|---|---|---|---|',
  ];
  for (const shot of dna.shots) {
    const visuals = [
      link('key', shot.keyframePath),
      link('burst', shot.burstPath),
      link('seam', shot.seamSheetPath),
    ].join(' · ');
    lines.push(
      `| ${shot.index + 1} | ${shot.startFrame}–${shot.endFrame} | ${fixed(shot.startSec)}–${fixed(shot.endSec)} | ${fixed(shot.durationSec)} | ${shot.paletteHex.join(' ')} | ${shot.motionLevel} / ${shot.motion.dominantDirection} | ${shot.seamInType} | ${visuals} |`,
    );
  }
  return lines;
}

/** Progressive-disclosure report: stop after any section that answers your question. */
export function renderVideoMD(dna: StyleDNA): string {
  const { source, palette, cadence, motion } = dna;
  const lines = [
    '# VIDEO.md — Deterministic Style DNA',
    '',
    '> Clean-room analysis only. No source media, logos, faces, or watermarks are copied into a compiled style.',
    '> Read Layer 1 for orientation, Layer 2 for implementation tokens, and Layer 3 only when exact shot timing is needed.',
    '',
    '## Layer 1 — Overview',
    '',
    `- Source: \`${source.filename}\` (${source.width}×${source.height}, ${source.aspect}, ${source.fpsRational} = ${fixed(source.fps)} fps)`,
    `- Duration: ${fixed(source.durationSec)} s; ${source.frameCount} frames; audio: ${source.hasAudio ? 'present' : 'absent'}`,
    `- Visual mood: **${palette.mood}**; pacing: **${cadence.pacing}**; motion: **${motion.dominantDirection}**, mean energy ${fixed(motion.averageEnergy)}`,
    `- Cadence: ${cadence.shotCount} shots, ${cadence.cutsPerMinute} cuts/min, mean ${fixed(cadence.avgShotSec)} s, median ${fixed(cadence.medianShotSec)} s`,
    `- Machine-readable source of truth: [style-dna.json](style-dna.json) (schema ${dna.schema_version})`,
    '',
    '## Layer 2 — Style DNA Summary',
    '',
    '### Palette and type',
    '',
    `- Background \`${palette.background}\`; surface \`${palette.surface}\`; primary \`${palette.primary}\`; secondary \`${palette.secondary}\`; accent \`${palette.accent}\``,
    `- Ink \`${palette.ink}\`; muted ink \`${palette.inkMuted}\`; background/ink contrast ${palette.contrastRatio}:1`,
    `- Caption band: ${dna.typography.captionBand}; display weight: ${dna.typography.displayWeight}; body line-height: ${dna.typography.bodyLineHeight}`,
    `- Ink energy top/center/bottom: ${fixed(dna.layout.topInk)} / ${fixed(dna.layout.centerInk)} / ${fixed(dna.layout.bottomInk)}; letterbox: ${dna.layout.letterboxDetected}`,
    '',
    '| Swatch | Share | OKLab L,a,b |',
    '|---|---:|---|',
    ...palette.swatches.map((s) => `| ${s.hex} | ${fixed(s.share)} | ${s.oklab.map((n) => fixed(n)).join(', ')} |`),
    '',
    '### Motion and transition grammar',
    '',
    `- Recommended easing: \`${motion.recommendedEasing}\``,
    `- Entrance / exit activity windows: ${fixed(motion.entranceWindowSec)} s / ${fixed(motion.exitWindowSec)} s`,
    `- Seams: ${dna.transitions.hard_cut} hard, ${dna.transitions.soft_dissolve} soft dissolve, ${dna.transitions.flash_cut} flash, ${dna.transitions.whip_or_motion_cut} motivated motion`,
    '- Preserve invisible-edit intent: prefer clean cuts, motivated movement, and restrained dissolves; do not add cube, blinds, card-flip, or other preset spectacle.',
    '',
    '### Audio and beat alignment',
    '',
  ];
  if (cadence.audioEnergyProfile) {
    const audio = cadence.audioEnergyProfile;
    lines.push(
      `- RMS ${audio.rmsDb} dBFS; dynamic range ${audio.dynamicRangeDb} dB; onset rate ${audio.onsetRatePerSec}/s.`,
    );
  } else {
    lines.push('- No audio stream; cadence is visual only.');
  }
  lines.push(
    `- BPM hint: ${cadence.bpmHint ?? 'insufficient confident onsets'}; treat this as a hint, not a confirmed beat grid.`,
  );
  lines.push('', '## Layer 3 — Shot Table', '', ...shotTable(dna), '', '## Cut Seams', '');
  for (const cut of dna.transitions.cuts) {
    lines.push(
      `- Frame ${cut.atFrame} / ${fixed(cut.atSec)} s — ${cut.type}, score ${cut.score}, ${link('±3-frame strip', cut.seamSheetPath)}`,
    );
  }
  lines.push(
    '',
    '## Provenance',
    '',
    '- `source_assets_copied: false`',
    '- Frame paths above are analysis artifacts only and are never copied into compiled style plugins.',
    '',
  );
  return lines.join('\n');
}
