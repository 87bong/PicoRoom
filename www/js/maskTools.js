/**
 * PicoRoom Mask & Selection Tools Engine
 * - AI Auto Select: offline u2netp.onnx (4.4MB, Apache 2.0) via onnxruntime-web WASM
 * - Smart Object Selection (GrabCut): pure JS k-means GMM + edge-aware Potts MRF
 * - Magic Wand (+/-): BFS flood fill or global color distance (contiguous / non-contiguous)
 * - Brush (+/-), Rectangle (+/-), Ellipse (+/-)
 * - Upsampling & mask composition helpers
 */

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

export function createMaskBuffer(width, height, fill = 0) {
  const data = new Uint8ClampedArray(width * height);
  if (fill) data.fill(fill);
  return { width, height, data };
}

export function invertMaskBuffer(mask) {
  const d = mask.data;
  for (let i = 0; i < d.length; i++) d[i] = 255 - d[i];
}

export function applyBrushStroke(mask, x0, y0, x1, y1, radiusPx, hardness = 0.7, subtract = false) {
  const { width, height, data } = mask;
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist / Math.max(1, radiusPx * 0.2)));
  const r2 = radiusPx * radiusPx;
  const inner = radiusPx * Math.max(0.05, Math.min(0.98, hardness));

  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const cx = x0 + (x1 - x0) * t;
    const cy = y0 + (y1 - y0) * t;
    const minX = Math.max(0, Math.floor(cx - radiusPx));
    const maxX = Math.min(width - 1, Math.ceil(cx + radiusPx));
    const minY = Math.max(0, Math.floor(cy - radiusPx));
    const maxY = Math.min(height - 1, Math.ceil(cy + radiusPx));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        const d = Math.sqrt(d2);
        let a = 1;
        if (d > inner) {
          const u = (d - inner) / Math.max(0.5, radiusPx - inner);
          a = 1 - u * u * (3 - 2 * u);
        }
        const idx = y * width + x;
        const val = Math.round(a * 255);
        if (subtract) {
          data[idx] = Math.min(data[idx], 255 - val);
        } else {
          data[idx] = Math.max(data[idx], val);
        }
      }
    }
  }
}

export function applyShapeSelection(mask, shape, x0, y0, x1, y1, subtract = false, feather = 0) {
  const { width, height, data } = mask;
  const lx = Math.max(0, Math.floor(Math.min(x0, x1)));
  const rx = Math.min(width - 1, Math.ceil(Math.max(x0, x1)));
  const ty = Math.max(0, Math.floor(Math.min(y0, y1)));
  const by = Math.min(height - 1, Math.ceil(Math.max(y0, y1)));

  const cx = (lx + rx) * 0.5;
  const cy = (ty + by) * 0.5;
  const hw = Math.max(1, (rx - lx) * 0.5);
  const hh = Math.max(1, (by - ty) * 0.5);

  for (let y = ty; y <= by; y++) {
    for (let x = lx; x <= rx; x++) {
      let inside = 0;
      if (shape === 'ellipse') {
        const nx = (x - cx) / hw;
        const ny = (y - cy) / hh;
        const d = Math.sqrt(nx * nx + ny * ny);
        if (d <= 1.0) {
          inside = feather > 0 ? Math.min(1, (1 - d) / Math.max(0.01, feather / Math.min(hw, hh))) : 1;
        }
      } else {
        const edgeDist = Math.min(x - lx, rx - x, y - ty, by - y);
        inside = feather > 0 ? Math.min(1, edgeDist / Math.max(1, feather)) : 1;
      }
      if (inside <= 0) continue;
      const idx = y * width + x;
      const val = Math.round(inside * 255);
      data[idx] = subtract ? Math.min(data[idx], 255 - val) : Math.max(data[idx], val);
    }
  }
}

/**
 * Freeform Lasso polygon fill (even-odd scanline rule).
 * Preserves existing mask pixels outside the drawn polygon so Add/Subtract accumulate cleanly.
 */
