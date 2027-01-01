/**
 * PicoRoom WebGL2 60fps GPU Develop & Mask Compositor Engine
 */
import { HSL_CHANNELS, buildCurveLut256 } from './presets.js';

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const DEVELOP_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_img;
uniform sampler2D u_curve; // 256x1 RGBA (r,g,b,master)
uniform sampler2D u_myLut; // packed 3D LUT (size*size x size)
uniform float u_myLutSize;
uniform float u_myLutStrength;
uniform sampler2D u_cubeLut;
uniform float u_cubeLutSize;
uniform float u_cubeLutStrength;

uniform vec2 u_texel;
uniform float u_temp;
uniform float u_tint;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_whites;
uniform float u_blacks;
uniform float u_vibrance;
uniform float u_saturation;
uniform float u_clarity;
uniform float u_dehaze;
uniform float u_sharpening;
uniform float u_nr;
uniform float u_vignette;
uniform float u_grain;

uniform vec3 u_hsl[8]; // (hueShift, satShift, lumShift)
uniform vec3 u_gradeSh; // rgb offset
uniform vec3 u_gradeMd;
uniform vec3 u_gradeHi;
uniform float u_gradeBal;

// Transform (crop + straighten + flip + rotate90)
uniform vec4 u_crop; // x, y, w, h in rotated normalized space
uniform float u_straighten;
uniform int u_rot90;
uniform vec2 u_flip; // 1.0 or -1.0
uniform float u_srcAspect; // width / height after rot90
uniform float u_rawMode; // 1.0 when drawing 'Before' side of split

vec3 sampleLut3D(sampler2D lutTex, float sz, vec3 c) {
  c = clamp(c, 0.0, 1.0);
  float blueColor = c.b * (sz - 1.0);
  float slice0 = floor(blueColor);
  float slice1 = min(sz - 1.0, slice0 + 1.0);
  float frac = blueColor - slice0;

  float texW = sz * sz;
  float rx = (c.r * (sz - 1.0) + 0.5);
  float gy = (c.g * (sz - 1.0) + 0.5) / sz;

  vec2 uv0 = vec2((slice0 * sz + rx) / texW, gy);
  vec2 uv1 = vec2((slice1 * sz + rx) / texW, gy);
  vec3 c0 = texture(lutTex, uv0).rgb;
  vec3 c1 = texture(lutTex, uv1).rgb;
  return mix(c0, c1, frac);
}

