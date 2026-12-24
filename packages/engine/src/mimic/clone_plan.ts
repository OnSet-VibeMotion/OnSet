import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { assertArtifactTarget, prepareMimicArtifacts } from './artifact_output';
import { renderCloneMD } from './clone_markdown';
import { effectivePalette, normalizeBrandKit } from './clone_palette';
import { parseClonePlan } from './clone_schema';
import { timeShots } from './clone_timing';
import type { ClonePlan, ClonePlanOptions, ClonePlanResult, CloneShot, OnsetSceneSkeleton } from './clone_types';
import { floor6 } from './cuts';
import { probeVideo, readStyleDNA } from './probe';
import { readSrt } from './srt_anchor';
import type { StyleDNA, StylePalette } from './types';

function scriptFrom(options: ClonePlanOptions): string {
  if (options.scriptText !== undefined && options.scriptFile !== undefined)
    throw new Error('scriptText 与 scriptFile 只能提供一个');
  let script = options.scriptText ?? '';
  if (options.scriptFile) {
    const file = fs.realpathSync(path.resolve(options.scriptFile));
    if (!fs.statSync(file).isFile()) throw new Error('scriptFile 必须是文件');
    script = fs.readFileSync(file, 'utf8');
  }
  if (Buffer.byteLength(script) > 65536 || script.includes('\0')) throw new Error('脚本必须为 ≤64 KiB 且无 NUL 的文本');
  return script;
}

