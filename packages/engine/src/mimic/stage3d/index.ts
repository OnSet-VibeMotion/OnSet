/** Public API for clean-room video-to-Blender Stage3D reconstruction. */
export { type BlenderStageScriptOptions, generateBlenderStageScript } from './blender-stage-script';
export {
  runStage3dBuild,
  type Stage3dBlenderStatus,
  type Stage3dBuildOptions,
  type Stage3dBuildResult,
} from './build';
export {
  type CameraPointError,
  type CameraSolveOptions,
  type FocalBounds,
  type LeaveOneOutEntry,
  type LeaveOneOutReport,
  leaveOneOutCheck,
  type StageCameraSolution,
  type StageCorrespondence,
  solveStageCamera,
} from './camera-solve';
export {
  applyPhonePost,
  buildPhonePostFilter,
  type PhonePostOptions,
  type PhonePostPreset,
  PhonePostPresets,
  type PhonePostResult,
} from './phone-post';
export {
  type AnchorConfidence,
  buildStage3dPlan,
  type Stage3dInput,
  type Stage3dLightsDocument,
  type Stage3dPlan,
  type StageAnchorInput,
  type StageAnchorPlan,
  type StageLightInput,
  type StageLightPlan,
  type StageLightType,
  type StageRoomInput,
  type StageRoomPlan,
  stage3dLightsDocument,
} from './scale-plan';
export type { ImageSize, Matrix3, ProjectionMatrix, Vec2, Vec3, Vec4 } from './types';
