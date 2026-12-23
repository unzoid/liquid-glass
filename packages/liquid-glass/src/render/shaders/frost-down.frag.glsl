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

void main() {
  vec2 invSource = 1.0 / uSourceSize;
  float fTaps = float(uTaps);
  vec2 stepUv = (uCell / fTaps) * invSource;
  vec2 startUv = (gl_FragCoord.xy - 0.5) * uCell * invSource + 0.5 * stepUv;
  vec3 gamma = vec3(uGamma);
  vec3 sum = vec3(0.0);
  float v = startUv.y;
  for (int y = 0; y < 8; y += 1) {
    if (y >= uTaps) break;
    float u = startUv.x;
    for (int x = 0; x < 8; x += 1) {
      if (x >= uTaps) break;
      vec3 texel = textureLod(uSource, vec2(u, v), 0.0).rgb;
      sum += pow(max(texel, vec3(0.0)), gamma);
      u += stepUv.x;
    }
    v += stepUv.y;
  }
  // Glass reads only the frost's color, so its alpha stays opaque.
  outColor = vec4(sum * (1.0 / (fTaps * fTaps)), 1.0);
}