async function sourceDNA(input: string, options: ClonePlanOptions): Promise<{ dna: StyleDNA; input: string }> {
  const resolved = fs.realpathSync(path.resolve(input));
  if (fs.statSync(resolved).isDirectory()) return { dna: readStyleDNA(resolved), input: resolved };
  if (path.basename(resolved) === 'style-dna.json')
    return { dna: readStyleDNA(path.dirname(resolved)), input: resolved };
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-mimic-clone-'));
  try {
    const probe = await probeVideo(resolved, {
      outDir: temporary,
      maxShots: options.maxShots,
      sensitivity: options.sensitivity,
      env: options.env,
      signal: options.signal,
    });
    return { dna: probe.dna, input: resolved };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function layoutHint(dna: StyleDNA): string {
  const zone = dna.layout.safeZone;
  const percent = (value: number) => Math.round(value * 100);
  return `caption ${dna.typography.captionBand}; safe-zone T${percent(zone.top)} R${percent(zone.right)} B${percent(zone.bottom)} L${percent(zone.left)}; preserve measured visual hierarchy with new artwork`;
}

function shotPalette(reference: string[], palette: StylePalette, branded: boolean): string[] {
  if (!branded) return [...reference];
  return [palette.background, palette.primary, palette.accent];
}

function directorPrompt(shot: Omit<CloneShot, 'directorPrompt'>, mode: string): string {
  const subject =
    mode === 'clone'
      ? 'Reconstruct the measured composition and timing using only newly drawn clean-room graphics'
      : 'Create new-subject motion graphics for the narration while transferring only the reference style';
  const anchors =
    shot.anchorType === 'srt_cue'
      ? ' Anchor cuts and visual emphasis to subtitle cue/word intervals while preserving relative cadence.'
      : '';
  return `${subject}. Palette ${shot.paletteHex.join(', ')}. ${shot.layoutHint}. Motion ${shot.motionLevel}, easing ${shot.easing}; entrance ${shot.transitionIn}.${anchors} Use cinema-grade invisible edits: motivated match cut, occlusion, restrained push-through or clean hard cut; no cheesy presets. Never reproduce source frames, logos, faces or watermarks.`;
}

function buildPlan(dna: StyleDNA, options: ClonePlanOptions): ClonePlan {
  const mode = options.mode ?? 'clone';
  if (mode !== 'clone' && mode !== 'remix') throw new Error('mode 必须是 clone 或 remix');
  const brandKit = normalizeBrandKit(options.brandKit);
  if (mode === 'clone' && brandKit) throw new Error('Brand Kit 仅用于 remix 模式');
  if (mode === 'clone' && options.srtPath) throw new Error('SRT 单词锚点仅用于 remix 模式');
  const script = scriptFrom(options);
  const srt = mode === 'remix' && options.srtPath ? readSrt(options.srtPath) : undefined;
  const { palette, wcagContrast } = effectivePalette(dna.palette, brandKit, mode);
  const timed = timeShots(dna, mode, script, srt);
  const shots: CloneShot[] = timed.map((item, index) => {
    const base = {
      index,
      anchorType: item.anchorType,
      startSec: item.startSec,
      endSec: item.endSec,
      durationSec: item.durationSec,
      motionLevel: item.source.motionLevel,
      easing: item.source.motion.easing,
      transitionIn: item.source.seamInType,
      paletteHex: shotPalette(item.source.paletteHex, palette, mode === 'remix' && brandKit !== undefined),
      layoutHint: layoutHint(dna),
      ...(item.narrationText ? { narrationText: item.narrationText } : {}),
      ...(item.srtCueRange ? { srtCueRange: item.srtCueRange } : {}),
    } satisfies Omit<CloneShot, 'directorPrompt'>;
    return { ...base, directorPrompt: directorPrompt(base, mode) };
  });
  const onsetSceneSkeletons: OnsetSceneSkeleton[] = shots.map((shot) => ({
    id: `mimic-${String(shot.index + 1).padStart(3, '0')}`,
    duration_seconds: shot.durationSec,
    output: 'out.mp4',
    text: shot.narrationText ?? '',
    start_seconds: shot.startSec,
    end_seconds: shot.endSec,
    canvas: { width_px: dna.source.width, height: dna.source.height, fps: dna.source.fps },
    design: {
      palette: [...shot.paletteHex],
      motion_level: shot.motionLevel,
      easing: shot.easing,
      transition_in: shot.transitionIn,
      layout_hint: shot.layoutHint,
    },
    prompt: shot.directorPrompt,
  }));
  return {
    schemaVersion: 1,
    mode,
    source_assets_copied: false,
    canvas: {
      width: dna.source.width,
      height: dna.source.height,
      fps: dna.source.fps,
      fpsRational: dna.source.fpsRational,
      aspect: dna.source.aspect,
      totalDurationSec: shots.at(-1)!.endSec,
    },
    palette,
    ...(brandKit && (brandKit.brandName || brandKit.font)
      ? {
          brandKit: {
            ...(brandKit.brandName ? { name: brandKit.brandName } : {}),
            ...(brandKit.font ? { font: brandKit.font } : {}),
          },
        }
      : {}),
    wcagContrast,
    ...(srt
      ? {
          timing: {
            source: 'voice.srt' as const,
            cadenceScale: floor6(srt.durationSec / dna.source.durationSec),
            wordAnchored: true as const,
          },
        }
      : {}),
    shots,
    onsetSceneSkeletons,
  };
}

/** Build and atomically write a deterministic clean-room clone/remix production blueprint. */
export async function createClonePlan(input: string, options: ClonePlanOptions = {}): Promise<ClonePlanResult> {
  options.signal?.throwIfAborted();
  const source = await sourceDNA(input, options);
  const plan = parseClonePlan(buildPlan(source.dna, options));
  const outDir = prepareMimicArtifacts(source.input, options.outDir, '.clone', 'onset-mimic-clone');
  options.signal?.throwIfAborted();
  const clonePlanPath = assertArtifactTarget(outDir, 'clone-plan.json');
  const cloneMDPath = assertArtifactTarget(outDir, 'CLONE.md');
  atomicWrite(clonePlanPath, `${marshalIndent(plan)}\n`, 0o644);
  atomicWrite(cloneMDPath, renderCloneMD(plan), 0o644);
  return { plan, outDir, clonePlanPath, cloneMDPath };
}
