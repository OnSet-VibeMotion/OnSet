import type { ClonePlan } from './clone_types';

function fixed(value: number): string {
  return value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

export function renderCloneMD(plan: ClonePlan): string {
  const lines = [
    '# OnSet Clean-Room Reference Blueprint',
    '',
    '## Overview',
    '',
    `- Mode: **${plan.mode}**; canvas ${plan.canvas.width}x${plan.canvas.height} @ ${plan.canvas.fpsRational}.`,
    `- ${plan.shots.length} shots; total ${fixed(plan.canvas.totalDurationSec)}s; source assets copied: **false**.`,
    '- Rebuild visual grammar with new graphics and typography. Never import source frames, logos, faces, watermarks, or footage.',
    '',
    '## Mode, Palette & Brand Tokens',
    '',
    `- Background ${plan.palette.background}; surface ${plan.palette.surface}; primary ${plan.palette.primary}.`,
    `- Secondary ${plan.palette.secondary}; accent ${plan.palette.accent}; ink ${plan.palette.ink}; muted ${plan.palette.inkMuted}.`,
    `- WCAG background/ink contrast ${fixed(plan.wcagContrast.ratio)}:1 (minimum 4.5:1; adjusted: ${plan.wcagContrast.adjusted}).`,
  ];
  if (plan.brandKit?.name) lines.push(`- Brand: ${plan.brandKit.name}.`);
  if (plan.brandKit?.font) lines.push(`- Font token: ${plan.brandKit.font}; use a locally available, licensed font.`);
  if (plan.timing)
    lines.push(
      `- Word-anchored voice.srt timing: cadence scale ${fixed(plan.timing.cadenceScale)}; preserve relative reference pacing.`,
    );
  lines.push(
    '',
    '## Shot-by-Shot Timing & Anchors',
    '',
    '| Shot | Start | End | Duration | Anchor | SRT cues | Motion | Transition in | Narration |',
    '|---:|---:|---:|---:|---|---|---|---|---|',
  );
  for (const shot of plan.shots) {
    const narration = (shot.narrationText ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
    lines.push(
      `| ${shot.index + 1} | ${fixed(shot.startSec)}s | ${fixed(shot.endSec)}s | ${fixed(shot.durationSec)}s | ${shot.anchorType} | ${shot.srtCueRange?.join('–') ?? '—'} | ${shot.motionLevel} | ${shot.transitionIn} | ${narration} |`,
    );
  }
  lines.push(
    '',
    '## Director Instructions',
    '',
    ...plan.shots.map((shot) => `${shot.index + 1}. ${shot.directorPrompt}`),
    '',
    '## Anti-Cheesy Transition Contract',
    '',
    '- Prefer clean hard cuts, match/graphic cuts, motivated occlusion, or a restrained push-through with depth-of-field.',
    '- Keep soft dissolves rare and motivated. Whip pans need directional motion blur and at most 2–3 uses per film.',
    '- No cube spins, card flips, blinds, iris wipes, water ripples, pixelation, or unrelated preset transitions.',
    '- Anchor remix emphasis to subtitle words/cues; do not force original seconds onto a new voiceover.',
    '',
    '## Narrative-Beat Visual Turn Contract (`cues.json`)',
    '',
    '- Do **not** tie palette/accent changes or lighting mood shifts to a linear shot progress bar or fixed periodic timer.',
    '- Map each visual turn (accent swap, framing/scale beat, card reveal, kinetic typography emphasis) to explicit semantic beat markers and phrase transitions in `cues.json` (`onset scene cues`).',
    '- Treat static palette extraction as a bounded color envelope; hold the visual state calmly between narrative beats and switch decisively on cue transitions.',
    '',
    '## Verification Checklist',
    '',
    '- [ ] Feed `onsetSceneSkeletons` into OnSet scene workflows and render every shot at the declared canvas/fps.',
    '- [ ] Keep all source footage and extracted analysis images out of the production project.',
    '- [ ] Check text contrast, safe zones, narration alignment, and clean seams shot by shot.',
    `- [ ] Run \`onset mimic diff <reference> <candidate.mp4> --mode ${plan.mode} --strict --json\` (or \`onset review mimic-diff\`).`,
    '- [ ] For clone mode, repair `cut_offset_high`, `palette_drift`, or `frame_mismatch` before delivery.',
    '- [ ] For remix mode, do not compare subject pixels; repair palette, cadence, motion, or dead-black-seam findings.',
    '',
  );
  return lines.join('\n');
}
