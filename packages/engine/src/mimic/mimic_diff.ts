import { envMap } from '../envutil';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { newToolchain } from '../mediaprobe';
import { assertArtifactTarget, prepareMimicArtifacts } from './artifact_output';
import { effectivePalette, normalizeBrandKit } from './clone_palette';
import type { MimicMode } from './clone_types';
import { measureReference, measureVideo, type ReferenceMeasurement, type VideoMeasurement } from './diff_measure';
import {
  alignCuts,
  cadenceScore,
  motionAdherence,
  nearestFrame,
  paletteColors,
  paletteDistance,
  paletteScore,
  rgbSimilarity,
  round6,
  score,
  seamCleanliness,
} from './diff_metrics';
import { writeDiffStrip } from './diff_strip';
import type { DiffShotDiagnostic, MimicDiffOptions, MimicDiffReport, MimicDiffResult } from './diff_types';

function assertOptions(options: MimicDiffOptions): { mode: MimicMode; minScore: number; sensitivity: number } {
  const mode = options.mode ?? 'clone';
  if (mode !== 'clone' && mode !== 'remix') throw new Error('mode 必须是 clone 或 remix');
  const minScore = options.minScore ?? (mode === 'clone' ? 75 : 70);
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) throw new Error('minScore 必须在 0..100 之间');
  const sensitivity = options.sensitivity ?? 0.45;
  if (!Number.isFinite(sensitivity) || sensitivity < 0 || sensitivity > 1)
    throw new Error('sensitivity 必须在 0..1 之间');
  if (mode === 'clone' && options.brandKit) throw new Error('Brand Kit 仅用于 remix diff');
  return { mode, minScore, sensitivity };
}

function baseReport(
  reference: ReferenceMeasurement,
  candidate: VideoMeasurement,
  mode: MimicMode,
  minScore: number,
): MimicDiffReport {
  return {
    schemaVersion: 1,
    mode,
    source_assets_copied: false,
    reference: { kind: reference.kind, path: reference.path },
    candidate: {
      path: candidate.path,
      width: candidate.width,
      height: candidate.height,
      fps: candidate.fps,
      durationSec: candidate.durationSec,
      shotCount: candidate.shots.length,
    },
    minScore,
    overallScore: 0,
    passed: false,
  };
}

function cloneGrade(reference: ReferenceMeasurement, candidate: VideoMeasurement, minScore: number): MimicDiffReport {
  const report = baseReport(reference, candidate, 'clone', minScore);
  const delta = Math.abs(candidate.durationSec - reference.durationSec);
  const durationScore = score(100 * (1 - delta / Math.max(0.25, reference.durationSec * 0.2)));
  const source = reference.video ?? reference.dna!.source;
  const durationToleranceSec = Math.max(0.05, 1 / Math.max(source.fps, candidate.fps));
  const fpsTolerance = 0.000001;
  const failures: NonNullable<MimicDiffReport['deliveryGates']>['failures'] = [];
  if (delta > durationToleranceSec + 0.000001) failures.push('duration_delta_exceeded');
  if (candidate.width !== source.width || candidate.height !== source.height) failures.push('canvas_mismatch');
  if (Math.abs(candidate.fps - source.fps) > fpsTolerance) failures.push('fps_mismatch');
  const { alignment, matches } = alignCuts(reference.cuts, candidate.cuts);
  const matchByCut = new Map(matches.map((match) => [match.referenceIndex, match]));
  const missing = new Set(alignment.missingCuts);
  const shots: DiffShotDiagnostic[] = reference.shots.map((shot, index) => {
    const midpoint = (shot.startSec + shot.endSec) / 2;
    const refFrame = reference.video
      ? nearestFrame(reference.video.paletteFrames, Math.floor((shot.startFrame + shot.endFrame - 1) / 2))
      : undefined;
    const inCandidate = midpoint < candidate.durationSec;
    const desired = Math.min(candidate.frameCount - 1, Math.floor(midpoint * candidate.fps));
    const candidateFrame = inCandidate ? nearestFrame(candidate.paletteFrames, desired) : undefined;
    const candidateShot = candidate.shots.find((item) => midpoint >= item.startSec && midpoint < item.endSec);
    const distance = paletteDistance(shot.paletteHex, candidateShot?.paletteHex ?? []);
    const pScore = paletteScore(distance);
    const similarity = refFrame && candidateFrame ? rgbSimilarity(refFrame, candidateFrame) : null;
    const rScore = similarity === null ? null : score(similarity * 100);
    const visualScore = score(rScore === null ? pScore : rScore * 0.72 + pScore * 0.28);
    const match = index > 0 ? matchByCut.get(index - 1) : undefined;
    const cutOffsetMs = match?.offsetMs ?? null;
    const reasons: DiffShotDiagnostic['reasons'] = [];
    const missingCut = index > 0 && missing.has(index - 1);
    if (missingCut || (cutOffsetMs !== null && cutOffsetMs > 80)) reasons.push('cut_offset_high');
    if (pScore < 75) reasons.push('palette_drift');
    if (rScore !== null && rScore < 80) reasons.push('frame_mismatch');
    if (!candidateFrame) reasons.push('missing_candidate_frame');
    const repair = missingCut || !candidateFrame || (cutOffsetMs !== null && cutOffsetMs > 120) || visualScore < 60;
    return {
      index,
      referenceStartSec: shot.startSec,
      candidateSampleSec: candidateFrame ? round6(candidateFrame.frame / candidate.fps) : null,
      cutOffsetMs,
      rgbSimilarity: similarity,
      paletteDistance: distance,
      visualScore,
      verdict: repair ? 'repair' : reasons.length > 0 ? 'warn' : 'pass',
      reasons,
    };
  });
  const visualScore = score(shots.reduce((sum, shot) => sum + shot.visualScore, 0) / Math.max(1, shots.length));
  const rgbValues = shots.filter((shot) => shot.rgbSimilarity !== null);
  const rgbScore = rgbValues.length
    ? score((rgbValues.reduce((sum, shot) => sum + shot.rgbSimilarity!, 0) / rgbValues.length) * 100)
    : null;
  const shotPaletteScore = score(
    shots.reduce((sum, shot) => sum + paletteScore(shot.paletteDistance), 0) / shots.length,
  );
  const rhythm = cadenceScore(candidate.cadence, reference.cadence);
  const overallScore = score(durationScore * 0.1 + alignment.cutScore * 0.45 + visualScore * 0.3 + rhythm * 0.15);
  return {
    ...report,
    durationDeltaSec: round6(delta),
    durationScore,
    deliveryGates: {
      durationToleranceSec,
      fpsTolerance,
      referenceCanvas: { width: source.width, height: source.height, fps: source.fps },
      failures,
    },
    cutAlignment: alignment,
    visualScore,
    frameSimilarity: {
      rgbScore,
      paletteScore: shotPaletteScore,
      referenceFramesAvailable: reference.video !== undefined,
      sampleCount: shots.filter((shot) => shot.candidateSampleSec !== null).length,
    },
    cadenceScore: rhythm,
    shots,
    overallScore,
    passed: overallScore >= minScore && failures.length === 0 && shots.every((shot) => shot.verdict !== 'repair'),
  };
}

