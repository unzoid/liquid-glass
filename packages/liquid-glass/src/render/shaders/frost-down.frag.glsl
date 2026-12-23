#version 300 es
// Frost, step 1: average the backdrop over one cell (a few CSS px) per texel. Colors are
// averaged as color^gamma: above 1 the average leans to the lighter detail (light glass), below
// 1 to the darker (dark glass), which keeps the frost from looking muddy.
precision highp float;
precision highp int;

uniform sampler2D uSource;
uniform vec2 uSourceSize;
// source texels per cell
uniform float uCell;
// samples per axis
uniform int uTaps;
uniform float uGamma;

out vec4 outColor;

vec3 sampleAt(vec2 uv, vec3 gamma) {
  vec3 texel = textureLod(uSource, uv, 0.0).rgb;
  return pow(max(texel, vec3(0.0)), gamma);
}

void main() {
  vec2 invSource = 1.0 / uSourceSize;
  float fTaps = float(uTaps);
  vec2 stepUv = (uCell / fTaps) * invSource;
  vec2 startUv = (gl_FragCoord.xy - 0.5) * uCell * invSource + 0.5 * stepUv;
  vec3 gamma = vec3(uGamma);
  vec3 sum = vec3(0.0);
  // Static bounds let the compiler unroll the grid without local coordinate arrays.
  // Keep the samples in row-major order and the macro on one line for minification.
#define GRID(N) for (int y = 0; y < N; y += 1) for (int x = 0; x < N; x += 1) sum += sampleAt(startUv + vec2(float(x), float(y)) * stepUv, gamma)
  if (uTaps == 1) { sum = sampleAt(startUv, gamma); }
  else if (uTaps == 2) { GRID(2); }
  else if (uTaps == 3) { GRID(3); }
  else if (uTaps == 4) { GRID(4); }
  else if (uTaps == 5) { GRID(5); }
  else if (uTaps == 6) { GRID(6); }
  else if (uTaps == 7) { GRID(7); }
  else { GRID(8); }
#undef GRID
  // Glass reads only the frost's color, so its alpha stays opaque.
  outColor = vec4(sum * (1.0 / (fTaps * fTaps)), 1.0);
}
