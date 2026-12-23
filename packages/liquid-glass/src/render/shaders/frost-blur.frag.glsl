#version 300 es
// Frost, steps 2 and 3: one axis of a separable Gaussian over the cells, pairing adjacent taps
// via hardware linear filtering with pre-normalized weights so each fetch evaluates two taps.
precision highp float;
precision highp int;

uniform sampler2D uSource;
uniform vec2 uInvSize;
uniform vec2 uStep;
uniform float uCenterWeight;
uniform int uPairs;
// (offset in texels, normalized combined weight) for up to 8 tap pairs (16 discrete taps)
uniform vec2 uKernel[8];

out vec4 outColor;

void main() {
  vec2 uv = gl_FragCoord.xy * uInvSize;
  vec3 sum = textureLod(uSource, uv, 0.0).rgb * uCenterWeight;
  for (int i = 0; i < 8; i += 1) {
    if (i >= uPairs) break;
    vec2 delta = uStep * uKernel[i].x;
    sum += (textureLod(uSource, uv + delta, 0.0).rgb + textureLod(uSource, uv - delta, 0.0).rgb) * uKernel[i].y;
  }
  outColor = vec4(sum, 1.0);
}
