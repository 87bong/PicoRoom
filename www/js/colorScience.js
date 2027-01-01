/**
 * PicoRoom Color Science Engine
 * - sRGB <-> Linear <-> XYZ <-> CIE L*a*b*
 * - Galaxy My Filter: Reference color/tone statistics extraction + 17^3 3D LUT builder
 * - One-click Auto Tone & Auto WB (ideal for dull RAW files)
 * - .cube 3D LUT parser
 * - RGB + Luminance histogram computation
 */

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c) {
  const x = clamp(c, 0, 1);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

export function rgbToLab(r, g, b) {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  // D65 sRGB -> XYZ
  let x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  let y = (0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl) / 1.00000;
  let z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883;

  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787037 * t + 16 / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

export function labToRgb(L, a, b) {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  const fi = (t) => {
    const t3 = t * t * t;
    return t3 > 0.008856 ? t3 : (t - 16 / 116) / 7.787037;
  };
  const x = 0.95047 * fi(fx);
  const y = 1.00000 * fi(fy);
  const z = 1.08883 * fi(fz);

  const rl =  3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const gl = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
  const bl =  0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  return [linearToSrgb(rl), linearToSrgb(gl), linearToSrgb(bl)];
}

function computeStats(data, width, height) {
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 16000)));
  const Ls = [];
  let sumL = 0, sumA = 0, sumB = 0;
  let sumL2 = 0, sumA2 = 0, sumB2 = 0;
  let n = 0;

  // Tonal buckets: shadows (L < 38), mids (38..72), highs (> 72)
  const buckets = [
    { n: 0, a: 0, b: 0 },
    { n: 0, a: 0, b: 0 },
    { n: 0, a: 0, b: 0 }
  ];

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const idx = (y * width + x) * 4;
      if (data[idx + 3] < 128) continue;
      const [L, a, b] = rgbToLab(data[idx] / 255, data[idx + 1] / 255, data[idx + 2] / 255);
      Ls.push(L);
      sumL += L; sumA += a; sumB += b;
      sumL2 += L * L; sumA2 += a * a; sumB2 += b * b;
      n++;
      const bi = L < 38 ? 0 : L <= 72 ? 1 : 2;
      buckets[bi].n++;
      buckets[bi].a += a;
      buckets[bi].b += b;
    }
  }

  if (n < 16) {
    return {
      mean: [50, 0, 0],
      std: [22, 12, 12],
      quantilesL: Array.from({ length: 17 }, (_, i) => (i / 16) * 100),
      tones: [
        [0, 0],
        [0, 0],
        [0, 0]
      ]
    };
  }

  Ls.sort((u, v) => u - v);
  const quantilesL = [];
  for (let i = 0; i <= 16; i++) {
    const pos = Math.min(Ls.length - 1, Math.floor((i / 16) * (Ls.length - 1)));
    quantilesL.push(Ls[pos]);
  }

  const mL = sumL / n, mA = sumA / n, mB = sumB / n;
  const sL = Math.sqrt(Math.max(1, sumL2 / n - mL * mL));
  const sA = Math.sqrt(Math.max(1, sumA2 / n - mA * mA));
  const sB = Math.sqrt(Math.max(1, sumB2 / n - mB * mB));

  const tones = buckets.map((bk) => (bk.n > 20 ? [bk.a / bk.n, bk.b / bk.n] : [mA, mB]));
  return { mean: [mL, mA, mB], std: [sL, sA, sB], quantilesL, tones };
}

/**
 * Extracts a compact Galaxy My Filter color/tone profile from a reference ImageData.
 */
export function extractMyFilterProfile(imageData, name = '마이필터', thumbDataUrl = '') {
  const stats = computeStats(imageData.data, imageData.width, imageData.height);
  return {
    id: 'mf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    name,
    thumb: thumbDataUrl,
    createdAt: new Date().toISOString(),
    stats
  };
}

function interpQuantile(q, val) {
  // Finds normalized position u in [0,1] for L value in sorted quantiles q
  if (val <= q[0]) return 0;
  const last = q.length - 1;
  if (val >= q[last]) return 1;
  for (let i = 0; i < last; i++) {
    if (val >= q[i] && val <= q[i + 1]) {
      const span = q[i + 1] - q[i];
      return span < 1e-4 ? i / last : (i + (val - q[i]) / span) / last;
    }
  }
  return 0.5;
}

function sampleQuantile(q, u) {
  const x = clamp(u, 0, 1) * (q.length - 1);
  const i = Math.floor(x);
  const j = Math.min(q.length - 1, i + 1);
  const t = x - i;
  return q[i] * (1 - t) + q[j] * t;
}

/**
 * Builds a 17x17x17 3D LUT packed into a 289x17 RGBA Uint8Array texture
 * transferring a reference My Filter profile onto a source image (or identity neutral when srcStats is omitted).
 */
