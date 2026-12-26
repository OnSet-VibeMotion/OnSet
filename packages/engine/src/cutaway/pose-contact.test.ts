import { describe, expect, it } from 'vitest';
import { validatePoseContact } from './pose-contact';

function quat(angleDeg: number): [number, number, number, number] {
  const half = (angleDeg * Math.PI) / 360;
  return [0, 0, Math.sin(half), Math.cos(half)];
}
function telemetry(distanceMeters = 0.003) {
  const joints = {
    Hips: { pos: [0, 0, 0] },
    Chest: { pos: [0, 1, 0] },
    LeftShoulder: { pos: [-0.25, 1, 0] },
    RightShoulder: { pos: [0.25, 1, 0] },
    LeftLowerArm: { pos: [-0.6, 1, 0], quat: [0, 0, 0, 1] },
    LeftHand: { pos: [-0.9, 1, 0], quat: [0, 0, 0, 1] },
    RightLowerArm: { pos: [0.6, 1, 0], quat: [0, 0, 0, 1] },
    RightHand: { pos: [0.9, 1, 0], quat: [0, 0, 0, 1] },
  };
  return {
    frames: [
      {
        frame: 1,
        timeSec: 0,
        joints: structuredClone(joints),
        contacts: [{ actorBone: 'LeftHand', targetId: 'cup', distanceMeters, expectedContact: true }],
      },
      {
        frame: 2,
        timeSec: 1 / 30,
        joints: structuredClone(joints),
        contacts: [{ actorBone: 'LeftHand', targetId: 'cup', distanceMeters, expectedContact: true }],
      },
    ],
  };
}

describe('deterministic pose and 0–5 mm contact QA', () => {
  it('accepts inclusive contact boundaries and ignores unexpected contacts', () => {
    for (const distance of [0, 0.005, -0.001]) expect(validatePoseContact(telemetry(distance)).pass).toBe(true);
    const input = telemetry(0.5);
    input.frames[0].contacts[0]!.expectedContact = false;
    input.frames[1].contacts[0]!.expectedContact = false;
    expect(validatePoseContact(input).summary.contactsChecked).toBe(0);
    expect(validatePoseContact(input).pass).toBe(true);
  });

  it('flags floating and penetration independently with metric evidence', () => {
    const floating = validatePoseContact(telemetry(0.00501));
    expect(floating.pass).toBe(false);
    expect(floating.violations.map((entry) => entry.code)).toEqual(['floating', 'floating']);
    expect(floating.summary.maxContactGapMillimeters).toBeCloseTo(5.01, 8);
    const penetration = validatePoseContact(telemetry(-0.00101));
    expect(penetration.violations.map((entry) => entry.code)).toEqual(['penetration', 'penetration']);
  });

  it('normalizes quaternion signs and detects extreme twist and real orientation snaps', () => {
    const input = telemetry();
    input.frames[1].joints.LeftHand.quat = [-0, -0, -0, -1];
    expect(validatePoseContact(input).pass).toBe(true);
    input.frames[0].joints.LeftHand.quat = quat(0);
    input.frames[1].joints.LeftHand.quat = quat(70);
    const snap = validatePoseContact(input);
    expect(snap.violations.some((entry) => entry.code === 'orientation_snap')).toBe(true);
    input.frames[0].joints.LeftHand.quat = quat(130);
    input.frames[1].joints.LeftHand.quat = quat(130);
    const twist = validatePoseContact(input);
    expect(twist.summary.maxWristTwistDeg).toBeCloseTo(130, 6);
    expect(twist.violations.some((entry) => entry.code === 'wrist_twist')).toBe(true);
    input.frames[0].joints.LeftHand.quat = quat(175);
    input.frames[1].joints.LeftHand.quat = quat(175);
    expect(validatePoseContact(input).violations.some((entry) => entry.code === 'wrist_gimbal_flip')).toBe(true);
  });

  it('checks limb-to-torso clearance and non-degenerate pose bounds', () => {
    const buried = telemetry();
    buried.frames[0].joints.LeftHand.pos = [0, 0.5, 0];
    expect(validatePoseContact(buried).violations.some((entry) => entry.code === 'limb_torso_overlap')).toBe(true);
    const collapsed = telemetry();
    for (const frame of collapsed.frames) {
      frame.contacts = [];
      for (const joint of Object.values(frame.joints)) joint.pos = [0, joint.pos[1], 0];
    }
    expect(validatePoseContact(collapsed).violations.some((entry) => entry.code === 'degenerate_silhouette')).toBe(
      true,
    );
  });

  it('rejects malformed or unordered telemetry instead of passing it vacuously', () => {
    expect(() => validatePoseContact({ frames: [] })).toThrow('non-empty');
    const input = telemetry();
    input.frames[1].frame = 1;
    expect(() => validatePoseContact(input)).toThrow('strictly increasing');
    const invalid = telemetry();
    invalid.frames[0].joints.LeftHand.quat = [0, 0, 0, 0];
    expect(() => validatePoseContact(invalid)).toThrow('degenerate');
  });
});