export function applyLassoSelection(mask, points, subtract = false) {
  if (!mask || !mask.data || !points || points.length < 3) return;
  const { width, height, data } = mask;
  let minY = height, maxY = -1;
  for (let i = 0; i < points.length; i++) {
    const py = points[i].y;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(height - 1, Math.ceil(maxY));
  const n = points.length;
  const xs = [];

  for (let y = y0; y <= y1; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = points[i].y, yj = points[j].y;
      if ((yi > sy) !== (yj > sy)) {
        const xi = points[i].x, xj = points[j].x;
        xs.push(xi + ((sy - yi) * (xj - xi)) / (yj - yi));
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    const row = y * width;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const lx = Math.max(0, Math.floor(xs[k]));
      const rx = Math.min(width - 1, Math.ceil(xs[k + 1]));
      if (subtract) {
        for (let x = lx; x <= rx; x++) data[row + x] = 0;
      } else {
        for (let x = lx; x <= rx; x++) data[row + x] = 255;
      }
    }
  }
}

/**
 * Magnetic Lasso edge snapper:
 * Searches within radius `searchR` around (cx, cy) for the strongest nearby RGB edge.
 */
export function findMagneticEdgePoint(rgba, w, h, cx, cy, searchR = 12) {
  const ix = Math.max(1, Math.min(w - 2, Math.round(cx)));
  const iy = Math.max(1, Math.min(h - 2, Math.round(cy)));
  const minX = Math.max(1, ix - searchR);
  const maxX = Math.min(w - 2, ix + searchR);
  const minY = Math.max(1, iy - searchR);
  const maxY = Math.min(h - 2, iy + searchR);
  const r2 = searchR * searchR;

  let bestScore = 28; // minimum edge gradient threshold
  let bestX = ix;
  let bestY = iy;
  let snapped = false;

  for (let y = minY; y <= maxY; y++) {
    const dy = y - iy;
    const row = y * w;
    for (let x = minX; x <= maxX; x++) {
      const dx = x - ix;
      const d2 = dx * dx + dy * dy;
      if (d2 > r2) continue;

      const idx = row + x;
      const l = (idx - 1) * 4;
      const r = (idx + 1) * 4;
      const u = (idx - w) * 4;
      const d = (idx + w) * 4;

      const gxr = rgba[r] - rgba[l];
      const gxg = rgba[r + 1] - rgba[l + 1];
      const gxb = rgba[r + 2] - rgba[l + 2];
      const gyr = rgba[d] - rgba[u];
      const gyg = rgba[d + 1] - rgba[u + 1];
      const gyb = rgba[d + 2] - rgba[u + 2];

      const mag = Math.sqrt(gxr * gxr + gxg * gxg + gxb * gxb + gyr * gyr + gyg * gyg + gyb * gyb) * 0.5;
      const weight = 1 - 0.35 * (Math.sqrt(d2) / Math.max(1, searchR));
      const score = mag * weight;
      if (score > bestScore) {
        bestScore = score;
        bestX = x;
        bestY = y;
        snapped = true;
      }
    }
  }
  return { x: bestX, y: bestY, snapped };
}

function colorDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const rMean = (r1 + r2) * 0.5;
  return Math.sqrt(
    (2 + rMean / 256) * dr * dr +
    4 * dg * dg +
    (2 + (255 - rMean) / 256) * db * db
  ) * 0.5;
}

/**
 * Magic Wand / Photoshop Quick Selection (+/-):
 * - 5x5 patch seed averaging (robust on knit fabrics, skin grain, JPEG noise)
 * - Perceptual weighted RGB distance with soft anti-aliased edge
 * - Contiguous edge-gradient barrier (stops leaking across TV bezels, hair, curtain/wall boundaries!)
 * - Optional maxReachPx local constraint so brush drag grows smoothly around cursor
 */
