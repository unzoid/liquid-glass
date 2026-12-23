#version 300 es
// Paints one display list item: a rounded, bordered box, its outer box-shadows, or a bitmap,
// clipped by its chain of (rounded) clips. Output is premultiplied, blended ONE, 1 - SRC_ALPHA.
precision highp float;
precision highp int;

in vec4 vPos;
in vec2 vUv;
flat in vec4 vGeom;
flat in vec4 vRadii;
flat in vec4 vPaint;
flat in vec4 vExtra;
flat in vec4 vSubRadii;
flat in vec4 vInk;
flat in vec4 vClipBox;
flat in vec4 vClipRadii;
flat in vec3 vBaseSigma;
flat in ivec4 vMeta;

uniform highp sampler2D uScroll;
uniform highp sampler2D uClips;
uniform sampler2D uPage[4];

out vec4 outColor;

// Signed distance to a rounded box centred at the origin, radii clockwise from the top left
// (y grows downwards).
float roundedBox(vec2 p, vec2 halfSize, vec4 radii) {
  float radius = p.x < 0.0 ? (p.y < 0.0 ? radii.x : radii.w) : (p.y < 0.0 ? radii.y : radii.z);
  radius = min(radius, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + radius;
  return (q.x > 0.0 && q.y > 0.0 ? length(q) : max(q.x, q.y)) - radius;
}

float cover(float d) {
  return clamp(0.5 - d * vGeom.w, 0.0, 1.0);
}

// Abramowitz-Stegun erf: the share of a Gaussian blob past a straight edge.
float gaussianEdge(float x) {
  float a = abs(x) * 0.70710678;
  float t = 1.0 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  float t2 = t * t;
  float e = 1.0 - 1.0 / (t2 * t2);
  return 0.5 * (1.0 + sign(x) * e);
}

vec2 scrollOffset(int index) {
  return texelFetch(uScroll, ivec2(index & 1023, index >> 10), 0).xy;
}

float clipCoverage(vec2 p) {
  float amount = cover(roundedBox(p - vClipBox.xy, vClipBox.zw, vClipRadii));
  if (amount <= 0.0) return 0.0;
  int index = vMeta.z;
  for (int depth = 1; depth < 8; depth += 1) {
    if (index < 0) break;
    ivec2 at = ivec2((index & 255) * 3, index >> 8);
    vec4 rect = texelFetch(uClips, at, 0);
    vec4 radii = texelFetch(uClips, at + ivec2(1, 0), 0);
    vec4 link = texelFetch(uClips, at + ivec2(2, 0), 0);
    vec2 shift = scrollOffset(int(link.x + 0.5)) - vBaseSigma.xy;
    vec2 halfC = rect.zw * 0.5;
    amount *= cover(roundedBox(p - rect.xy - shift - halfC, halfC, radii));
    if (amount <= 0.0) return 0.0;
    index = int(link.y + (link.y < 0.0 ? -0.5 : 0.5));
  }
  return amount;
}

void main() {
  vec2 halfSize = vGeom.xy;
  vec2 p = vPos.zw;
  int kind = vMeta.x;
  int flags = vMeta.w;
  vec4 color;
  if (kind == 1) {
    vec2 uv = clamp(vUv, vPaint.xy, vPaint.zw);
    // Sampler arrays require constant indices in GLSL ES 3.00. The choice is flat
    // over each quad, and every atlas page has only level zero and linear filtering.
    int page = (flags >> 2) & 3;
    if (page == 0) color = textureLod(uPage[0], uv, 0.0);
    else if (page == 1) color = textureLod(uPage[1], uv, 0.0);
    else if (page == 2) color = textureLod(uPage[2], uv, 0.0);
    else color = textureLod(uPage[3], uv, 0.0);
    if (!any(notEqual(color, vec4(0.0)))) discard;
    // Most bitmaps (text runs) are square: no rounded box to cover.
    if ((flags & 1) != 0) color *= cover(roundedBox(p, halfSize, vRadii));
  } else if (kind == 2) {
    float outer = cover(roundedBox(p, halfSize, vRadii));
    // An outer shadow only shows outside the border box it belongs to.
    if (outer >= 1.0) discard;
    float d = roundedBox(p - vExtra.xy, vExtra.zw, vSubRadii);
    float shade = (flags & 2) != 0 ? 1.0 - gaussianEdge(d * vBaseSigma.z) : cover(d);
    color = vInk * (shade * (1.0 - outer));
  } else {
    float outer = cover(roundedBox(p, halfSize, vRadii));
    if (outer <= 0.0) discard;
    vec4 fill = vPaint * outer;
    if ((flags & 2) != 0) {
      float inner = vExtra.z > 0.0 && vExtra.w > 0.0
        ? cover(roundedBox(p - vExtra.xy, vExtra.zw, vSubRadii))
        : 0.0;
      vec4 ring = vInk * max(outer - inner, 0.0);
      color = ring + fill * (1.0 - ring.a);
    } else {
      color = fill;
    }
  }
  // Empty bitmap texels and the masked centre of an outer shadow stay zero
  // under every clip. Avoid the chain of dependent texture reads there.
  float clipped = 1.0;
  if (vMeta.y != 0 && any(notEqual(color, vec4(0.0)))) clipped = clipCoverage(vPos.xy);
  outColor = color * (vGeom.z * clipped);
}
