//! common: shared math constants and 2D rotation helper (MIT, adapted from gokayfem/shader-skills).

/// Mathematical constant pi.
const float PI = 3.14159265359;

/// Full circle constant 2*pi.
const float TAU = 6.28318530718;

/// 2D rotation matrix for angle a in radians.
/// @use rotating UVs, domain rotations, fBm octave decorrelation
mat2 rot2D(float a) {
  float s = sin(a);
  float c = cos(a);
  return mat2(c, -s, s, c);
}