export function applyMagicWand(rgba, w, h, mask, seedX, seedY, tolerance = 22, contiguous = true, subtract = false, maxReachPx = 0) {
  const sx = Math.max(0, Math.min(w - 1, Math.round(seedX)));
  const sy = Math.max(0, Math.min(h - 1, Math.round(seedY)));

  // 5x5 patch mean seed color
  let sr = 0, sg = 0, sb = 0, sc = 0;
  for (let dy = -2; dy <= 2; dy++) {
    const ny = sy + dy;
    if (ny < 0 || ny >= h) continue;
    for (let dx = -2; dx <= 2; dx++) {
      const nx = sx + dx;
      if (nx < 0 || nx >= w) continue;
      const ni = (ny * w + nx) * 4;
      sr += rgba[ni]; sg += rgba[ni + 1]; sb += rgba[ni + 2];
      sc++;
    }
  }
  sr /= sc; sg /= sc; sb /= sc;

  const distMax = Math.max(8, tolerance * 2.0);
  const softStart = distMax * 0.78;
  const edgeMax = Math.max(12, tolerance * 1.15);
  const maxR2 = maxReachPx > 0 ? maxReachPx * maxReachPx : 0;

  const alphaFromDist = (d) => {
    if (d <= softStart) return 255;
    if (d >= distMax) return 0;
    const u = (d - softStart) / (distMax - softStart);
    return clampByte(Math.round((1 - u) * 255));
  };

  const md = mask.data;
  if (!contiguous) {
    for (let i = 0; i < w * h; i++) {
      const idx4 = i * 4;
      const a = alphaFromDist(colorDist(rgba[idx4], rgba[idx4 + 1], rgba[idx4 + 2], sr, sg, sb));
      if (a > 0) md[i] = subtract ? Math.min(md[i], 255 - a) : Math.max(md[i], a);
    }
    return;
  }

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  const start = sy * w + sx;
  visited[start] = 1;
  queue[tail++] = start;

  while (head < tail) {
    const p = queue[head++];
    const pi = p * 4;
    const pr = rgba[pi], pg = rgba[pi + 1], pb = rgba[pi + 2];
    const a = alphaFromDist(colorDist(pr, pg, pb, sr, sg, sb));
    if (a === 0) continue;

    md[p] = subtract ? Math.min(md[p], 255 - a) : Math.max(md[p], a);

    const px = p % w;
    const py = (p - px) / w;
    const nbs = [
      px > 0 ? p - 1 : -1,
      px < w - 1 ? p + 1 : -1,
      py > 0 ? p - w : -1,
      py < h - 1 ? p + w : -1
    ];
    for (let k = 0; k < 4; k++) {
      const q = nbs[k];
      if (q < 0 || visited[q]) continue;
      if (maxR2 > 0) {
        const qx = q % w;
        const qy = (q - qx) / w;
        const dx = qx - sx;
        const dy = qy - sy;
        if (dx * dx + dy * dy > maxR2) continue;
      }
      const qi = q * 4;
      // Edge-gradient barrier prevents crossing sharp color borders
      if (colorDist(pr, pg, pb, rgba[qi], rgba[qi + 1], rgba[qi + 2]) > edgeMax) continue;
      visited[q] = 1;
      queue[tail++] = q;
    }
  }
}

/**
 * Pure-JS Fast GrabCut-inspired Smart Object Segmentation.
 * Runs 5 iterations of 5-cluster FG/BG color modeling + edge-aware Potts MRF smoothing.
 */
