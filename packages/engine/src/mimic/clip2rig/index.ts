/**
 * Public API for the clean-room markerless video motion-rig bridge.
 * Inspired by LuuHung247/clip2rig (Apache-2.0). No upstream source was copied.
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../../fsutil';
import { marshal, marshalIndent } from '../../gojson';
import { generateBlenderRigScript } from './blender-rig-script';
import { type DriftGateReport, verifyReprojectionDrift } from './drift-gate';
import { reconcilePersonIds } from './track-id';
import {
  type Clip2RigExport,
  Clip2RigSchemaVersion,
  type ClipDetection,
  DefaultMaxDriftPx,
  exportJoint,
  parseClip2Rig,
  type ReconciledClip,
} from './types';

export { generateBlenderRigScript } from './blender-rig-script';
export type { DriftGateReport, JointDriftDiagnostic, ShotDriftSummary } from './drift-gate';
export { projectJoint, verifyReprojectionDrift } from './drift-gate';
export type { ContinuityDescriptor } from './track-id';
export { continuityDescriptor, continuityScore, reconcilePersonIds } from './track-id';
export type {
  Clip2RigExport,
  Clip2RigInput,
  ClipAssignment,
  ClipCamera,
  ClipDetection,
  ClipExportJoint,
  ClipFrame,
  ClipJointSample,
  ClipMat3,
  ClipObservation,
  ClipShot,
  ClipTrack,
  ClipVec2,
  ClipVec3,
  ReconciledClip,
  ReconciledPerson,
} from './types';
export {
  Clip2RigSchemaVersion,
  ClipObservations,
  DefaultContinuityThreshold,
  DefaultMaxDriftPx,
  detectionKey,
  IdentityRotation,
  parseClip2Rig,
} from './types';

export interface Clip2RigRunOptions {
  outDir: string;
  maxDriftPx?: number;
}

export interface Clip2RigRunResult {
  ok: boolean;
  outDir: string;
  exportPath: string;
  reportPath: string;
  blenderPath: string;
  people: string[];
  drift: DriftGateReport;
}

export function buildClip2RigExport(clip: ReconciledClip): Clip2RigExport {
  return {
    schemaVersion: Clip2RigSchemaVersion,
    kind: 'onset-mimic-clip2rig',
    image: clip.image,
    shots: clip.shots.map((shot) => ({
      id: shot.id,
      camera: shot.camera,
      people: shot.people.map((person) => ({
        id: person.id,
        localId: person.localId,
        keyframes: person.frames.map((frame) => ({
          frame: frame.frame,
          time: frame.time,
          joints: frame.joints.map(exportJoint),
        })),
      })),
    })),
  };
}

export function sourceDetections(clip: ReconciledClip): ClipDetection[] {
  const detections: ClipDetection[] = [];
  for (const shot of clip.shots) {
    for (const person of shot.people) {
      for (const frame of person.frames) {
        for (const joint of frame.joints) {
          if (joint.observation !== 'observed' || !joint.pixel) continue;
          detections.push({
            shotId: shot.id,
            personId: person.id,
            frame: frame.frame,
            joint: joint.name,
            pixel: joint.pixel,
            observation: joint.observation,
          });
        }
      }
    }
  }
  return detections;
}

function readback(exported: Clip2RigExport): Clip2RigExport {
  return JSON.parse(marshal(exported)) as Clip2RigExport;
}

/**
 * Reconcile ids, write the export and Blender script, then project the JSON readback through each shot camera.
 * A drift failure still leaves the diagnostics on disk and returns ok: false.
 */
export function runClip2Rig(value: unknown, options: Clip2RigRunOptions): Clip2RigRunResult {
  const maxDriftPx = options.maxDriftPx ?? DefaultMaxDriftPx;
  const clip = reconcilePersonIds(parseClip2Rig(value));
  const exported = buildClip2RigExport(clip);
  const drift = verifyReprojectionDrift({
    exported: readback(exported),
    detections: sourceDetections(clip),
    maxDriftPx,
  });
  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  const exportPath = path.join(outDir, 'clip2rig-export.json');
  const reportPath = path.join(outDir, 'drift-report.json');
  const blenderPath = path.join(outDir, 'build_rig.py');
  atomicWrite(exportPath, `${marshalIndent(exported)}\n`);
  atomicWrite(reportPath, `${marshalIndent({ kind: 'onset-mimic-clip2rig-drift', ...drift })}\n`);
  atomicWrite(blenderPath, generateBlenderRigScript(exported));
  const people = [...new Set(clip.assignments.map((item) => item.personId))];
  return { ok: drift.ok, outDir, exportPath, reportPath, blenderPath, people, drift };
}
