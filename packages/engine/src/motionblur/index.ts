// Package motionblur: clean-room IEC 61966-2-1 linear-light 180-degree shutter
// temporal supersampling with adaptive inter-frame luma MAD velocity gating.

export {
  buildDeterministicSeekScript,
  type FrameCaptureSource,
  type MotionBlurRenderStats,
  type RenderMotionBlurOptions,
  renderSceneWithMotionBlur,
  streamMotionBlurFrames,
} from './render';
export {
  DefaultAutoGateWidth,
  DefaultAutoMadThreshold,
  DefaultShutterAngle,
  type DownscaledLumaGrid,
  downsampleLumaGrid,
  lumaGridMad,
  type MotionBlurConfig,
  type MotionBlurMode,
  MotionBlurModes,
  parseMotionBlurMode,
  type ResolvedMotionBlurConfig,
  resolveMotionBlurConfig,
  type ShutterAlignment,
  shouldSupersampleFrame,
  shutterSampleTimes,
  type VelocityGateDecision,
  validateShutterAngle,
} from './shutter';
export {
  accumulateLinearRgb,
  LINEAR_LUT_SIZE,
  LINEAR_TO_SRGB_LUT,
  LinearFrameAccumulator,
  linearToSrgb,
  linearToSrgbFast,
  SRGB_TO_LINEAR_LUT,
  srgbToLinear,
} from './srgb';