export function runSmartGrabCut(rgba, width, height, rect) {
  const maxDim = 200;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const sw = Math.max(16, Math.round(width * scale));
  const sh = Math.max(16, Math.round(height * scale));
  const n = sw * sh;

  // Downsample RGB for fast clustering
  const rgb = new Float32Array(n * 3);
  for (let y = 0; y < sh; y++) {
    const sy = Math.min(height - 1, Math.floor((y + 0.5) / scale));
    for (let x = 0; x < sw; x++) {
      const sx = Math.min(width - 1, Math.floor((x + 0.5) / scale));
      const si = (sy * width + sx) * 4;
      const di = (y * sw + x) * 3;
      rgb[di] = rgba[si];
      rgb[di + 1] = rgba[si + 1];
      rgb[di + 2] = rgba[si + 2];
    }
  }

  const rx0 = Math.max(0, Math.floor(rect.x * sw));
  const ry0 = Math.max(0, Math.floor(rect.y * sh));
  const rx1 = Math.min(sw - 1, Math.ceil((rect.x + rect.w) * sw));
  const ry1 = Math.min(sh - 1, Math.ceil((rect.y + rect.h) * sh));

  // trimap: 0 = definite BG, 1 = probable BG, 2 = probable FG
  const trimap = new Uint8Array(n);
  const label = new Uint8Array(n); // 0 = BG, 1 = FG
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const p = y * sw + x;
      if (x >= rx0 && x <= rx1 && y >= ry0 && y <= ry1) {
        trimap[p] = 2;
        label[p] = 1;
      } else {
        trimap[p] = 0;
        label[p] = 0;
      }
    }
  }

  // Fallback if rect covers whole frame: mark thin border as definite BG
  let bgCount = 0;
  for (let i = 0; i < n; i++) if (trimap[i] === 0) bgCount++;
  if (bgCount < n * 0.03) {
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        if (x < 4 || x >= sw - 4 || y < 4 || y >= sh - 4) {
          trimap[y * sw + x] = 0;
          label[y * sw + x] = 0;
        }
      }
    }
  }

  function fitClusters(targetLabel, K = 5) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      if (label[i] === targetLabel) pts.push(i);
    }
    if (pts.length === 0) return [{ mean: [128, 128, 128], var: [900, 900, 900], weight: 1 }];
    const k = Math.min(K, pts.length);
    const means = [];
    // Deterministic spaced seeding
    for (let c = 0; c < k; c++) {
      const pi = pts[Math.floor(((c + 0.5) / k) * pts.length)] * 3;
      means.push([rgb[pi], rgb[pi + 1], rgb[pi + 2]]);
    }

    const assign = new Uint8Array(pts.length);
    for (let it = 0; it < 4; it++) {
      const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
      for (let j = 0; j < pts.length; j++) {
        const pi = pts[j] * 3;
        const r = rgb[pi], g = rgb[pi + 1], b = rgb[pi + 2];
        let best = 0, bestD = 1e18;
        for (let c = 0; c < k; c++) {
          const dr = r - means[c][0], dg = g - means[c][1], db = b - means[c][2];
          const d = dr * dr + dg * dg + db * db;
          if (d < bestD) { bestD = d; best = c; }
        }
        assign[j] = best;
        sums[best][0] += r; sums[best][1] += g; sums[best][2] += b; sums[best][3]++;
      }
      for (let c = 0; c < k; c++) {
        if (sums[c][3] > 0) {
          means[c][0] = sums[c][0] / sums[c][3];
          means[c][1] = sums[c][1] / sums[c][3];
          means[c][2] = sums[c][2] / sums[c][3];
        }
      }
    }

    const vars = Array.from({ length: k }, () => [1, 1, 1, 0]);
    for (let j = 0; j < pts.length; j++) {
      const c = assign[j];
      const pi = pts[j] * 3;
      const dr = rgb[pi] - means[c][0];
      const dg = rgb[pi + 1] - means[c][1];
      const db = rgb[pi + 2] - means[c][2];
      vars[c][0] += dr * dr;
      vars[c][1] += dg * dg;
      vars[c][2] += db * db;
      vars[c][3]++;
    }

    const comps = [];
    for (let c = 0; c < k; c++) {
      const cnt = vars[c][3];
      if (cnt === 0) continue;
      comps.push({
        mean: means[c],
        var: [
          Math.max(45, vars[c][0] / cnt),
          Math.max(45, vars[c][1] / cnt),
          Math.max(45, vars[c][2] / cnt)
        ],
        weight: Math.max(1e-3, cnt / pts.length)
      });
    }
    return comps.length ? comps : [{ mean: [128, 128, 128], var: [900, 900, 900], weight: 1 }];
  }

  function negLogLikelihood(comps, r, g, b) {
    let minE = 1e18;
    for (let c = 0; c < comps.length; c++) {
      const m = comps[c].mean;
      const v = comps[c].var;
      const dr = r - m[0], dg = g - m[1], db = b - m[2];
      const e = 0.5 * ((dr * dr) / v[0] + (dg * dg) / v[1] + (db * db) / v[2])
        + 0.5 * Math.log(v[0] * v[1] * v[2])
        - Math.log(comps[c].weight);
      if (e < minE) minE = e;
    }
    return minE;
  }

  // Precompute edge-aware neighbor weights (horizontal & vertical)
  const beta = 1 / (2 * 650);
  const wR = new Float32Array(n);
  const wD = new Float32Array(n);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const p = y * sw + x;
      const pi = p * 3;
      if (x + 1 < sw) {
        const qi = pi + 3;
        const dr = rgb[pi] - rgb[qi], dg = rgb[pi + 1] - rgb[qi + 1], db = rgb[pi + 2] - rgb[qi + 2];
        wR[p] = 1.65 * Math.exp(-beta * (dr * dr + dg * dg + db * db));
      }
      if (y + 1 < sh) {
        const qi = pi + sw * 3;
        const dr = rgb[pi] - rgb[qi], dg = rgb[pi + 1] - rgb[qi + 1], db = rgb[pi + 2] - rgb[qi + 2];
        wD[p] = 1.65 * Math.exp(-beta * (dr * dr + dg * dg + db * db));
      }
    }
  }

  // Iterative GMM fit + ICM MRF optimization
  const eFG = new Float32Array(n);
  const eBG = new Float32Array(n);
  for (let iter = 0; iter < 5; iter++) {
    const fgModel = fitClusters(1, 5);
    const bgModel = fitClusters(0, 5);

    for (let i = 0; i < n; i++) {
      if (trimap[i] === 0) {
        label[i] = 0;
        continue;
      }
      const pi = i * 3;
      eFG[i] = negLogLikelihood(fgModel, rgb[pi], rgb[pi + 1], rgb[pi + 2]);
      eBG[i] = negLogLikelihood(bgModel, rgb[pi], rgb[pi + 1], rgb[pi + 2]);
    }

    // Spatial Potts smoothing sweeps (preserves crisp color boundaries!)
    for (let sweep = 0; sweep < 4; sweep++) {
      for (let y = 1; y < sh - 1; y++) {
        for (let x = 1; x < sw - 1; x++) {
          const p = y * sw + x;
          if (trimap[p] === 0) continue;
          let costFG = eFG[p];
          let costBG = eBG[p];
          const addN = (nb, w) => {
            if (label[nb] === 1) costBG += w;
            else costFG += w;
          };
          addN(p - 1, wR[p - 1]);
          addN(p + 1, wR[p]);
          addN(p - sw, wD[p - sw]);
          addN(p + sw, wD[p]);
          label[p] = costFG < costBG ? 1 : 0;
        }
      }
    }
  }

  // Soft 1-pass box blur on small binary mask for anti-aliased upsampling
  const soft = new Float32Array(n);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= sh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= sw) continue;
          s += label[ny * sw + nx];
          c++;
        }
      }
      soft[y * sw + x] = (s / c) * 255;
    }
  }

  return upsampleMaskBilinear(soft, sw, sh, width, height);
}