vec3 rgbToHsl(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float d = mx - mn;
  float l = (mx + mn) * 0.5;
  float s = 0.0;
  float h = 0.0;
  if (d > 1e-5) {
    s = d / (1.0 - abs(2.0 * l - 1.0) + 1e-5);
    if (mx == c.r) h = mod((c.g - c.b) / d, 6.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h /= 6.0;
  }
  return vec3(h, clamp(s, 0.0, 1.0), l);
}

float hue2rgb(float p, float q, float t) {
  if (t < 0.0) t += 1.0;
  if (t > 1.0) t -= 1.0;
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}

vec3 hslToRgb(vec3 hsl) {
  float h = fract(hsl.x), s = hsl.y, l = hsl.z;
  if (s <= 1e-5) return vec3(l);
  float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
  float p = 2.0 * l - q;
  return vec3(
    hue2rgb(p, q, h + 1.0 / 3.0),
    hue2rgb(p, q, h),
    hue2rgb(p, q, h - 1.0 / 3.0)
  );
}

float hueDist(float h, float center) {
  float d = abs(h - center);
  return min(d, 1.0 - d);
}

vec2 applyTransform(vec2 uv) {
  // uv in [0,1] of cropped output (top-left origin normalized inside JS upload via flipY)
  vec2 p = vec2(u_crop.x + uv.x * u_crop.z, u_crop.y + uv.y * u_crop.w);

  // Straighten around center preserving aspect
  if (abs(u_straighten) > 0.0001) {
    vec2 centered = p - 0.5;
    centered.x *= u_srcAspect;
    float cs = cos(-u_straighten);
    float sn = sin(-u_straighten);
    centered = vec2(centered.x * cs - centered.y * sn, centered.x * sn + centered.y * cs);
    centered.x /= u_srcAspect;
    p = centered + 0.5;
  }

  // Flip
  if (u_flip.x < 0.0) p.x = 1.0 - p.x;
  if (u_flip.y < 0.0) p.y = 1.0 - p.y;

  // Rotate 90 steps clockwise (inverse mapping)
  if (u_rot90 == 1) p = vec2(p.y, 1.0 - p.x);
  else if (u_rot90 == 2) p = vec2(1.0 - p.x, 1.0 - p.y);
  else if (u_rot90 == 3) p = vec2(1.0 - p.y, p.x);
  return p;
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

void main() {
  vec2 suv = applyTransform(v_uv);
  if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) {
    outColor = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  }

  vec4 src = texture(u_img, suv);
  if (u_rawMode > 0.5) {
    outColor = src;
    return;
  }

  vec3 c = src.rgb;
  float alpha = src.a;

  // 1) Noise Reduction (edge-preserving lightweight 5-tap bilateral)
  if (u_nr > 0.01) {
    float r = 1.5;
    vec3 s1 = texture(u_img, clamp(suv + vec2(u_texel.x * r, 0.0), 0.0, 1.0)).rgb;
    vec3 s2 = texture(u_img, clamp(suv - vec2(u_texel.x * r, 0.0), 0.0, 1.0)).rgb;
    vec3 s3 = texture(u_img, clamp(suv + vec2(0.0, u_texel.y * r), 0.0, 1.0)).rgb;
    vec3 s4 = texture(u_img, clamp(suv - vec2(0.0, u_texel.y * r), 0.0, 1.0)).rgb;
    float sig = 0.03 + u_nr * 0.14;
    float w1 = exp(-dot(s1 - c, s1 - c) / sig);
    float w2 = exp(-dot(s2 - c, s2 - c) / sig);
    float w3 = exp(-dot(s3 - c, s3 - c) / sig);
    float w4 = exp(-dot(s4 - c, s4 - c) / sig);
    vec3 avg = (c + s1 * w1 + s2 * w2 + s3 * w3 + s4 * w4) / (1.0 + w1 + w2 + w3 + w4);
    c = mix(c, avg, u_nr * 0.72);
  }

  // 2) Exposure & White Balance
  c *= exp2(u_exposure);
  c.r *= 1.0 + u_temp * 0.24 + u_tint * 0.06;
  c.g *= 1.0 - u_tint * 0.16;
  c.b *= 1.0 - u_temp * 0.24 + u_tint * 0.06;
  c = clamp(c, 0.0, 1.0);

  // 3) Dehaze (subtle dark-channel contrast & saturation boost)
  if (abs(u_dehaze) > 0.001) {
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float d = u_dehaze * 0.35;
    c = clamp((c - 0.5) * (1.0 + d * 0.55) + 0.5 - d * 0.18 * (1.0 - lum), 0.0, 1.0);
    float mx = max(c.r, max(c.g, c.b));
    c = mix(vec3(lum), c, 1.0 + d * 0.25 * (1.0 - mx * 0.3));
  }

  // 4) Highlights / Shadows / Whites / Blacks
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float shMask = pow(1.0 - clamp(lum, 0.0, 1.0), 2.1);
  float hiMask = pow(clamp(lum, 0.0, 1.0), 2.1);
  float blMask = pow(1.0 - clamp(lum, 0.0, 1.0), 4.0);
  float whMask = pow(clamp(lum, 0.0, 1.0), 4.0);

  c += c * (u_shadows * 0.65 * shMask);
  c += (1.0 - c) * (u_shadows * 0.22 * shMask);
  c += (u_highlights * 0.55 * hiMask) * (0.25 + 0.75 * lum);
  c += (u_whites * 0.34 * whMask);
  c += (u_blacks * 0.28 * blMask);
  c = clamp(c, 0.0, 1.0);

  // 5) Contrast (smooth S-curve around mid-gray)
  if (abs(u_contrast) > 0.001) {
    float k = 1.0 + u_contrast * 0.65;
    c = clamp((c - 0.5) * k + 0.5, 0.0, 1.0);
    vec3 scurve = c * c * (3.0 - 2.0 * c);
    c = mix(c, scurve, clamp(u_contrast * 0.25, -0.22, 0.28));
  }

  // 6) Tone Curve (RGB master + per-channel R/G/B)
  float cr = texture(u_curve, vec2(clamp(c.r, 0.0, 1.0), 0.5)).r;
  float cg = texture(u_curve, vec2(clamp(c.g, 0.0, 1.0), 0.5)).g;
  float cb = texture(u_curve, vec2(clamp(c.b, 0.0, 1.0), 0.5)).b;
  c.r = texture(u_curve, vec2(cr, 0.5)).a;
  c.g = texture(u_curve, vec2(cg, 0.5)).a;
  c.b = texture(u_curve, vec2(cb, 0.5)).a;

  // 7) 8-Band HSL Mixer
  vec3 hsl = rgbToHsl(c);
  if (hsl.y > 0.01) {
    // Centers for R, O, Y, G, A, B, P, M on [0..1]
    float centers[8] = float[8](0.0, 0.083, 0.167, 0.333, 0.5, 0.65, 0.76, 0.88);
    float widths[8]  = float[8](0.085, 0.075, 0.085, 0.13, 0.11, 0.12, 0.10, 0.10);
    float hDelta = 0.0, sDelta = 0.0, lDelta = 0.0;
    for (int i = 0; i < 8; i++) {
      float d = hueDist(hsl.x, centers[i]);
      if (d < widths[i]) {
        float w = cos((d / widths[i]) * 1.5707963);
        w = w * w;
        hDelta += u_hsl[i].x * w;
        sDelta += u_hsl[i].y * w;
        lDelta += u_hsl[i].z * w;
      }
    }
    if (abs(hDelta) + abs(sDelta) + abs(lDelta) > 0.0001) {
      hsl.x = fract(hsl.x + hDelta * 0.085);
      hsl.y = clamp(hsl.y * (1.0 + sDelta * 0.85), 0.0, 1.0);
      hsl.z = clamp(hsl.z + lDelta * 0.25 * (0.2 + 0.8 * hsl.y), 0.0, 1.0);
      c = hslToRgb(hsl);
    }
  }

  // 8) 3-Way Color Grading
  float gl = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float bal = 0.5 - u_gradeBal * 0.28;
  float gwSh = clamp(1.0 - gl / max(0.08, bal), 0.0, 1.0);
  float gwHi = clamp((gl - bal) / max(0.08, 1.0 - bal), 0.0, 1.0);
  float gwMd = max(0.0, 1.0 - gwSh - gwHi);
  c = clamp(c + u_gradeSh * gwSh * 0.26 + u_gradeMd * gwMd * 0.24 + u_gradeHi * gwHi * 0.26, 0.0, 1.0);

  // 9) Galaxy MyFilter 3D LUT + External .cube 3D LUT
  if (u_myLutSize > 1.0 && u_myLutStrength > 0.001) {
    vec3 lutC = sampleLut3D(u_myLut, u_myLutSize, c);
    c = mix(c, lutC, u_myLutStrength);
  }
  if (u_cubeLutSize > 1.0 && u_cubeLutStrength > 0.001) {
    vec3 lutC = sampleLut3D(u_cubeLut, u_cubeLutSize, c);
    c = mix(c, lutC, u_cubeLutStrength);
  }

  // 10) Vibrance & Saturation
  float luma2 = dot(c, vec3(0.2126, 0.7152, 0.0722));
  if (abs(u_vibrance) > 0.001) {
    float mx = max(c.r, max(c.g, c.b));
    float mn = min(c.r, min(c.g, c.b));
    float curSat = mx - mn;
    float amt = u_vibrance * (1.0 - curSat) * 1.15;
    c = clamp(mix(vec3(luma2), c, 1.0 + amt), 0.0, 1.0);
  }
  if (abs(u_saturation) > 0.001) {
    c = clamp(mix(vec3(luma2), c, 1.0 + u_saturation), 0.0, 1.0);
  }

  // 11) Clarity (mid-radius local contrast) & Sharpening (fine unsharp mask)
  if (abs(u_clarity) > 0.001) {
    vec2 rad = u_texel * 5.0;
    vec3 blur = (
      texture(u_img, clamp(suv + vec2(rad.x, 0.0), 0.0, 1.0)).rgb +
      texture(u_img, clamp(suv - vec2(rad.x, 0.0), 0.0, 1.0)).rgb +
      texture(u_img, clamp(suv + vec2(0.0, rad.y), 0.0, 1.0)).rgb +
      texture(u_img, clamp(suv - vec2(0.0, rad.y), 0.0, 1.0)).rgb
    ) * 0.25;
    float hp = dot(src.rgb - blur, vec3(0.2126, 0.7152, 0.0722));
    float midGate = 1.0 - abs(luma2 * 2.0 - 1.0);
    c = clamp(c + hp * u_clarity * 1.45 * (0.35 + 0.65 * midGate), 0.0, 1.0);
  }

  if (u_sharpening > 0.001) {
    vec3 b = (
      texture(u_img, clamp(suv + vec2(u_texel.x, 0.0), 0.0, 1.0)).rgb +
      texture(u_img, clamp(suv - vec2(u_texel.x, 0.0), 0.0, 1.0)).rgb +
      texture(u_img, clamp(suv + vec2(0.0, u_texel.y), 0.0, 1.0)).rgb +
      texture(u_img, clamp(suv - vec2(0.0, u_texel.y), 0.0, 1.0)).rgb
    ) * 0.25;
    c = clamp(c + (src.rgb - b) * (u_sharpening * 1.6), 0.0, 1.0);
  }

  // 12) Vignette
  if (abs(u_vignette) > 0.001) {
    vec2 dv = v_uv - 0.5;
    float dist = length(dv * vec2(1.0, 1.0));
    float vig = smoothstep(0.28, 0.86, dist);
    c *= 1.0 + u_vignette * 0.78 * vig;
    c = clamp(c, 0.0, 1.0);
  }

  // 13) Film Grain
  if (u_grain > 0.001) {
    float g = (hash(v_uv * vec2(1920.0, 1080.0)) - 0.5) * u_grain * 0.16;
    c = clamp(c + g, 0.0, 1.0);
  }

  outColor = vec4(c, alpha);
}`;

const BLUR_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_tex;
uniform vec2 u_dir; // texel step * direction
uniform float u_radius;

void main() {
  if (u_radius < 0.5) {
    outColor = texture(u_tex, v_uv);
    return;
  }
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  float sigma = max(0.8, u_radius * 0.45);
  int taps = 8;
  for (int i = -8; i <= 8; i++) {
    float fi = float(i) * (u_radius / float(taps));
    float w = exp(-(fi * fi) / (2.0 * sigma * sigma));
    acc += texture(u_tex, clamp(v_uv + u_dir * fi, 0.0, 1.0)) * w;
    wsum += w;
  }
  outColor = acc / wsum;
}`;

const MASK_MORPH_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_mask;
uniform vec2 u_texel;
uniform float u_radius; // >0 dilate, <0 erode
uniform float u_invert;

void main() {
  float ar = abs(u_radius);
  float val = texture(u_mask, v_uv).r;
  if (ar >= 0.5) {
    float isDilate = u_radius > 0.0 ? 1.0 : 0.0;
    float best = val;
    for (int i = 0; i < 16; i++) {
      float ang = float(i) * 0.39269908;
      vec2 d = vec2(cos(ang), sin(ang)) * u_texel;
      float s1 = texture(u_mask, clamp(v_uv + d * ar, 0.0, 1.0)).r;
      float s2 = texture(u_mask, clamp(v_uv + d * ar * 0.55, 0.0, 1.0)).r;
      if (isDilate > 0.5) best = max(best, max(s1, s2));
      else best = min(best, min(s1, s2));
    }
    val = best;
  }
  if (u_invert > 0.5) val = 1.0 - val;
  outColor = vec4(val, val, val, 1.0);
}`;

const MASK_APPLY_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_base;
uniform sampler2D u_blur;
uniform sampler2D u_mask;      // soft feathered mask
uniform sampler2D u_outerMask; // dilated mask for outline
uniform vec2 u_resolution;
uniform int u_effect;          // 0=mosaic, 1=blur, 2=cutout, 3=adjust
uniform float u_mosaicPx;
uniform float u_outlineOn;
uniform float u_outlineDashed;
uniform vec3 u_outlineColor;
uniform float u_outlineWidth;

// Local adjustments
uniform float u_locExp;
uniform float u_locCon;
uniform float u_locTemp;
uniform float u_locTint;
uniform float u_locSat;
uniform float u_locClarity;

void main() {
  vec4 base = texture(u_base, v_uv);
  float m = clamp(texture(u_mask, v_uv).r, 0.0, 1.0);

  if (u_effect == 0) {
    // Mosaic
    float block = max(2.0, u_mosaicPx);
    vec2 cell = (floor(v_uv * u_resolution / block) + 0.5) * block / u_resolution;
    vec4 mos = texture(u_base, clamp(cell, 0.0, 1.0));
    outColor = mix(base, mos, m);
  } else if (u_effect == 1) {
    // Blur / Out-focusing
    vec4 bl = texture(u_blur, v_uv);
    outColor = mix(base, bl, m);
  } else if (u_effect == 2) {
    // Transparent PNG cutout (+ optional solid/dashed outline!)
    if (u_outlineOn > 0.5 && u_outlineWidth > 0.2) {
      float outer = texture(u_outerMask, v_uv).r;
      float ring = clamp(outer - m, 0.0, 1.0);
      float dashKeep = 1.0;
      if (u_outlineDashed > 0.5) {
        vec2 px = v_uv * u_resolution;
        float period = max(12.0, u_outlineWidth * 3.0);
        float d = mod(px.x + px.y, period) / period;
        dashKeep = d < 0.52 ? 1.0 : 0.0;
      }
      float outAlpha = max(base.a * m, ring * dashKeep);
      vec3 col = mix(u_outlineColor, base.rgb, clamp(m / max(0.001, outAlpha), 0.0, 1.0));
      outColor = vec4(col * step(0.001, outAlpha), outAlpha);
    } else {
      float outAlpha = base.a * m;
      outColor = vec4(base.rgb * step(0.001, outAlpha), outAlpha);
    }
  } else {
    // Local Lightroom color adjustment
    vec3 c = base.rgb;
    c *= exp2(u_locExp);
    c.r *= 1.0 + u_locTemp * 0.24 + u_locTint * 0.06;
    c.g *= 1.0 - u_locTint * 0.16;
    c.b *= 1.0 - u_locTemp * 0.24 + u_locTint * 0.06;
    c = clamp(c, 0.0, 1.0);
    if (abs(u_locCon) > 0.001) {
      c = clamp((c - 0.5) * (1.0 + u_locCon * 0.6) + 0.5, 0.0, 1.0);
    }
    if (abs(u_locSat) > 0.001) {
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = clamp(mix(vec3(l), c, 1.0 + u_locSat), 0.0, 1.0);
    }
    if (abs(u_locClarity) > 0.001) {
      vec3 bl = texture(u_blur, v_uv).rgb;
      c = clamp(c + (c - bl) * u_locClarity * 1.1, 0.0, 1.0);
    }
    outColor = vec4(mix(base.rgb, c, m), base.a);
  }
}`;

const BLIT_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_tex;
uniform sampler2D u_before;
uniform float u_split; // <0 disabled, 0..1 divider x
void main() {
  vec4 res = (u_split >= 0.0 && v_uv.x < u_split) ? texture(u_before, v_uv) : texture(u_tex, v_uv);
  outColor = vec4(res.rgb * res.a, res.a);
}`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('GLSL compile error: ' + info);
  }
  return sh;
}

function createProgram(gl, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error('GLSL link error: ' + gl.getProgramInfoLog(prog));
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function hexToRgbNorm(hex) {
  const h = (hex || '#ffffff').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function gradeWheelToRgb(wheel) {
  const sat = (wheel && wheel.sat ? wheel.sat : 0) / 100;
  const hue = ((wheel && wheel.hue ? wheel.hue : 0) * Math.PI) / 180;
  const lum = (wheel && wheel.lum ? wheel.lum : 0) / 100;
  const r = Math.cos(hue) * sat;
  const g = Math.cos(hue - 2.0943951) * sat;
  const b = Math.cos(hue + 2.0943951) * sat;
  return [r + lum * 0.45, g + lum * 0.45, b + lum * 0.45];
}

export class PicoWebGLEngine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      premultipliedAlpha: true,
      alpha: true,
      preserveDrawingBuffer: true,
      antialias: true
    });
    if (!gl) throw new Error('WebGL2를 지원하지 않는 환경입니다.');
    this.gl = gl;

    // Fullscreen quad
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.progDevelop = createProgram(gl, DEVELOP_FRAG);
    this.progBlur = createProgram(gl, BLUR_FRAG);
    this.progMorph = createProgram(gl, MASK_MORPH_FRAG);
    this.progMaskApply = createProgram(gl, MASK_APPLY_FRAG);
    this.progBlit = createProgram(gl, BLIT_FRAG);

    this.srcTex = null;
    this.srcW = 0;
    this.srcH = 0;

    this.curveTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.myLutTex = null;
    this.myLutSize = 0;
    this.cubeLutTex = null;
    this.cubeLutSize = 0;

    this.fbos = {};
  }

  _bindQuad(prog) {
    const gl = this.gl;
    gl.useProgram(prog);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }

  _ensureFbo(name, w, h) {
    const gl = this.gl;
    const cur = this.fbos[name];
    if (cur && cur.w === w && cur.h === h) return cur;
    if (cur) {
      gl.deleteTexture(cur.tex);
      gl.deleteFramebuffer(cur.fb);
    }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const entry = { fb, tex, w, h };
    this.fbos[name] = entry;
    return entry;
  }

  setImage(imgEl) {
    const gl = this.gl;
    if (this.srcTex) gl.deleteTexture(this.srcTex);
    this.srcTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, imgEl);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.srcW = imgEl.naturalWidth || imgEl.width;
    this.srcH = imgEl.naturalHeight || imgEl.height;
  }

  _uploadLut(slot, lutObj) {
    const gl = this.gl;
    const texKey = slot === 'my' ? 'myLutTex' : 'cubeLutTex';
    const szKey = slot === 'my' ? 'myLutSize' : 'cubeLutSize';
    if (this[texKey]) { gl.deleteTexture(this[texKey]); this[texKey] = null; }
    if (!lutObj || !lutObj.data) { this[szKey] = 0; return; }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, lutObj.size * lutObj.size, lutObj.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutObj.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this[texKey] = tex;
    this[szKey] = lutObj.size;
  }

  setMyFilterLut(lutObj) { this._uploadLut('my', lutObj); }
  setCubeLut(lutObj) { this._uploadLut('cube', lutObj); }

  _uploadCurve(curves) {
    const gl = this.gl;
    const lr = buildCurveLut256(curves.r);
    const lg = buildCurveLut256(curves.g);
    const lb = buildCurveLut256(curves.b);
    const lm = buildCurveLut256(curves.rgb);
    const data = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      data[i * 4] = lr[i];
      data[i * 4 + 1] = lg[i];
      data[i * 4 + 2] = lb[i];
      data[i * 4 + 3] = lm[i];
    }
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  _uploadMaskTex(buffer) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, buffer.width, buffer.height, 0, gl.RED, gl.UNSIGNED_BYTE, buffer.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  getOutputDimensions(edit, fullViewUncropped = false) {
    const rot = ((edit.crop.rotate90 || 0) % 4 + 4) % 4;
    const baseW = (rot === 1 || rot === 3) ? this.srcH : this.srcW;
    const baseH = (rot === 1 || rot === 3) ? this.srcW : this.srcH;
    if (fullViewUncropped) return { w: baseW, h: baseH, baseW, baseH };
    const w = Math.max(1, Math.round(baseW * edit.crop.w));
    const h = Math.max(1, Math.round(baseH * edit.crop.h));
    return { w, h, baseW, baseH };
  }

  render(edit, masks = [], opts = {}) {
    if (!this.srcTex) return;
    const gl = this.gl;
    const {
      split = -1,
      sideBySide = false,
      sideGap = 8,
      showUncropped = false,
      overrideWidth = 0,
      overrideHeight = 0
    } = opts;

    const dims = this.getOutputDimensions(edit, showUncropped);
    const outW = overrideWidth || dims.w;
    const outH = overrideHeight || dims.h;
    const canvasW = sideBySide ? outW * 2 + sideGap : outW;
    const canvasH = outH;
    if (this.canvas.width !== canvasW || this.canvas.height !== canvasH) {
      this.canvas.width = canvasW;
      this.canvas.height = canvasH;
    }

    const fboA = this._ensureFbo('a', outW, outH);
    const fboB = this._ensureFbo('b', outW, outH);
    const needBefore = split >= 0 || sideBySide;
    const fboBefore = needBefore ? this._ensureFbo('before', outW, outH) : null;

    this._uploadCurve(edit.curves);

    // Helper for running develop shader into target FBO
    const runDevelop = (targetFbo, rawMode) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo.fb);
      gl.viewport(0, 0, outW, outH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const p = this.progDevelop;
      this._bindQuad(p);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.srcTex);
      gl.uniform1i(gl.getUniformLocation(p, 'u_img'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
      gl.uniform1i(gl.getUniformLocation(p, 'u_curve'), 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.myLutTex || this.curveTex);
      gl.uniform1i(gl.getUniformLocation(p, 'u_myLut'), 2);
      gl.uniform1f(gl.getUniformLocation(p, 'u_myLutSize'), this.myLutTex ? this.myLutSize : 0);
      gl.uniform1f(gl.getUniformLocation(p, 'u_myLutStrength'), (edit.myFilterStrength || 0) / 100);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.cubeLutTex || this.curveTex);
      gl.uniform1i(gl.getUniformLocation(p, 'u_cubeLut'), 3);
      gl.uniform1f(gl.getUniformLocation(p, 'u_cubeLutSize'), this.cubeLutTex ? this.cubeLutSize : 0);
      gl.uniform1f(gl.getUniformLocation(p, 'u_cubeLutStrength'), (edit.lutStrength || 0) / 100);

      gl.uniform2f(gl.getUniformLocation(p, 'u_texel'), 1 / Math.max(1, this.srcW), 1 / Math.max(1, this.srcH));
      gl.uniform1f(gl.getUniformLocation(p, 'u_temp'), edit.temperature / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_tint'), edit.tint / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_exposure'), edit.exposure);
      gl.uniform1f(gl.getUniformLocation(p, 'u_contrast'), edit.contrast / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_highlights'), edit.highlights / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_shadows'), edit.shadows / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_whites'), edit.whites / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_blacks'), edit.blacks / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_vibrance'), edit.vibrance / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_saturation'), edit.saturation / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_clarity'), edit.clarity / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_dehaze'), edit.dehaze / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_sharpening'), edit.sharpening / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_nr'), edit.noiseReduction / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_vignette'), edit.vignette / 100);
      gl.uniform1f(gl.getUniformLocation(p, 'u_grain'), edit.grain / 100);

      const hslArr = new Float32Array(24);
      HSL_CHANNELS.forEach((ch, idx) => {
        const v = edit.hsl[ch.id] || [0, 0, 0];
        hslArr[idx * 3] = v[0] / 100;
        hslArr[idx * 3 + 1] = v[1] / 100;
        hslArr[idx * 3 + 2] = v[2] / 100;
      });
      gl.uniform3fv(gl.getUniformLocation(p, 'u_hsl'), hslArr);

      gl.uniform3fv(gl.getUniformLocation(p, 'u_gradeSh'), gradeWheelToRgb(edit.grading.shadows));
      gl.uniform3fv(gl.getUniformLocation(p, 'u_gradeMd'), gradeWheelToRgb(edit.grading.midtones));
      gl.uniform3fv(gl.getUniformLocation(p, 'u_gradeHi'), gradeWheelToRgb(edit.grading.highlights));
      gl.uniform1f(gl.getUniformLocation(p, 'u_gradeBal'), (edit.grading.balance || 0) / 100);

      const cx = showUncropped ? 0 : edit.crop.x;
      const cy = showUncropped ? 0 : (1 - edit.crop.y - edit.crop.h); // WebGL bottom-up UV
      const cw = showUncropped ? 1 : edit.crop.w;
      const ch = showUncropped ? 1 : edit.crop.h;
      gl.uniform4f(gl.getUniformLocation(p, 'u_crop'), cx, cy, cw, ch);
      gl.uniform1f(gl.getUniformLocation(p, 'u_straighten'), ((edit.crop.straighten || 0) * Math.PI) / 180);
      gl.uniform1i(gl.getUniformLocation(p, 'u_rot90'), ((edit.crop.rotate90 || 0) % 4 + 4) % 4);
      gl.uniform2f(gl.getUniformLocation(p, 'u_flip'), edit.crop.flipH ? -1 : 1, edit.crop.flipV ? -1 : 1);
      gl.uniform1f(gl.getUniformLocation(p, 'u_srcAspect'), dims.baseW / Math.max(1, dims.baseH));
      gl.uniform1f(gl.getUniformLocation(p, 'u_rawMode'), rawMode ? 1 : 0);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    runDevelop(fboA, false);
    if (fboBefore) runDevelop(fboBefore, true);

    // Mask layer compositing (ping-pong fboA <-> fboB)
    let curFbo = fboA;
    let nxtFbo = fboB;
    const activeMasks = (masks || []).filter((m) => m.visible && m.effect !== 'none' && m.buffer && m.buffer.data);

    if (activeMasks.length > 0) {
      const mFbo1 = this._ensureFbo('m1', outW, outH);
      const mFbo2 = this._ensureFbo('m2', outW, outH);
      const mOuter = this._ensureFbo('mOut', outW, outH);
      const bTemp = this._ensureFbo('bTmp', outW, outH);
      const bFinal = this._ensureFbo('bFin', outW, outH);
      const scaleRatio = Math.max(outW, outH) / 1024;

      for (const layer of activeMasks) {
        const rawMaskTex = this._uploadMaskTex(layer.buffer);

        // 1) Morphological expand/contract + invert
        gl.bindFramebuffer(gl.FRAMEBUFFER, mFbo1.fb);
        gl.viewport(0, 0, outW, outH);
        this._bindQuad(this.progMorph);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, rawMaskTex);
        gl.uniform1i(gl.getUniformLocation(this.progMorph, 'u_mask'), 0);
        gl.uniform2f(gl.getUniformLocation(this.progMorph, 'u_texel'), 1 / outW, 1 / outH);
        gl.uniform1f(gl.getUniformLocation(this.progMorph, 'u_radius'), (layer.expand || 0) * scaleRatio);
        gl.uniform1f(gl.getUniformLocation(this.progMorph, 'u_invert'), layer.inverted ? 1 : 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // 2) Feathering (separable blur on mask)
        const featherR = (layer.feather || 0) * scaleRatio;
        let softMaskTex = mFbo1.tex;
        if (featherR >= 0.5) {
          this._runBlurPass(mFbo1.tex, mFbo2, 1 / outW, 0, featherR);
          this._runBlurPass(mFbo2.tex, mFbo1, 0, 1 / outH, featherR);
          softMaskTex = mFbo1.tex;
        }

        // 3) Optional dilated outer mask for PNG cutout outline
        let outerMaskTex = softMaskTex;
        const needOutline = layer.effect === 'cutout' && layer.outlineEnabled && layer.outlineWidth > 0;
        if (needOutline) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, mOuter.fb);
          gl.viewport(0, 0, outW, outH);
          this._bindQuad(this.progMorph);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, softMaskTex);
          gl.uniform1i(gl.getUniformLocation(this.progMorph, 'u_mask'), 0);
          gl.uniform2f(gl.getUniformLocation(this.progMorph, 'u_texel'), 1 / outW, 1 / outH);
          gl.uniform1f(gl.getUniformLocation(this.progMorph, 'u_radius'), layer.outlineWidth * scaleRatio);
          gl.uniform1f(gl.getUniformLocation(this.progMorph, 'u_invert'), 0);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          outerMaskTex = mOuter.tex;
        }

        // 4) Optional image blur buffer for blur/bokeh or local clarity
        let blurTex = curFbo.tex;
        if (layer.effect === 'blur' && (layer.blurStrength || 0) > 0) {
          const br = Math.max(1, layer.blurStrength * scaleRatio * 1.1);
          this._runBlurPass(curFbo.tex, bTemp, 1 / outW, 0, br);
          this._runBlurPass(bTemp.tex, bFinal, 0, 1 / outH, br);
          blurTex = bFinal.tex;
        } else if (layer.effect === 'adjust' && Math.abs(layer.adjust.clarity || 0) > 0.5) {
          this._runBlurPass(curFbo.tex, bTemp, 1 / outW, 0, 6 * scaleRatio);
          this._runBlurPass(bTemp.tex, bFinal, 0, 1 / outH, 6 * scaleRatio);
          blurTex = bFinal.tex;
        }

        // 5) Apply masked effect into nxtFbo
        gl.bindFramebuffer(gl.FRAMEBUFFER, nxtFbo.fb);
        gl.viewport(0, 0, outW, outH);
        const pa = this.progMaskApply;
        this._bindQuad(pa);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, curFbo.tex);
        gl.uniform1i(gl.getUniformLocation(pa, 'u_base'), 0);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, blurTex);
        gl.uniform1i(gl.getUniformLocation(pa, 'u_blur'), 1);

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, softMaskTex);
        gl.uniform1i(gl.getUniformLocation(pa, 'u_mask'), 2);

        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, outerMaskTex);
        gl.uniform1i(gl.getUniformLocation(pa, 'u_outerMask'), 3);

        gl.uniform2f(gl.getUniformLocation(pa, 'u_resolution'), outW, outH);
        const effId = layer.effect === 'mosaic' ? 0 : layer.effect === 'blur' ? 1 : layer.effect === 'cutout' ? 2 : 3;
        gl.uniform1i(gl.getUniformLocation(pa, 'u_effect'), effId);
        gl.uniform1f(gl.getUniformLocation(pa, 'u_mosaicPx'), (layer.mosaicSize || 18) * scaleRatio);
        gl.uniform1f(gl.getUniformLocation(pa, 'u_outlineOn'), needOutline ? 1 : 0);
        gl.uniform1f(gl.getUniformLocation(pa, 'u_outlineDashed'), layer.outlineStyle === 'dashed' ? 1 : 0);
        gl.uniform3fv(gl.getUniformLocation(pa, 'u_outlineColor'), hexToRgbNorm(layer.outlineColor));
        gl.uniform1f(gl.getUniformLocation(pa, 'u_outlineWidth'), (layer.outlineWidth || 0) * scaleRatio);

        const a = layer.adjust || {};
        gl.uniform1f(gl.getUniformLocation(pa, 'u_locExp'), a.exposure || 0);
        gl.uniform1f(gl.getUniformLocation(pa, 'u_locCon'), (a.contrast || 0) / 100);
        gl.uniform1f(gl.getUniformLocation(pa, 'u_locTemp'), (a.temperature || 0) / 100);
        gl.uniform1f(gl.getUniformLocation(pa, 'u_locTint'), (a.tint || 0) / 100);
        gl.uniform1f(gl.getUniformLocation(pa, 'u_locSat'), (a.saturation || 0) / 100);
        gl.uniform1f(gl.getUniformLocation(pa, 'u_locClarity'), (a.clarity || 0) / 100);

        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.deleteTexture(rawMaskTex);

        const tmp = curFbo; curFbo = nxtFbo; nxtFbo = tmp;
      }
    }

    // Final blit to canvas screen framebuffer (supports after / before / split / side-by-side)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._bindQuad(this.progBlit);
    if (sideBySide && fboBefore) {
      gl.viewport(0, 0, canvasW, canvasH);
      gl.clearColor(0.067, 0.075, 0.09, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.uniform1i(gl.getUniformLocation(this.progBlit, 'u_tex'), 0);
      gl.uniform1i(gl.getUniformLocation(this.progBlit, 'u_before'), 1);
      gl.uniform1f(gl.getUniformLocation(this.progBlit, 'u_split'), -1.0);

      // Left half: Original
      gl.viewport(0, 0, outW, outH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fboBefore.tex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fboBefore.tex);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Right half: Edited
      gl.viewport(outW + sideGap, 0, outW, outH);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, curFbo.tex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, curFbo.tex);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else {
      gl.viewport(0, 0, outW, outH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, curFbo.tex);
      gl.uniform1i(gl.getUniformLocation(this.progBlit, 'u_tex'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, fboBefore ? fboBefore.tex : curFbo.tex);
      gl.uniform1i(gl.getUniformLocation(this.progBlit, 'u_before'), 1);
      gl.uniform1f(gl.getUniformLocation(this.progBlit, 'u_split'), split);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  _runBlurPass(srcTex, dstFbo, dx, dy, radius) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo.fb);
    gl.viewport(0, 0, dstFbo.w, dstFbo.h);
    this._bindQuad(this.progBlur);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(gl.getUniformLocation(this.progBlur, 'u_tex'), 0);
    gl.uniform2f(gl.getUniformLocation(this.progBlur, 'u_dir'), dx, dy);
    gl.uniform1f(gl.getUniformLocation(this.progBlur, 'u_radius'), radius);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  sampleHistogramRgba(maxDim = 220, rightHalfOnly = false) {
    const sx = rightHalfOnly ? Math.floor(this.canvas.width / 2) : 0;
    const sw = rightHalfOnly ? Math.max(1, this.canvas.width - sx) : this.canvas.width;
    const sh = this.canvas.height;
    const c = document.createElement('canvas');
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    c.width = Math.max(16, Math.round(sw * scale));
    c.height = Math.max(16, Math.round(sh * scale));
    const ctx = c.getContext('2d');
    ctx.drawImage(this.canvas, sx, 0, sw, sh, 0, 0, c.width, c.height);
    return ctx.getImageData(0, 0, c.width, c.height).data;
  }
}

/**
 * Draws a text or PNG logo watermark onto a 2D canvas context.
 */
export function drawWatermarkOnCanvas(ctx, width, height, wm, wmImgEl) {
  if (!wm || !wm.enabled) return;
  const alpha = Math.max(0, Math.min(1, (wm.opacity ?? 62) / 100));
  if (alpha <= 0.01) return;

  const scale = width / 1080;
  const margin = (wm.margin ?? 28) * scale;
  const angle = ((wm.angle || 0) * Math.PI) / 180;

  ctx.save();
  ctx.globalAlpha = alpha;

  const drawSingle = (cx, cy) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    if (wm.type === 'image' && wmImgEl && wmImgEl.naturalWidth > 0) {
      const targetW = width * Math.max(0.03, Math.min(0.8, (wm.imageScale || 18) / 100));
      const targetH = targetW * (wmImgEl.naturalHeight / wmImgEl.naturalWidth);
      ctx.drawImage(wmImgEl, -targetW * 0.5, -targetH * 0.5, targetW, targetH);
    } else if (wm.text) {
      const fpx = Math.max(10, Math.round((wm.fontSize || 28) * scale));
      ctx.font = `600 ${fpx}px "Malgun Gothic", "Pretendard", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (wm.shadow) {
        ctx.shadowColor = 'rgba(0,0,0,0.65)';
        ctx.shadowBlur = Math.max(2, fpx * 0.2);
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = Math.max(1, fpx * 0.06);
      }
      ctx.fillStyle = wm.color || '#ffffff';
      ctx.fillText(wm.text, 0, 0);
    }
    ctx.restore();
  };

  if (wm.tile) {
    const stepX = Math.max(140 * scale, width / 3.2);
    const stepY = Math.max(110 * scale, height / 3.2);
    for (let y = stepY * 0.45; y < height + stepY * 0.2; y += stepY) {
      const rowOffset = Math.floor(y / stepY) % 2 === 0 ? 0 : stepX * 0.5;
      for (let x = -stepX * 0.2 + rowOffset; x < width + stepX * 0.4; x += stepX) {
        drawSingle(x, y);
      }
    }
  } else {
    let measureW = 0, measureH = 0;
    if (wm.type === 'image' && wmImgEl && wmImgEl.naturalWidth > 0) {
      measureW = width * ((wm.imageScale || 18) / 100);
      measureH = measureW * (wmImgEl.naturalHeight / wmImgEl.naturalWidth);
    } else {
      const fpx = Math.max(10, Math.round((wm.fontSize || 28) * scale));
      ctx.font = `600 ${fpx}px "Malgun Gothic", "Pretendard", sans-serif`;
      measureW = ctx.measureText(wm.text || '').width;
      measureH = fpx * 1.2;
    }
    const pos = wm.position || 'br';
    const x = pos.endsWith('l') ? margin + measureW * 0.5 : pos.endsWith('r') ? width - margin - measureW * 0.5 : width * 0.5;
    const y = pos.startsWith('t') ? margin + measureH * 0.5 : pos.startsWith('b') ? height - margin - measureH * 0.5 : height * 0.5;
    drawSingle(x, y);
  }
  ctx.restore();
}
