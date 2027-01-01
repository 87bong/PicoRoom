/**
 * PicoRoom Default Edit State, Curated Review Presets, One-Click Sets & Spline Math
 */

export const HSL_CHANNELS = [
  { id: 'red',     label: '빨강',  color: '#f25555' },
  { id: 'orange',  label: '주황',  color: '#f5923e' },
  { id: 'yellow',  label: '노랑',  color: '#f2d04e' },
  { id: 'green',   label: '초록',  color: '#4fc46d' },
  { id: 'aqua',    label: '청록',  color: '#3ec7c1' },
  { id: 'blue',    label: '파랑',  color: '#4d92f5' },
  { id: 'purple',  label: '보라',  color: '#9b6bf2' },
  { id: 'magenta', label: '자홍',  color: '#e85fa8' }
];

export function createDefaultEdit() {
  return {
    // Basic
    temperature: 0,    // -100 .. +100
    tint: 0,           // -100 .. +100
    exposure: 0,       // -3 .. +3 EV
    contrast: 0,       // -100 .. +100
    highlights: 0,     // -100 .. +100
    shadows: 0,        // -100 .. +100
    whites: 0,         // -100 .. +100
    blacks: 0,         // -100 .. +100
    vibrance: 0,       // -100 .. +100
    saturation: 0,     // -100 .. +100

    // Detail & Effects
    clarity: 0,        // -100 .. +100
    dehaze: 0,         // -100 .. +100
    sharpening: 0,     // 0 .. 100
    noiseReduction: 0, // 0 .. 100
    vignette: 0,       // -100 .. +100
    grain: 0,          // 0 .. 100

    // Tone curves (control points in [0..1])
    curves: {
      rgb: [[0, 0], [1, 1]],
      r:   [[0, 0], [1, 1]],
      g:   [[0, 0], [1, 1]],
      b:   [[0, 0], [1, 1]]
    },

    // 8-channel HSL mixer: [hue, sat, lum] each -100..+100
    hsl: HSL_CHANNELS.reduce((acc, ch) => {
      acc[ch.id] = [0, 0, 0];
      return acc;
    }, {}),

    // 3-Way Color Grading: { hue: 0..360, sat: 0..100, lum: -100..100 }
    grading: {
      shadows:    { hue: 0, sat: 0, lum: 0 },
      midtones:   { hue: 0, sat: 0, lum: 0 },
      highlights: { hue: 0, sat: 0, lum: 0 },
      balance: 0
    },

    // My Filter & .cube LUT
    myFilterId: null,
    myFilterStrength: 70,
    lutName: null,
    lutStrength: 80,

    // Crop & Transform
    crop: {
      x: 0, y: 0, w: 1, h: 1,
      aspect: 'free',
      straighten: 0,
      rotate90: 0, // 0, 1, 2, 3
      flipH: false,
      flipV: false
    }
  };
}

export function createDefaultMaskLayer(name = '선택 영역') {
  return {
    id: 'm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    name,
    visible: true,
    inverted: false,
    feather: 2,
    expand: 0, // -20 .. +20
    effect: 'none', // none | mosaic | blur | cutout | adjust
    mosaicSize: 18,
    blurStrength: 18,
    outlineEnabled: false,
    outlineStyle: 'solid', // solid | dashed
    outlineColor: '#ffffff',
    outlineWidth: 10,
    adjust: {
      exposure: 0,
      contrast: 0,
      temperature: 0,
      tint: 0,
      saturation: 0,
      clarity: 0,
      sharpening: 0
    },
    buffer: null // { width, height, data: Uint8ClampedArray }
  };
}

export function createDefaultWatermark(defaultText = 'blog.naver.com/10hsb04') {
  return {
    enabled: false,
    type: 'text', // text | image
    text: defaultText,
    fontSize: 28,
    color: '#ffffff',
    shadow: true,
    imageUrl: '',
    imageDataUrl: '',
    imageName: '',
    imageScale: 18, // % of image width
    opacity: 62,
    position: 'br', // tl,tc,tr,ml,mc,mr,bl,bc,br
    margin: 28,
    angle: 0,
    tile: false
  };
}

export function cloneEdit(edit) {
  return JSON.parse(JSON.stringify(edit));
}

export function isEditModified(edit) {
  const def = createDefaultEdit();
  return JSON.stringify(edit) !== JSON.stringify(def);
}

