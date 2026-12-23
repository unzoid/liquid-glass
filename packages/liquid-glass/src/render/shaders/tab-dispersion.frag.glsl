#version 300 es
precision highp float;

// The input is the premultiplied bar seen through a lifted tab or segment.
// Only the transmitted image disperses. Reflections sit on the glass surface.
uniform sampler2D uBar;
uniform sampler2D uBackdrop;
uniform vec4 uFragToLocal;
uniform vec4 uLocalToBackdrop;
uniform vec2 uOrigin;
uniform vec4 uBox; // centre, half extents in local points
uniform vec4 uRadii;
uniform vec4 uSplits;
uniform float uSmoothing;
uniform vec2 uLight;
uniform vec4 uLighting;
uniform vec4 uOptics;
uniform bool uSegment;
uniform float uLift;
uniform float uOpacity;
uniform float uPixel;
out vec4 outColor;

#include "corners.glsl"
#include "lighting.glsl"

vec3 readLayer(vec2 uv, vec2 background) {
  vec4 glass = textureLod(uBar, uv, 0.0);
  // A ray leaving the bar lands on the page, including any text outside it.
  if (glass.a < 1.0) glass.rgb += (1.0 - glass.a) * textureLod(uBackdrop, background, 0.0).rgb;
  return glass.rgb;
}

void main() {
  vec2 texel = gl_FragCoord.xy - uOrigin;
  vec4 base = texelFetch(uBar, ivec2(texel), 0);
  vec2 p = gl_FragCoord.xy * uFragToLocal.xy + uFragToLocal.zw;
  // Most of the bar is outside the lens even before evaluating its corner frame.
  vec2 outLens = abs(p - uBox.xy) - uBox.zw;
  float edgeLimit = HAIRLINE_WIDTH + uPixel;
  if (max(outLens.x, outLens.y) < edgeLimit) {
    // Follow the same continuous shoulders as the refracted selection, even mid-stretch.
    float radius = min(uBox.z, uBox.w);
    Corner lens = cornerOf(p, uBox, uRadii, uSplits, uSmoothing);
    vec2 n = vec2(0.0);
    float depth = -cornerDistance(lens, 0.0, n);
    const float spectralDepth = 0.4;
    const float band = 14.0;
    if (depth > 0.0 && depth < band) {
      // Rotate the sampling axis 15 degrees before exchanging x and y.
      // Across the top the red image trails to the right, along the left
      // side it trails down. The order reverses at the opposite edge.
      vec2 axis = mat2(-0.258819, 0.965926, 0.965926, 0.258819) * n;
      // At full lift the outer samples reach 1/19 of the lens diameter.
      vec2 stepLocal = axis * (2.0 * radius * uLift / (19.0 * 3.0));
      vec2 invSize = 1.0 / vec2(textureSize(uBar, 0));
      vec2 uv = texel * invSize;
      vec2 stepUV = stepLocal * invSize / uFragToLocal.xy;
      vec2 bg = p * uLocalToBackdrop.xy + uLocalToBackdrop.zw;
      vec2 stepBG = stepLocal * uLocalToBackdrop.xy;

      // Seven equally spaced images with triangular spectral responses.
      // Reuse the centre read. Both sides contribute to green.
      vec3 sum = vec3(0.0, base.g * 3.0, 0.0);
      vec3 warm1 = readLayer(uv + stepUV, bg + stepBG);
      vec3 cool1 = readLayer(uv - stepUV, bg - stepBG);
      sum += vec3(warm1.r, 2.0 * (warm1.g + cool1.g), cool1.b);
      vec3 warm2 = readLayer(uv + 2.0 * stepUV, bg + 2.0 * stepBG);
      vec3 cool2 = readLayer(uv - 2.0 * stepUV, bg - 2.0 * stepBG);
      sum += vec3(2.0 * warm2.r, warm2.g + cool2.g, 2.0 * cool2.b);
      vec3 warm3 = readLayer(uv + 3.0 * stepUV, bg + 3.0 * stepBG);
      vec3 cool3 = readLayer(uv - 3.0 * stepUV, bg - 3.0 * stepBG);
      sum += vec3(3.0 * warm3.r, 0.0, 3.0 * cool3.b);
      // UiUi's control foreground fades across a fixed 14-point edge band.
      float falloff = depth * (1.0 / band);
      float weight = (1.0 - falloff) * smoothstep(0.0, uPixel, depth);
      base.rgb = mix(base.rgb, base.a * sum * vec3(1.0 / 6.0, 1.0 / 9.0, 1.0 / 6.0), weight * uLift);
    }
    // Tabs keep the transmitted colours. Only the segment takes the thumb's face tint.
    vec2 fade = uSegment ? vec2(0.24, 0.65) : vec2(0.16, spectralDepth);
    if (depth > -edgeLimit && depth < radius * fade.y) {
      float face = coverage(-depth);
      float t = max(depth, 0.0) / max(radius, 1.0);
      if (face > 0.0) {
        vec3 seen = base.rgb / max(base.a, 1e-4);
        vec3 lit = uSegment ? thumbFace(seen, n, t, false) : seen;
        lit = finishThumb(lit, n, -depth, false);
        float weight = face * uLift * (1.0 - smoothstep(fade.x, fade.y, t));
        base.rgb = mix(base.rgb, base.a * lit, weight);
      }
      float edge = thumbHairline(p, n, -depth) * (1.0 - face) * uLift;
      base = mix(base, vec4(0.0, 0.0, 0.0, 1.0), edge);
    }
  }
  outColor = base * uOpacity;
}