export function upsampleMaskBilinear(src, sw, sh, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh);
  for (let y = 0; y < dh; y++) {
    const fy = (y + 0.5) * (sh / dh) - 0.5;
    const y0 = Math.max(0, Math.min(sh - 1, Math.floor(fy)));
    const y1 = Math.max(0, Math.min(sh - 1, y0 + 1));
    const ty = Math.max(0, Math.min(1, fy - y0));

    for (let x = 0; x < dw; x++) {
      const fx = (x + 0.5) * (sw / dw) - 0.5;
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(fx)));
      const x1 = Math.max(0, Math.min(sw - 1, x0 + 1));
      const tx = Math.max(0, Math.min(1, fx - x0));

      const v00 = src[y0 * sw + x0];
      const v10 = src[y0 * sw + x1];
      const v01 = src[y1 * sw + x0];
      const v11 = src[y1 * sw + x1];
      const v = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
      out[y * dw + x] = clampByte(Math.round(v));
    }
  }
  return out;
}

// =========================================================================
// Offline AI Auto-Selection: u2netp.onnx (Apache 2.0) via onnxruntime-web
// =========================================================================
let ortLoadPromise = null;
let u2netSession = null;

async function ensureOrtSession(onProgress) {
  if (u2netSession) return u2netSession;
  if (!ortLoadPromise) {
    ortLoadPromise = (async () => {
      if (onProgress) onProgress('AI 엔진(ONNX Runtime) 로딩 중…');
      await new Promise((resolve, reject) => {
        if (window.ort) return resolve();
        const s = document.createElement('script');
        s.src = './vendor/ort/ort.wasm.min.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('ONNX Runtime Web 스크립트를 불러오지 못했습니다.'));
        document.head.appendChild(s);
      });

      const ort = window.ort;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.simd = true;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = {
        'ort-wasm-simd.wasm': './vendor/ort/ort-wasm-simd.wasm',
        'ort-wasm.wasm': './vendor/ort/ort-wasm-simd.wasm'
      };

      if (onProgress) onProgress('u2netp AI 누끼 모델 로딩 중…');
      u2netSession = await ort.InferenceSession.create('https://models.picoroom.local/u2netp.onnx', {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all'
      });
      return u2netSession;
    })().catch((err) => {
      ortLoadPromise = null;
      throw err;
    });
  }
  return ortLoadPromise;
}