/** 8 curated review presets */
export const BUILTIN_PRESETS = [
  {
    id: 'builtin_clean_review',
    name: '깔끔 리뷰',
    badge: '제품·리뷰',
    swatch: 'linear-gradient(135deg,#e2e8f0,#94a3b8)',
    patch: { exposure: 0.25, contrast: 12, highlights: -18, shadows: 22, whites: 8, clarity: 14, sharpening: 20, vibrance: 10 }
  },
  {
    id: 'builtin_warm_cafe',
    name: '감성 카페',
    badge: '카페·디저트',
    swatch: 'linear-gradient(135deg,#f6d5a8,#c08552)',
    patch: { temperature: 16, tint: 4, exposure: 0.18, contrast: -6, highlights: -24, shadows: 28, blacks: 10, vibrance: 12, saturation: -4, grain: 10, grading: { shadows: { hue: 34, sat: 14, lum: 0 }, midtones: { hue: 38, sat: 8, lum: 0 }, highlights: { hue: 42, sat: 12, lum: 0 }, balance: 15 } }
  },
  {
    id: 'builtin_food_pop',
    name: '맛있는 음식',
    badge: '맛집·요리',
    swatch: 'linear-gradient(135deg,#fb923c,#ef4444)',
    patch: { temperature: 10, exposure: 0.22, contrast: 14, highlights: -15, shadows: 20, vibrance: 24, saturation: 6, clarity: 16, sharpening: 22, hsl: { red: [0, 12, 6], orange: [-4, 18, 8], yellow: [-6, 12, 5], green: [4, 10, 0] } }
  },
  {
    id: 'builtin_fresh_airy',
    name: '화사한 에어리',
    badge: '일상·뷰티',
    swatch: 'linear-gradient(135deg,#fef9c3,#bae6fd)',
    patch: { exposure: 0.42, contrast: -8, highlights: -22, shadows: 34, whites: 12, blacks: 8, vibrance: 8, clarity: -6, temperature: -4, tint: 6 }
  },
  {
    id: 'builtin_film_kodak',
    name: '필름 감성',
    badge: '스냅·여행',
    swatch: 'linear-gradient(135deg,#fde68a,#4f46e5)',
    patch: { temperature: 12, contrast: 10, highlights: -20, shadows: 18, blacks: 18, saturation: -8, vibrance: 14, grain: 24, vignette: -18, grading: { shadows: { hue: 195, sat: 18, lum: 0 }, midtones: { hue: 40, sat: 10, lum: 0 }, highlights: { hue: 45, sat: 16, lum: 0 }, balance: 10 } }
  },
  {
    id: 'builtin_crisp_product',
    name: '선명한 제품',
    badge: 'IT·언박싱',
    swatch: 'linear-gradient(135deg,#38bdf8,#1e293b)',
    patch: { temperature: -6, exposure: 0.12, contrast: 18, highlights: -12, shadows: 16, whites: 14, blacks: -8, dehaze: 12, clarity: 24, sharpening: 34, vibrance: 8 }
  },
  {
    id: 'builtin_vivid_travel',
    name: '청량 여행',
    badge: '풍경·하늘',
    swatch: 'linear-gradient(135deg,#2dd4bf,#2563eb)',
    patch: { temperature: -8, exposure: 0.1, contrast: 14, highlights: -28, shadows: 26, dehaze: 18, vibrance: 28, hsl: { aqua: [-8, 22, -4], blue: [-6, 24, -10], green: [10, 12, -4] } }
  },
  {
    id: 'builtin_classic_bw',
    name: '모던 흑백',
    badge: '무드·인물',
    swatch: 'linear-gradient(135deg,#f8fafc,#1e293b)',
    patch: { saturation: -100, contrast: 28, highlights: -18, shadows: 16, whites: 14, blacks: -12, clarity: 22, grain: 16, vignette: -22 }
  }
];

/** 3 One-click review workflow sets (preset + crop/export config!) */
export const REVIEW_SETS = [
  {
    id: 'set_naver_blog',
    name: '네이버 블로그 세트',
    desc: '깔끔 보정 · 1080px · JPG 90% · EXIF 제거',
    presetId: 'builtin_clean_review',
    exportCfg: { format: 'jpg', quality: 90, resizeMode: 'width', resizeValue: 1080, maxKb: 0, stripExif: true, suffix: '_blog' },
    cropAspect: null,
    autoCutout: false
  },
  {
    id: 'set_shop_square',
    name: '쇼핑몰 / 영수증 1:1',
    desc: '선명 제품 · 1:1 크롭 · 1000px · 500KB 제한',
    presetId: 'builtin_crisp_product',
    exportCfg: { format: 'jpg', quality: 88, resizeMode: 'width', resizeValue: 1000, maxKb: 500, stripExif: true, suffix: '_1x1' },
    cropAspect: '1:1',
    autoCutout: false
  },
  {
    id: 'set_png_sticker',
    name: '투명 PNG 스티커',
    desc: 'AI 자동 누끼 + 흰 외곽선 · PNG 저장',
    presetId: 'builtin_clean_review',
    exportCfg: { format: 'png', quality: 95, resizeMode: 'long', resizeValue: 1200, maxKb: 0, stripExif: true, suffix: '_sticker' },
    cropAspect: null,
    autoCutout: true
  }
];

