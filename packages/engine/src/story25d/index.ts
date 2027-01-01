/** Public API for the zero-GPU 2.5D precomputed-joint story pipeline. */

export { layerShift, StoryBonePairs, sampleCamera, sampleCharacterPose } from './joint-track';
export type { Story25dCompileResult, Story25dFrame } from './stage-compiler';
export { bakeStory25d, compileStory25d, validateStory25dBundle } from './stage-compiler';
export type {
  Story25dDocument,
  StoryAudioCue,
  StoryCameraKey,
  StoryCharacter,
  StoryGaze,
  StoryGesture,
  StoryGestureName,
  StoryJoint,
  StoryJointKeyframe,
  StoryLayer,
  StoryPosture,
  StoryPostureName,
} from './types';
export { parseStory25d, Story25dSchemaVersion, StoryGestures, StoryPostures, validateStory25d } from './types';