function remixGrade(
  reference: ReferenceMeasurement,
  candidate: VideoMeasurement,
  minScore: number,
  options: MimicDiffOptions,
): MimicDiffReport {
  const report = baseReport(reference, candidate, 'remix', minScore);
  const target = effectivePalette(reference.palette, normalizeBrandKit(options.brandKit), 'remix').palette;
  const distance = paletteDistance(paletteColors(target), paletteColors(candidate.palette));
  const moodMatch = target.mood === candidate.palette.mood;
  const paletteAdherence = {
    score: score(moodMatch ? paletteScore(distance) : Math.min(35, paletteScore(distance))),
    distance,
    moodMatch,
    referenceMood: target.mood,
    candidateMood: candidate.palette.mood,
  };
  const rhythm = cadenceScore(candidate.cadence, reference.cadence);
  const cadenceAdherence = {
    score: rhythm,
    medianShotSec: candidate.cadence.medianShotSec,
    referenceMedianShotSec: reference.cadence.medianShotSec,
    cutsPerMinute: candidate.cadence.cutsPerMinute,
    referenceCutsPerMinute: reference.cadence.cutsPerMinute,
    pacingMatch: candidate.cadence.pacing === reference.cadence.pacing,
  };
  const motion = motionAdherence(candidate, reference);
  const seams = seamCleanliness(candidate.metrics, candidate.fps);
  const overallScore = score(paletteAdherence.score * 0.35 + rhythm * 0.25 + motion.score * 0.2 + seams.score * 0.2);
  return {
    ...report,
    paletteAdherence,
    cadenceAdherence,
    motionAdherence: motion,
    seamCleanliness: seams,
    overallScore,
    passed: overallScore >= minScore && moodMatch,
  };
}

/** Compare a candidate render locally, writing optional JSON and a visual reference/candidate strip. */
export async function mimicDiff(
  referenceInput: string,
  candidateInput: string,
  options: MimicDiffOptions = {},
): Promise<MimicDiffResult> {
  const { mode, minScore, sensitivity } = assertOptions(options);
  options.signal?.throwIfAborted();
  const outDir = options.outDir
    ? prepareMimicArtifacts(candidateInput, options.outDir, '.mimic-diff', 'onset-mimic-diff')
    : undefined;
  if (outDir) prepareMimicArtifacts(referenceInput, outDir, '.mimic-diff', 'onset-mimic-diff');
  const t = newToolchain(options.env ?? envMap());
  const reference = await measureReference(t, referenceInput, options.signal, sensitivity);
  const candidate = await measureVideo(t, candidateInput, options.signal, sensitivity);
  let report =
    mode === 'clone' ? cloneGrade(reference, candidate, minScore) : remixGrade(reference, candidate, minScore, options);
  let stripPath: string | undefined;
  if (outDir && reference.video) {
    stripPath = assertArtifactTarget(outDir, 'mimic-diff-strip.png');
    await writeDiffStrip(t, reference.video, candidate, reference.shots, stripPath, options.signal);
  }
  let reportPath: string | undefined;
  if (outDir) {
    reportPath = assertArtifactTarget(outDir, 'mimic-diff.json');
    report = { ...report, ...(stripPath ? { stripPath } : {}), reportPath };
    options.signal?.throwIfAborted();
    atomicWrite(reportPath, `${marshalIndent(report)}\n`, 0o644);
  }
  return { report, ...(reportPath ? { reportPath } : {}), ...(stripPath ? { stripPath } : {}) };
}