export function buildMyFilterLut3D(refProfile, srcStats = null) {
  const size = 17;
  const ref = refProfile && refProfile.stats ? refProfile.stats : null;
  const texData = new Uint8Array(size * size * size * 4);

  // Use neutral photographic baseline when srcStats isn't provided (makes MyFilter reusable directly!)
  const sMean = srcStats ? srcStats.mean : [50, 0, 0];
  const sStd = srcStats ? srcStats.std : [24, 14, 14];
  const sQ = srcStats ? srcStats.quantilesL : Array.from({ length: 17 }, (_, i) => (i / 16) * 100);
  const sTones = srcStats ? srcStats.tones : [[0, 0], [0, 0], [0, 0]];

  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        let ro = r / (size - 1);
        let go = g / (size - 1);
        let bo = b / (size - 1);

        if (ref) {
          let [L, a, bb] = rgbToLab(ro, go, bo);

          // 1) Tonal curve blend (quantile matching mixed gently with Reinhard mean/std)
          const u = interpQuantile(sQ, L);
          const qMappedL = sampleQuantile(ref.quantilesL, u);
          const rMappedL = ref.mean[0] + (L - sMean[0]) * clamp(ref.std[0] / sStd[0], 0.62, 1.35);
          const targetL = qMappedL * 0.45 + rMappedL * 0.55;
          L = clamp(L * 0.32 + targetL * 0.68, 0, 100);

          // 2) Chroma scale with natural protection (prevents neon skin/food)
          const scaleA = clamp(ref.std[1] / sStd[1], 0.68, 1.32);
          const scaleB = clamp(ref.std[2] / sStd[2], 0.68, 1.32);

          // 3) Smooth tonal tint shift (shadow / midtone / highlight Lab offsets)
          const wSh = clamp(1 - L / 50, 0, 1);
          const wHi = clamp((L - 50) / 50, 0, 1);
          const wMd = Math.max(0, 1 - wSh - wHi);
          const shiftA =
            wSh * (ref.tones[0][0] - sTones[0][0]) +
            wMd * (ref.tones[1][0] - sTones[1][0]) +
            wHi * (ref.tones[2][0] - sTones[2][0]);
          const shiftB =
            wSh * (ref.tones[0][1] - sTones[0][1]) +
            wMd * (ref.tones[1][1] - sTones[1][1]) +
            wHi * (ref.tones[2][1] - sTones[2][1]);

          // Gentle roll-off near pure black/white so blacks stay clean and whites stay crisp
          const chromaGate = Math.sin(clamp(L / 100, 0, 1) * Math.PI);
          const dampShiftA = clamp(shiftA * 0.72, -18, 18) * (0.25 + 0.75 * chromaGate);
          const dampShiftB = clamp(shiftB * 0.72, -20, 20) * (0.25 + 0.75 * chromaGate);

          a = clamp((a - sMean[1]) * scaleA + sMean[1] + dampShiftA, -100, 100);
          bb = clamp((bb - sMean[2]) * scaleB + sMean[2] + dampShiftB, -100, 100);

          [ro, go, bo] = labToRgb(L, a, bb);
        }

        // Packed layout: width = size*size (x = b*size + r), height = size (y = g)
        const px = b * size + r;
        const py = g;
        const oi = (py * size * size + px) * 4;
        texData[oi] = Math.round(clamp(ro, 0, 1) * 255);
        texData[oi + 1] = Math.round(clamp(go, 0, 1) * 255);
        texData[oi + 2] = Math.round(clamp(bo, 0, 1) * 255);
        texData[oi + 3] = 255;
      }
    }
  }
  return { size, data: texData };
}

export function extractImageStats(imageData) {
  return computeStats(imageData.data, imageData.width, imageData.height);
}

/**
 * One-click Auto Tone & Auto WB — rescues dull RAW files and under/over-exposed shots.
 */