/**
 * Runs offline U2-Netp salient object segmentation on an HTMLImageElement / Canvas.
 * Returns Uint8ClampedArray mask at (maskW x maskH).
 */
export async function runAiSubjectSelect(sourceEl, maskW, maskH, onProgress) {
  const session = await ensureOrtSession(onProgress);
  if (onProgress) onProgress('피사체 경계 분석 중…');

  const S = 320;
  const off = document.createElement('canvas');
  off.width = S;
  off.height = S;
  const ctx = off.getContext('2d');
  ctx.drawImage(sourceEl, 0, 0, S, S);
  const imgData = ctx.getImageData(0, 0, S, S).data;

  // ImageNet normalization (NCHW float32)
  const input = new Float32Array(1 * 3 * S * S);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  const plane = S * S;
  for (let i = 0; i < plane; i++) {
    const r = imgData[i * 4] / 255;
    const g = imgData[i * 4 + 1] / 255;
    const b = imgData[i * 4 + 2] / 255;
    input[i] = (r - mean[0]) / std[0];
    input[plane + i] = (g - mean[1]) / std[1];
    input[2 * plane + i] = (b - mean[2]) / std[2];
  }

  const inputName = session.inputNames[0];
  const tensor = new window.ort.Tensor('float32', input, [1, 3, S, S]);
  const outputs = await session.run({ [inputName]: tensor });
  const outName = session.outputNames[0];
  const raw = outputs[outName].data;

  // Normalize saliency [min..max] -> [0..1] + gentle edge contrast
  let mn = 1e9, mx = -1e9;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] < mn) mn = raw[i];
    if (raw[i] > mx) mx = raw[i];
  }
  const span = Math.max(1e-5, mx - mn);
  const sal = new Float32Array(plane);
  for (let i = 0; i < plane; i++) {
    let v = (raw[i] - mn) / span;
    // Soft edge crispness (preserves semi-transparent hair/fur edges)
    const t = Math.max(0, Math.min(1, (v - 0.30) / 0.40));
    sal[i] = (t * t * (3 - 2 * t)) * 255;
  }

  return upsampleMaskBilinear(sal, S, S, maskW, maskH);
}
