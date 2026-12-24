import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import type { StyleDNA } from './types';

export interface StyleFileInput {
  pluginDir: string;
  slug: string;
  pluginId: string;
  title: string;
  notes: string;
  dna: StyleDNA;
}

function write(file: string, body: string): void {
  atomicWrite(file, body, 0o644);
}

function realDirectory(dir: string): void {
  const before = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (before?.isSymbolicLink()) throw new Error(`风格目录不能是符号链接：${dir}`);
  fs.mkdirSync(dir, { recursive: true });
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`风格目录不能是符号链接或文件：${dir}`);
}

function tokens(dna: StyleDNA): string {
  const p = dna.palette;
  return `:root {
  --mimic-background: ${p.background};
  --mimic-surface: ${p.surface};
  --mimic-primary: ${p.primary};
  --mimic-secondary: ${p.secondary};
  --mimic-accent: ${p.accent};
  --mimic-ink: ${p.ink};
  --mimic-ink-muted: ${p.inkMuted};
  --mimic-display-weight: ${dna.typography.displayWeight === 'bold' ? 700 : dna.typography.displayWeight === 'semibold' ? 600 : 400};
  --mimic-body-line-height: ${dna.typography.bodyLineHeight};
  --mimic-safe-top: ${dna.layout.safeZone.top * 100}%;
  --mimic-safe-right: ${dna.layout.safeZone.right * 100}%;
  --mimic-safe-bottom: ${dna.layout.safeZone.bottom * 100}%;
  --mimic-safe-left: ${dna.layout.safeZone.left * 100}%;
}
`;
}

function motionPresets(dna: StyleDNA): string {
  const seconds = dna.cadence.pacing === 'fast' ? 0.18 : dna.cadence.pacing === 'medium' ? 0.32 : 0.5;
  return `// Clean-room motion tokens extracted by onset mimic. No source frames or media.
export const duration = Object.freeze({ entrance: ${seconds}, exit: ${seconds * 0.8}, hold: ${dna.cadence.medianShotSec} });
export const easing = Object.freeze({ primary: '${dna.motion.recommendedEasing}', entrance: '${dna.motion.recommendedEasing}', exit: 'cubic-bezier(0.22, 1, 0.36, 1)' });
export const direction = '${dna.motion.dominantDirection}';
export const transitions = Object.freeze(['hard_cut', 'soft_dissolve', 'flash_cut', 'whip_or_motion_cut']);
`;
}

function template(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="stylesheet" href="./tokens.css">
  <style>
    html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--mimic-background);color:var(--mimic-ink)}
    #stage{position:relative;width:100%;height:100%;box-sizing:border-box;padding:var(--mimic-safe-top) var(--mimic-safe-right) var(--mimic-safe-bottom) var(--mimic-safe-left);font-family:system-ui,sans-serif}
    .panel{position:absolute;inset:var(--mimic-safe-top) var(--mimic-safe-right) var(--mimic-safe-bottom) var(--mimic-safe-left);display:grid;place-content:center;background:var(--mimic-surface);border-left:.4rem solid var(--mimic-primary)}
    h1{margin:0;color:var(--mimic-primary);font-weight:var(--mimic-display-weight)}
    p{color:var(--mimic-ink-muted);line-height:var(--mimic-body-line-height)}
  </style>
</head>
<body data-no-timeline>
  <main id="stage"><section class="panel"><h1>New composition</h1><p>Replace this starter copy; keep the extracted visual tokens.</p></section></main>
  <script type="module">
    import { duration, easing } from './motion-presets.js';
    const panel = document.querySelector('.panel');
    window.render = (t) => {
      const progress = Math.max(0, Math.min(1, t / duration.entrance));
      panel.style.opacity = String(progress);
      panel.style.transform = 'translateY(' + ((1 - progress) * 12) + 'px)';
      panel.style.animationTimingFunction = easing.primary;
    };
    window.addEventListener('hf-seek', (event) => window.render(event.detail.time));
    window.__hf = window.__hf || {};
    window.__hf.buildReady = window.__hf.buildReady || {};
    window.__hf.buildReady.mimic = Promise.resolve(true);
    window.render(0);
  </script>
