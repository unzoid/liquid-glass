// Continuous corners: a squircle at smoothing 0.8125. A corner of radius r keeps a circular arc around its middle
// and eases into each edge over a transition that reaches (1 + s) r from the corner along that
// edge. A side that is too short for its full reach gives up smoothing on that side only, so a
// capsule's ends stay a half circle while its long sides still ease in (its shoulders).
//
// The curve is drawn in polar form around the arc's centre C (r in from both edges): rho = r on
// the arc, and over a transition a cubic Hermite from the arc to the edge's tangent line, plus
// two terms fitted to the Bezier transition (within 0.03% of r for any smoothing up to 0.8125).
const float SQUIRCLE = 0.8125;
const float HALF_PI = 1.5707963;
// The transition's terms below at s = SQUIRCLE, the smoothing of nearly every corner.
const float SQUIRCLE_PA = 0.932660263;
const float SQUIRCLE_INV_SPAN = 0.757316094;
const float SQUIRCLE_ROOT = 1.28847051;
const float SQUIRCLE_M1 = 1.38235843;
const float SQUIRCLE_K1 = -0.0616609565;
const float SQUIRCLE_K2 = 0.5811269;
// Upper bound on cot(SQUIRCLE_PA) = 0.74182541: when minor > major * this, psi < SQUIRCLE_PA
// is guaranteed so the point lies on the pure circular arc (skipping atan and transition).
const float SQUIRCLE_ARC_SLOPE = 0.742;

// A transition of smoothing s, at polar angle psi from the edge's own axis: rho / r and its
// derivative with psi. psi runs from the arc's end (pi/2 - pi/4 s) to the edge (pi/2 + atan s).
vec2 transition(float s, float psi) {
  bool squircle = abs(s - SQUIRCLE) < 1e-6;
  float pa = squircle ? SQUIRCLE_PA : HALF_PI - 0.7853982 * s;
  vec2 result = vec2(1.0, 0.0);
  if (s >= 1e-3 && psi > pa) {
    float invSpan, root, m1, k1, k2;
    if (squircle) {
      invSpan = SQUIRCLE_INV_SPAN;
      root = SQUIRCLE_ROOT;
      m1 = SQUIRCLE_M1;
      k1 = SQUIRCLE_K1;
      k2 = SQUIRCLE_K2;
    } else {
      float span = HALF_PI + atan(s) - pa;
      invSpan = 1.0 / span;
      root = sqrt(1.0 + s * s);
      m1 = s * root * span;
      float s2 = s * s;
      k1 = s2 * (-0.76417 + s * (0.00658 + s * (1.63745 - 0.77474 * s)));
      k2 = s2 * (0.29963 + s * (-0.15395 + s * (0.60184 + 0.57503 * s)));
    }
    float u = clamp((psi - pa) * invSpan, 0.0, 1.0);
    float u2 = u * u;
    float v = 1.0 - u;
    float rootMinus1 = root - 1.0;
    float hermite = 1.0 + u2 * ((3.0 - 2.0 * u) * rootMinus1 - v * m1);
    float dHermite = u * (6.0 * v * rootMinus1 + (3.0 * u - 2.0) * m1);
    float uv = u * v;
    float bump = uv * uv;
    float dBump = 2.0 * uv * (v - u);
    float value = hermite + k1 * bump + k2 * bump * u;
    float slope = dHermite + k1 * dBump + k2 * (dBump * u + bump);
    result = vec2(value, slope * invSpan);
  }
  return result;
}

// Where a point lies against a shape: in the frame of the corner that owns it (q: the point
// measured from that corner's arc centre, r in from both edges), with the corner's smoothing
// along each of its edges.
struct Corner {
  vec2 q;
  vec2 side;
  float r;
  float sTop;
  float sSide;
  float edge;
  float span2;
  // Field.r: the radius of the corner on the point's side of the centre
  float quadrant;
};

Corner cornerOf(vec2 p, vec4 box, vec4 radii, vec4 splits, float smoothing) {
  vec2 rel = p - box.xy;
  vec2 h = box.zw;
  // Each corner owns the part of the shape nearest it. Splits are precomputed per shape on the
  // CPU (0 on all sides for equal nonzero radii, proportional otherwise).
  float splitY = rel.x < 0.0 ? splits.x : splits.y;
  bool top = rel.y < splitY;
  float splitX = top ? splits.z : splits.w;
  bool left = rel.x < splitX;
  float r = left ? (top ? radii.x : radii.w) : (top ? radii.y : radii.z);
  float shareY = top ? splitY + h.y : h.y - splitY;
  float shareX = left ? splitX + h.x : h.x - splitX;
  Corner c;
  c.r = min(r, min(shareX, shareY));
  float qr = rel.x < 0.0 ? (rel.y < 0.0 ? radii.x : radii.w) : (rel.y < 0.0 ? radii.y : radii.z);
  c.quadrant = min(qr, min(h.x, h.y));
  float most = SQUIRCLE * clamp(smoothing, 0.0, 1.0);
  // Smoothing along the horizontal edge (it eases into the top or bottom) and the vertical one.
  if (c.r > 1e-3) {
    float invR = 1.0 / c.r;
    c.sTop = clamp(shareX * invR - 1.0, 0.0, most);
    c.sSide = clamp(shareY * invR - 1.0, 0.0, most);
  } else {
    c.sTop = 0.0;
    c.sSide = 0.0;
  }
  // Measured from the owning corner, not mirrored about the middle: a corner's region can
  // reach past the middle when it is the larger of the two on its side.
  c.side = vec2(left ? -1.0 : 1.0, top ? -1.0 : 1.0);
  c.q = rel * c.side - (h - c.r);
  c.edge = max(c.q.x, c.q.y) - c.r;
  c.span2 = dot(c.q, c.q);
  return c;
}