export function computeAutoAdjustments(imageData) {
  const { data, width, height } = imageData;
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 14000)));
  const lumas = [];
  let sumR = 0, sumG = 0, sumB = 0, satSum = 0, n = 0;

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 128) continue;
      const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lumas.push(l);
      // Exclude clipped highlights & crushed shadows for WB gray-world estimate
      if (l > 0.12 && l < 0.88) {
        sumR += r; sumG += g; sumB += b;
        n++;
      }
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      satSum += mx > 0.01 ? (mx - mn) / mx : 0;
    }
  }

  if (lumas.length < 32) {
    return { exposure: 0, contrast: 8, highlights: -10, shadows: 15, whites: 5, blacks: -5, temperature: 0, tint: 0, vibrance: 10 };
  }

  lumas.sort((a, b) => a - b);
  const p01 = lumas[Math.floor(lumas.length * 0.015)];
  const p15 = lumas[Math.floor(lumas.length * 0.15)];
  const p50 = lumas[Math.floor(lumas.length * 0.50)];
  const p85 = lumas[Math.floor(lumas.length * 0.85)];
  const p99 = lumas[Math.floor(lumas.length * 0.985)];

  // Exposure: gently push median luminance toward 0.48 (balanced natural brightness)
  const ev = clamp(Math.log2(0.48 / Math.max(0.08, p50)) * 0.62, -1.6, 1.8);
  const exposure = Math.round(ev * 100) / 100;

  // Dynamic range stretching
  const spread = p99 - p01;
  const contrast = Math.round(clamp((0.78 - spread) * 55 + 6, -10, 32));
  const highlights = Math.round(clamp(p85 > 0.72 ? -(p85 - 0.66) * 145 : -6, -65, 10));
  const shadows = Math.round(clamp(p15 < 0.28 ? (0.30 - p15) * 145 : 8, 0, 62));
  const whites = Math.round(clamp((0.96 - p99) * 120, -25, 38));
  const blacks = Math.round(clamp((0.04 - p01) * 130, -32, 18));

  // Subtle Gray-World White Balance correction (clamped to avoid ruining intentional sunset tones)
  let temperature = 0, tint = 0;
  if (n > 32) {
    const mR = sumR / n, mG = sumG / n, mB = sumB / n;
    const avg = (mR + mG + mB) / 3;
    temperature = Math.round(clamp(((mB - mR) / Math.max(0.05, avg)) * 45, -24, 24));
    tint = Math.round(clamp(((mG - (mR + mB) * 0.5) / Math.max(0.05, avg)) * 40, -16, 16));
  }

  // Gentle vibrance lift for flat RAW shots
  const avgSat = satSum / Math.max(1, lumas.length);
  const vibrance = Math.round(clamp((0.36 - avgSat) * 85, 0, 30));

  return { exposure, contrast, highlights, shadows, whites, blacks, temperature, tint, vibrance };
}

/**
 * Parses an Adobe/Resolve .cube 3D LUT file into a packed 2D RGBA Uint8Array texture.
 */
export function parseCubeLut(text) {
  const lines = text.split(/\r?\n/);
  let size = 0;
  let dMin = [0, 0, 0];
  let dMax = [1, 1, 1];
  const values = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('TITLE')) continue;
    if (line.startsWith('LUT_3D_SIZE')) {
      size = parseInt(line.split(/\s+/)[1], 10);
      continue;
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3) dMin = p;
      continue;
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3) dMax = p;
      continue;
    }
    if (/^[+-]?(\d|\.)/.test(line)) {
      const parts = line.split(/\s+/);
      if (parts.length >= 3) {
        values.push(parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]));
      }
    }
  }

  if (size < 2 || size > 65 || values.length < size * size * size * 3) {
    throw new Error('지원하지 않거나 손상된 .cube 파일입니다.');
  }

  const out = new Uint8Array(size * size * size * 4);
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        // .cube order: r fastest, then g, then b
        const si = ((b * size + g) * size + r) * 3;
        const rr = (values[si] - dMin[0]) / Math.max(1e-5, dMax[0] - dMin[0]);
        const gg = (values[si + 1] - dMin[1]) / Math.max(1e-5, dMax[1] - dMin[1]);
        const bb = (values[si + 2] - dMin[2]) / Math.max(1e-5, dMax[2] - dMin[2]);

        // Packed 2D layout: width = size*size (x = b*size + r), height = size (y = g)
        const px = b * size + r;
        const oi = (g * size * size + px) * 4;
        out[oi] = Math.round(clamp(rr, 0, 1) * 255);
        out[oi + 1] = Math.round(clamp(gg, 0, 1) * 255);
        out[oi + 2] = Math.round(clamp(bb, 0, 1) * 255);
        out[oi + 3] = 255;
      }
    }
  }
  return { size, data: out };
}

/**
 * Computes 256-bin R, G, B, Luma histograms from RGBA Uint8 data.
 */
export function computeHistogram(rgba) {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const l = new Uint32Array(256);
  const total = rgba.length >> 2;
  const stride = Math.max(1, Math.floor(total / 25000));

  for (let i = 0; i < total; i += stride) {
    const idx = i << 2;
    if (rgba[idx + 3] < 16) continue;
    const rv = rgba[idx], gv = rgba[idx + 1], bv = rgba[idx + 2];
    r[rv]++; g[gv]++; b[bv]++;
    const lv = Math.min(255, Math.round(0.2126 * rv + 0.7152 * gv + 0.0722 * bv));
    l[lv]++;
  }
  return { r, g, b, l };
}