</body>
</html>
`;
}

function styleMD(input: StyleFileInput): string {
  const { dna } = input;
  const lines = [
    `# ${input.title}`,
    '',
    'Clean-room style extracted from deterministic video measurements. Recreate the design language; never reproduce source imagery, logos, faces, watermarks, or footage.',
    '',
    '## Color and surface',
    '',
    `- Mood: ${dna.palette.mood}; background ${dna.palette.background}; surface ${dna.palette.surface}.`,
    `- Primary ${dna.palette.primary}; secondary ${dna.palette.secondary}; accent ${dna.palette.accent}.`,
    `- Ink ${dna.palette.ink}; muted ${dna.palette.inkMuted}; preserve at least the measured ${dna.palette.contrastRatio}:1 background/ink contrast.`,
    '- Use `tokens.css` variables rather than inventing near-duplicate colors.',
    '',
    '## Composition and typography',
    '',
    `- Safe-zone fractions: ${JSON.stringify(dna.layout.safeZone)}; caption band: ${dna.typography.captionBand}.`,
    `- Display weight: ${dna.typography.displayWeight}; body line-height: ${dna.typography.bodyLineHeight}.`,
    `- Letterbox tendency: ${dna.layout.letterboxDetected}; do not imitate source letterboxing when the target canvas does not call for it.`,
    '',
    '## Cadence, motion, and seams',
    '',
    `- ${dna.cadence.pacing} pacing; median shot ${dna.cadence.medianShotSec}s; ${dna.cadence.cutsPerMinute} cuts/minute.`,
    `- Easing ${dna.motion.recommendedEasing}; dominant drift ${dna.motion.dominantDirection}; mean energy ${dna.motion.averageEnergy}.`,
    '- Favor clean hard cuts and motivated motion. Soft dissolves are restrained; no cube, blinds, card-flip, or unrelated preset transitions.',
    '- `motion-presets.js` is the timing/easing contract. `template.html` is only a starter, not a source-video reconstruction.',
    '',
    '## Design notes',
    '',
    input.notes || 'No additional human/VLM notes.',
    '',
    '## Provenance',
    '',
    '`style-dna.json` contains measurements only. All analysis image paths are blanked; source assets were not copied.',
    '',
  ];
  return lines.join('\n');
}

function sanitizedDNA(dna: StyleDNA): StyleDNA {
  return {
    ...dna,
    source_assets_copied: false,
    shots: dna.shots.map((shot) => ({ ...shot, keyframePath: '', burstPath: '', seamSheetPath: '' })),
    transitions: {
      ...dna.transitions,
      cuts: dna.transitions.cuts.map((cut) => ({ ...cut, seamSheetPath: '' })),
    },
  };
}

export function writeStyleFiles(input: StyleFileInput): void {
  const stylesDir = path.join(input.pluginDir, 'styles');
  const styleDir = path.join(stylesDir, input.slug);
  realDirectory(stylesDir);
  realDirectory(styleDir);
  const manifest = {
    manifest_version: 1,
    id: input.pluginId,
    version: '1.0.0',
    name: input.title,
    description: 'Clean-room OnSet film style compiled from deterministic Style DNA; no source assets.',
    film_styles: { name: `${input.title} Mimic Styles`, dir: 'styles' },
  };
  const provenance = {
    schema_version: 1,
    kind: 'onset-mimic-style',
    onset_manifest: 'onset-station.json',
    slug: input.slug,
    source_assets_copied: false,
    copied_frame_paths: [],
    extracted_from: input.dna.source.filename,
  };
  write(path.join(input.pluginDir, 'plugin.json'), marshalIndent(provenance) + '\n');
  write(path.join(input.pluginDir, 'onset-station.json'), marshalIndent(manifest) + '\n');
  write(path.join(styleDir, 'STYLE.md'), styleMD(input));
  write(
    path.join(styleDir, 'SKILL.md'),
    `# ${input.title}\n\nRead STYLE.md first. Use tokens.css, motion-presets.js, and template.html as clean-room starter tokens. Do not request or embed the analyzed source video or its frames. Build new compositions for the current brief.\n`,
  );
  write(
    path.join(styleDir, 'style.json'),
    marshalIndent({
      order: input.slug,
      cn: input.title,
      en: input.slug,
      category_cn: 'Mimic 提取',
      category_en: 'Mimic Extracted',
      summary: 'Clean-room extracted color, layout, cadence, and motion tokens.',
      tags: ['mimic', 'canvas2d'],
    }) + '\n',
  );
  write(path.join(styleDir, 'tokens.css'), tokens(input.dna));
  write(path.join(styleDir, 'motion-presets.js'), motionPresets(input.dna));
  write(path.join(styleDir, 'template.html'), template());
  write(path.join(styleDir, 'style-dna.json'), marshalIndent(sanitizedDNA(input.dna)) + '\n');
}
