//! dither: Bayer 4x4 ordered matrix and quantized ordered dithering (MIT, OnSet / shader-skills).

/// Returns normalized 4x4 Bayer ordered threshold in [0, 1) for integer pixel coordinates.
/// @use retro pixel art, iso-lowpoly-dither-3d postprocessing, banding reduction
float bayer4x4(vec2 pixelCoord) {
  vec2 p = mod(floor(pixelCoord), 4.0);
  int x = int(p.x);
  int y = int(p.y);
  int idx = y * 4 + x;
  if (idx == 0) return 0.0 / 16.0;
  if (idx == 1) return 8.0 / 16.0;
  if (idx == 2) return 2.0 / 16.0;
  if (idx == 3) return 10.0 / 16.0;
  if (idx == 4) return 12.0 / 16.0;
  if (idx == 5) return 4.0 / 16.0;
  if (idx == 6) return 14.0 / 16.0;
  if (idx == 7) return 6.0 / 16.0;
  if (idx == 8) return 3.0 / 16.0;
  if (idx == 9) return 11.0 / 16.0;
  if (idx == 10) return 1.0 / 16.0;
  if (idx == 11) return 9.0 / 16.0;
  if (idx == 12) return 15.0 / 16.0;
  if (idx == 13) return 7.0 / 16.0;
  if (idx == 14) return 13.0 / 16.0;
  return 5.0 / 16.0;
}

/// Applies Bayer 4x4 ordered dithering and color-level quantization to an RGB color.
/// @use stylized quantized post-processing, print/retro aesthetic
vec3 bayerDither(vec3 col, vec2 fragCoord, float levels, float strength) {
  float threshold = bayer4x4(fragCoord) - 0.5;
  float q = max(levels, 2.0);
  vec3 shifted = clamp(col + (threshold * strength) / q, 0.0, 1.0);
  return floor(shifted * q + 0.5) / q;
}