export function applyPresetPatch(edit, patch) {
  const next = createDefaultEdit();
  if (edit && edit.crop) next.crop = JSON.parse(JSON.stringify(edit.crop));
  if (!patch) return next;
  const scalarKeys = [
    'temperature', 'tint', 'exposure', 'contrast', 'highlights', 'shadows',
    'whites', 'blacks', 'vibrance', 'saturation', 'clarity', 'dehaze',
    'sharpening', 'noiseReduction', 'vignette', 'grain', 'myFilterId', 'myFilterStrength', 'lutStrength'
  ];
  for (const k of scalarKeys) {
    if (patch[k] !== undefined) next[k] = patch[k];
  }
  if (patch.hsl) {
    for (const ch of Object.keys(patch.hsl)) {
      next.hsl[ch] = patch.hsl[ch].slice();
    }
  }
  if (patch.grading) {
    for (const z of ['shadows', 'midtones', 'highlights']) {
      if (patch.grading[z]) next.grading[z] = { ...patch.grading[z] };
    }
    if (patch.grading.balance !== undefined) next.grading.balance = patch.grading.balance;
  }
  if (patch.curves) {
    for (const c of ['rgb', 'r', 'g', 'b']) {
      if (patch.curves[c]) next.curves[c] = patch.curves[c].map((p) => [p[0], p[1]]);
    }
  }
  return next;
}

/**
 * Evaluates a monotone cubic spline (Fritsch-Carlson) for smooth Lightroom-style tone curves.
 * Returns a 256-entry Uint8Array lookup table.
 */
export function buildCurveLut256(points) {
  const lut = new Uint8Array(256);
  const pts = (points && points.length >= 2 ? points : [[0, 0], [1, 1]])
    .map((p) => [Math.max(0, Math.min(1, p[0])), Math.max(0, Math.min(1, p[1]))])
    .sort((a, b) => a[0] - b[0]);

  // Deduplicate nearly identical X
  const clean = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][0] - clean[clean.length - 1][0] > 0.002) clean.push(pts[i]);
  }
  const n = clean.length;
  if (n < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i;
    return lut;
  }

  const dx = new Float32Array(n - 1);
  const dy = new Float32Array(n - 1);
  const m = new Float32Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = clean[i + 1][0] - clean[i][0];
    dy[i] = clean[i + 1][1] - clean[i][1];
    m[i] = dy[i] / dx[i];
  }

  const c1 = new Float32Array(n);
  c1[0] = m[0];
  c1[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) c1[i] = 0;
    else c1[i] = (m[i - 1] + m[i]) * 0.5;
  }

  // Clamp tangents for monotonicity (prevents overshoot!)
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(m[i]) < 1e-6) {
      c1[i] = 0; c1[i + 1] = 0;
    } else {
      const a = c1[i] / m[i];
      const b = c1[i + 1] / m[i];
      const sq = a * a + b * b;
      if (sq > 9) {
        const tau = 3 / Math.sqrt(sq);
        c1[i] = tau * a * m[i];
        c1[i + 1] = tau * b * m[i];
      }
    }
  }

  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let y;
    if (x <= clean[0][0]) {
      y = clean[0][1];
    } else if (x >= clean[n - 1][0]) {
      y = clean[n - 1][1];
    } else {
      let k = 0;
      while (k < n - 2 && x > clean[k + 1][0]) k++;
      const h = dx[k];
      const t = (x - clean[k][0]) / h;
      const t2 = t * t, t3 = t2 * t;
      y = (2 * t3 - 3 * t2 + 1) * clean[k][1] +
          (t3 - 2 * t2 + t) * h * c1[k] +
          (-2 * t3 + 3 * t2) * clean[k + 1][1] +
          (t3 - t2) * h * c1[k + 1];
    }
    lut[i] = Math.max(0, Math.min(255, Math.round(y * 255)));
  }
  return lut;
}
