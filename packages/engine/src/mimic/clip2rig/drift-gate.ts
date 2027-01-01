/**
 * 1px export readback gate.
 * Exported 3D joints are projected through the solved shot camera and compared with source 2D detections.
 * Inspired by LuuHung247/clip2rig (Apache-2.0). No upstream source was copied.
 */
import {
  type Clip2RigExport,
  type ClipCamera,
  type ClipDetection,
  type ClipExportJoint,
  type ClipVec2,
  type ClipVec3,
  DefaultMaxDriftPx,
  detectionKey,
} from './types';

export interface JointDriftDiagnostic {
  shotId: string;
  personId: string;
  frame: number;
  joint: string;
  observation: ClipExportJoint['observation'];
  detected: ClipVec2 | null;
  projected: ClipVec2 | null;
  /** Null when the joint could not be projected. */
  driftPx: number | null;
  reason?: 'missing-detection' | 'missing-world' | 'behind-camera' | 'drift';
}

export interface ShotDriftSummary {
  shotId: string;
  worstPx: number;
  compared: number;
  failedJoints: number;
  skipped: number;
}

export interface DriftGateReport {
  ok: boolean;
  maxDriftPx: number;
  worstPx: number;
  compared: number;
  failures: JointDriftDiagnostic[];
  /** Every observed joint that was compared, including the ones that passed. */
  joints: JointDriftDiagnostic[];
  perShot: ShotDriftSummary[];
}

export interface DriftGateArgs {
  exported: Clip2RigExport;
  detections: readonly ClipDetection[];
  maxDriftPx?: number;
}

function assertMaxDrift(maxDriftPx: number): number {
  if (!Number.isFinite(maxDriftPx) || maxDriftPx <= 0 || maxDriftPx > 100) {
    throw new Error('--max-drift-px 必须在 (0, 100]');
  }
  return maxDriftPx;
}

/** Pinhole projection. Image +y points down, matching pixel space. Returns null behind the camera. */
export function projectJoint(world: ClipVec3, camera: ClipCamera): ClipVec2 | null {
  const r = camera.rotation;
  const t = camera.translation;
  const x = r[0][0] * world[0] + r[0][1] * world[1] + r[0][2] * world[2] + t[0];
  const y = r[1][0] * world[0] + r[1][1] * world[1] + r[1][2] * world[2] + t[1];
  const z = r[2][0] * world[0] + r[2][1] * world[1] + r[2][2] * world[2] + t[2];
  if (!(z > 1e-8)) return null;
  return [camera.focalPx * (x / z) + camera.principal[0], camera.focalPx * (y / z) + camera.principal[1]];
}

function finish(row: JointDriftDiagnostic, failed: boolean): { row: JointDriftDiagnostic; failed: boolean } {
  return { row, failed };
}

function compareJoint(
  shotId: string,
  personId: string,
  frame: number,
  joint: ClipExportJoint,
  detections: ReadonlyMap<string, ClipDetection>,
  camera: ClipCamera,
  maxDriftPx: number,
): { row: JointDriftDiagnostic; failed: boolean } | null {
  if (joint.observation !== 'observed') return null;
  const base = { shotId, personId, frame, joint: joint.name, observation: joint.observation };
  const detection = detections.get(detectionKey(shotId, personId, frame, joint.name));
  if (!detection) {
    return finish(
      { ...base, detected: joint.pixel, projected: null, driftPx: null, reason: 'missing-detection' },
      true,
    );
  }
  if (!joint.world) {
    return finish(
      { ...base, detected: detection.pixel, projected: null, driftPx: null, reason: 'missing-world' },
      true,
    );
  }
  const projected = projectJoint(joint.world, camera);
  if (!projected) {
    return finish(
      { ...base, detected: detection.pixel, projected: null, driftPx: null, reason: 'behind-camera' },
      true,
    );
  }
  const driftPx = Math.hypot(projected[0] - detection.pixel[0], projected[1] - detection.pixel[1]);
  const failed = driftPx > maxDriftPx + 1e-6;
  return finish(
    { ...base, detected: detection.pixel, projected, driftPx, ...(failed ? { reason: 'drift' as const } : {}) },
    failed,
  );
}

/**
 * Compare read-back exported worlds with the original observed 2D detections.
 * Inferred and occluded joints stay in the export as dashed debug tags and do not move the gate.
 */
export function verifyReprojectionDrift(args: DriftGateArgs): DriftGateReport {
  const maxDriftPx = assertMaxDrift(args.maxDriftPx ?? DefaultMaxDriftPx);
  const detections = new Map(
    args.detections.map((item) => [detectionKey(item.shotId, item.personId, item.frame, item.joint), item]),
  );
  const joints: JointDriftDiagnostic[] = [];
  const failures: JointDriftDiagnostic[] = [];
  const perShot: ShotDriftSummary[] = [];
  for (const shot of args.exported.shots) {
    let compared = 0;
    let failedJoints = 0;
    let skipped = 0;
    let worstPx = 0;
    for (const person of shot.people) {
      for (const keyframe of person.keyframes) {
        for (const joint of keyframe.joints) {
          const result = compareJoint(shot.id, person.id, keyframe.frame, joint, detections, shot.camera, maxDriftPx);
          if (!result) {
            skipped += 1;
            continue;
          }
          compared += 1;
          joints.push(result.row);
          if (result.row.driftPx !== null) worstPx = Math.max(worstPx, result.row.driftPx);
          if (result.failed) {
            failedJoints += 1;
            failures.push(result.row);
          }
        }
      }
    }
    perShot.push({ shotId: shot.id, worstPx, compared, failedJoints, skipped });
  }
  const worstPx = perShot.reduce((max, shot) => Math.max(max, shot.worstPx), 0);
  const compared = perShot.reduce((sum, shot) => sum + shot.compared, 0);
  return { ok: failures.length === 0, maxDriftPx, worstPx, compared, failures, joints, perShot };
}
