/** Public Wave 12 offline cinematic optics and thermal VFX entry point. */
export { createCinematicDoF, dofPullCurve } from './cinematic-dof.js';
export {
  CINEMATIC_DOF_FRAG,
  CINEMATIC_DOF_SHADER,
  CINEMATIC_DOF_VERT,
} from './cinematic-dof-shader.js';
export { createFireFx, createThermalPlume, FIRE_FX_VARIANTS } from './fire-fx.js';
export { createStackPlume, stackKinds } from './stack-plume.js';
export {
  EMBER_FRAG,
  EMBER_VERT,
  FIRE_VOLUME_FRAG,
  FIRE_VOLUME_VERT,
  LAVA_FRAG,
  LAVA_VERT,
} from './fire-shaders.js';