// The corner lies between the rays (1, -sSide) and (-sTop, 1).
bool inCurve(Corner c) {
  return c.r > 1e-3 && c.span2 > 1e-8 && c.q.y >= -c.sSide * c.q.x && c.q.x >= -c.sTop * c.q.y;
}

// Circular on the active half of the corner, or inside the squircle's pure circular arc middle.
bool onArc(Corner c) {
  bool useTop = c.q.y > c.q.x;
  float s = useTop ? c.sTop : c.sSide;
  bool arc = s < 1e-3;
  if (!arc && abs(s - SQUIRCLE) < 1e-6) {
    arc = useTop ? (c.q.x > c.q.y * SQUIRCLE_ARC_SLOPE) : (c.q.y > c.q.x * SQUIRCLE_ARC_SLOPE);
  }
  return arc;
}

// The curve in polar form around the arc's centre, at the point: rho and its slope relative to rho.
vec2 curveAt(Corner c) {
  bool useTop = c.q.y > c.q.x;
  float phi = atan(c.q.y, c.q.x);
  // The top's transition is measured from the x axis, the side's (mirrored) from the y axis.
  vec2 shape = transition(useTop ? c.sTop : c.sSide, useTop ? phi : HALF_PI - phi);
  return vec2(c.r * shape.x, (useTop ? shape.y : -shape.y) / shape.x);
}

// Signed distance and outward normal. Exact along the straight edges; in a corner, the distance to the
// curve along its normal, to first order, and never deeper than the nearest edge's line.
float cornerDistance(Corner c, float bezel, out vec2 normal) {
  normal = vec2(0.0, -1.0);
  float d = c.edge;
  if (inCurve(c)) {
    float invSpan = inversesqrt(c.span2);
    float span = c.span2 * invSpan;
    vec2 u = c.q * invSpan;
    if (onArc(c)) {
      normal = u * c.side;
      d = max(span - c.r, c.edge);
    } else {
      vec2 curve = curveAt(c);
      float invStretch = inversesqrt(1.0 + curve.y * curve.y);
      normal = (u - curve.y * vec2(-u.y, u.x)) * invStretch * c.side;
      d = max((span - curve.x) * invStretch, c.edge);
    }
  } else if (max(c.q.x, c.q.y) > 0.0) {
    // Beside one straight edge.
    normal = (c.q.x > c.q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) * c.side;
  } else {
    // Along the straight edges, lean towards every edge that is nearly as close, so the bend
    // turns smoothly around tight corners instead of folding along the diagonal.
    float diff = abs(c.q.x - c.q.y);
    float scale = max(bezel * 0.35, 1.0);
    if (diff > 18.0 * scale) {
      normal = (c.q.x > c.q.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) * c.side;
    } else {
      float other = exp(-diff / scale);
      vec2 w = c.q.x > c.q.y ? vec2(1.0, other) : vec2(other, 1.0);
      normal = (w * inversesqrt(1.0 + other * other)) * c.side;
    }
  }
  return d;
}

float coverage(float d) {
  // A soft pixel footprint in local units, including at fractional display scales.
  return 1.0 - smoothstep(-0.8 * uPixel, 0.8 * uPixel, d);
}

float coverageFast(float d, float invBand) {
  float t = clamp(d * invBand + 0.5, 0.0, 1.0);
  return 1.0 - t * t * (3.0 - 2.0 * t);
}

// Coverage of a thin stroke that fades from the boundary toward positive d. Average
// three nested strokes to approximate a smoothstep falloff across its width. Subtract
// the same silhouette each time so the stroke never overlaps the opposite side.
float rimCoverage(float d, float width) {
  float stroke = 0.0;
  if (d > -0.8 * uPixel && d < width + 0.8 * uPixel) {
    float invBand = 0.625 / uPixel;
    float inner = coverageFast(d - width * 0.173, invBand);
    float middle = coverageFast(d - width * 0.5, invBand);
    float outer = coverageFast(d - width * 0.827, invBand);
    stroke = max((7.0 * (inner + outer) + 16.0 * middle) * (1.0 / 30.0) - coverageFast(d, invBand), 0.0);
  }
  return stroke;
}
