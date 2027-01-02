/**
 * PicoRoom Studio Frontend Controller
 */
import {
  extractMyFilterProfile,
  buildMyFilterLut3D,
  computeAutoAdjustments,
  parseCubeLut,
  computeHistogram
} from './colorScience.js';
import {
  createDefaultEdit,
  createDefaultMaskLayer,
  createDefaultWatermark,
  cloneEdit,
  isEditModified,
  BUILTIN_PRESETS,
  REVIEW_SETS,
  applyPresetPatch,
  HSL_CHANNELS
} from './presets.js';
import { PicoWebGLEngine, drawWatermarkOnCanvas } from './webglEngine.js';
import {
  createMaskBuffer,
  invertMaskBuffer,
  applyBrushStroke,
  applyShapeSelection,
  applyLassoSelection,
  findMagneticEdgePoint,
  applyMagicWand,
  runAiSubjectSelect
} from './maskTools.js';
import {
  drawHistogram,
  mountToneCurveEditor,
  mountColorWheel,
  sliderHtml,
  bindSlider,
  accHtml,
  bindAccordions,
  renderHslDotsHtml
} from './uiPanels.js';

// =========================================================================
// C# WebView2 Bridge RPC
// =========================================================================
const pendingRpc = new Map();
let rpcSeq = 1;

function callHost(action, payload = {}) {
  return new Promise((resolve, reject) => {
    const reqId = 'r' + (rpcSeq++);
    pendingRpc.set(reqId, { resolve, reject });
    if (window.chrome && window.chrome.webview) {
      window.chrome.webview.postMessage(JSON.stringify({ reqId, action, payload }));
    } else {
      reject(new Error('호스트 브리지 연결이 없습니다.'));
    }
  });
}

if (window.chrome && window.chrome.webview) {
  window.chrome.webview.addEventListener('message', (ev) => {
    const msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
    if (msg && msg.event === 'photosDropped' && Array.isArray(msg.photos)) {
      addPhotosToSession(msg.photos);
      return;
    }
    if (msg && msg.reqId && pendingRpc.has(msg.reqId)) {
      const p = pendingRpc.get(msg.reqId);
      pendingRpc.delete(msg.reqId);
      if (msg.ok) p.resolve(msg.data);
      else p.reject(new Error(msg.error || '호스트 오류'));
    }
  });
}

// =========================================================================
// Application State
// =========================================================================
const state = {
  appInfo: null,
  photos: [], // { id, name, ext, isRaw, width, height, exif, thumbUrl, previewUrl, fullUrl, fav, selected, edit, masks, undo, redo }
  activeId: null,
  activeImg: null,
  activeRgbaCache: null, // cached preview RGBA for wand/grabcut/auto
  activeTab: 'develop',
  filmFilter: 'all', // all | fav
  lastClickedIndex: -1,

  // View transform
  zoom: 1,
  fitZoom: 1,
  panX: 0,
  panY: 0,
  compareMode: 'after', // after | before | split | side
  splitPos: 0.5,

  // Active sub-modes
  curveChannel: 'rgb',
  hslChannel: 'red',
  accOpen: { basic: true, curve: false, hsl: false, grading: false, detail: true },
  copiedSettings: null,

  // Presets & MyFilters
  myFilters: [],
  userPresets: [],
  cubeLut: null, // { name, lut }

  // Mask tool state
  activeMaskId: null,
  maskTool: 'wand', // wand | poly | magnetic | brush | rect | ellipse | qmosaic_box | qmosaic_brush | qblur_box | qblur_brush
  maskSubtract: false,
  brushSize: 24,
  brushHardness: 0.65,
  wandTolerance: 22,
  wandContiguous: true,
  showMaskOverlay: false,

  // Watermark & Export
  lastOpenFolder: '',
  watermark: createDefaultWatermark(),
  wmImgEl: null,
  exportCfg: {
    format: 'jpg',
    quality: 90,
    resizeMode: 'width',
    resizeValue: 1080,
    maxKb: 0,
    stripExif: true,
    suffix: '_pico',
    folder: '',
    deleteOriginal: false,
    scope: 'selected' // current | selected | fav | all
  }
};

// DOM References
const $ = (id) => document.getElementById(id);
const glCanvas = $('glCanvas');
const overlayCanvas = $('overlayCanvas');
const canvasHolder = $('canvasHolder');
const viewport = $('viewport');
const emptyDropZone = $('emptyDropZone');
const tabBody = $('tabBody');
const histCanvas = $('histogramCanvas');

let glEngine = null;
try {
  glEngine = new PicoWebGLEngine(glCanvas);
} catch (err) {
  console.error(err);
  showToast('WebGL2 초기화 실패: ' + err.message);
}

// Utilities
let toastTimer = null;
function showToast(msg, ms = 2200) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

function setBusy(on, text = '처리 중…') {
  $('busyText').textContent = text;
  $('busyOverlay').classList.toggle('hidden', !on);
}

function getActivePhoto() {
  return state.photos.find((p) => p.id === state.activeId) || null;
}

function getActiveMask() {
  const p = getActivePhoto();
  if (!p || !p.masks.length) return null;
  let m = p.masks.find((x) => x.id === state.activeMaskId);
  if (!m) { m = p.masks[0]; state.activeMaskId = m.id; }
  return m;
}

function ensureMaskForEditing(effectIfNew = 'none', labelIfNew = '선택 영역') {
  const p = getActivePhoto();
  if (!p) return null;
  let m = getActiveMask();
  if (!m) {
    const idx = p.masks.length + 1;
    m = createDefaultMaskLayer(labelIfNew === '선택 영역' && idx > 1 ? ('선택 영역 ' + idx) : labelIfNew);
    m.effect = effectIfNew;
    const { w, h } = getMaskWorkingSize(p);
    m.buffer = createMaskBuffer(w, h, 0);
    p.masks.push(m);
    state.activeMaskId = m.id;
  } else if (!m.buffer) {
    const { w, h } = getMaskWorkingSize(p);
    m.buffer = createMaskBuffer(w, h, 0);
  }
  return m;
}

function getMaskWorkingSize(photo) {
  const dims = glEngine && state.activeImg ? glEngine.getOutputDimensions(photo.edit, false) : { w: 1024, h: 768 };
  const maxDim = 960;
  const s = Math.min(1, maxDim / Math.max(dims.w, dims.h));
  return { w: Math.max(32, Math.round(dims.w * s)), h: Math.max(32, Math.round(dims.h * s)) };
}

function getBrushRadiusPx(maskWidth) {
  return Math.max(2, state.brushSize * (maskWidth / 800));
}

function getOrCreateQuickMask(photo, effect, defaultName) {
  if (!photo) return null;
  let m = getActiveMask();
  if (!m || m.effect !== effect) {
    m = photo.masks.find((x) => x.effect === effect && x.name === defaultName) || null;
  }
  if (!m) {
    m = createDefaultMaskLayer(defaultName);
    m.effect = effect;
    m.mosaicSize = 20;
    m.blurStrength = 22;
    m.feather = effect === 'blur' ? 4 : 0;
    const sz = getMaskWorkingSize(photo);
    m.buffer = createMaskBuffer(sz.w, sz.h, 0);
    photo.masks.push(m);
  } else if (!m.buffer) {
    const sz = getMaskWorkingSize(photo);
    m.buffer = createMaskBuffer(sz.w, sz.h, 0);
  }
  state.activeMaskId = m.id;
  return m;
}

function cloneMasks(masks) {
  return (masks || []).map((m) => ({
    ...m,
    adjust: m.adjust ? { ...m.adjust } : undefined,
    buffer: m.buffer && m.buffer.data
      ? { width: m.buffer.width, height: m.buffer.height, data: new Uint8ClampedArray(m.buffer.data) }
      : null
  }));
}

function pushUndo(photo) {
  if (!photo) return;
  photo.undo.push({
    edit: cloneEdit(photo.edit),
    masks: cloneMasks(photo.masks),
    activeMaskId: state.activeMaskId
  });
  if (photo.undo.length > 30) photo.undo.shift();
  photo.redo.length = 0;
  updateUndoButtons();
}

function applySnapshot(photo, snap) {
  if (!photo || !snap) return;
  if (typeof snap === 'string') {
    photo.edit = JSON.parse(snap);
  } else {
    photo.edit = cloneEdit(snap.edit);
    photo.masks = cloneMasks(snap.masks);
    state.activeMaskId = snap.activeMaskId && photo.masks.some((x) => x.id === snap.activeMaskId)
      ? snap.activeMaskId
      : (photo.masks.length ? photo.masks[0].id : null);
  }
}

function updateUndoButtons() {
  const p = getActivePhoto();
  $('btnUndo').disabled = !p || p.undo.length === 0;
  $('btnRedo').disabled = !p || p.redo.length === 0;
}

function getActiveRgbaPreview() {
  if (!state.activeImg) return null;
  const dims = glEngine.getOutputDimensions(getActivePhoto().edit, false);
  const maxDim = 960;
  const s = Math.min(1, maxDim / Math.max(dims.w, dims.h));
  const w = Math.max(32, Math.round(dims.w * s));
  const h = Math.max(32, Math.round(dims.h * s));
  const off = document.createElement('canvas');
  off.width = w; off.height = h;
  const ctx = off.getContext('2d');
  // Render current transformed base onto offscreen canvas for accurate wand/grabcut coordinates
  glEngine.render(getActivePhoto().edit, [], { overrideWidth: w, overrideHeight: h });
  ctx.drawImage(glCanvas, 0, 0, w, h);
  scheduleRender();
  return { w, h, data: ctx.getImageData(0, 0, w, h).data };
}

// =========================================================================
// Rendering Loop (60fps GPU)
// =========================================================================
let renderRaf = 0;
let histTimer = null;

function scheduleRender(updateHist = true) {
  if (renderRaf) return;
  renderRaf = requestAnimationFrame(() => {
    renderRaf = 0;
    renderNow(updateHist);
  });
}

function syncCompareUi() {
  const hud = $('viewportHud');
  const p = getActivePhoto();
  const showHud = !!p && state.activeTab !== 'crop';
  hud.classList.toggle('hidden', !showHud);
  hud.querySelectorAll('[data-cmp]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cmp === state.compareMode);
  });
  $('btnSplit').classList.toggle('active', state.compareMode !== 'after');
}

function setCompareMode(mode) {
  state.compareMode = mode;
  syncCompareUi();
  scheduleRender(true);
}

function renderNow(updateHist = true) {
  const p = getActivePhoto();
  if (!p || !state.activeImg || !glEngine) return;

  const isCropTab = state.activeTab === 'crop';
  const showUncropped = isCropTab;
  const cmp = isCropTab ? 'after' : state.compareMode;
  const split = cmp === 'before' ? 2.0 : cmp === 'split' ? state.splitPos : -1;
  const sideBySide = cmp === 'side';

  syncCompareUi();
  glEngine.render(p.edit, p.masks, { split, sideBySide, showUncropped });
  updateCanvasLayout();
  drawOverlay();

  if (updateHist) {
    clearTimeout(histTimer);
    histTimer = setTimeout(() => {
      try {
        const rgba = glEngine.sampleHistogramRgba(200, sideBySide);
        const hist = computeHistogram(rgba);
        drawHistogram(histCanvas, hist);
        const dims = glEngine.getOutputDimensions(p.edit, showUncropped);
        $('histDimLabel').textContent = `${dims.w}×${dims.h}`;
      } catch {}
    }, 45);
  }

  // Update edited dot on filmstrip
  const card = document.querySelector(`.thumb-card[data-id="${p.id}"]`);
  if (card) {
    const edited = isEditModified(p.edit) || p.masks.length > 0;
    let dot = card.querySelector('.thumb-edited');
    if (edited && !dot) {
      dot = document.createElement('span');
      dot.className = 'thumb-edited';
      card.appendChild(dot);
    } else if (!edited && dot) {
      dot.remove();
    }
  }
}

function updateCanvasLayout() {
  const vw = Math.max(100, viewport.clientWidth - 40);
  const vh = Math.max(100, viewport.clientHeight - 76);
  const cw = glCanvas.width || 1;
  const ch = glCanvas.height || 1;
  state.fitZoom = Math.min(vw / cw, vh / ch, 1);

  const dispW = cw * state.fitZoom * state.zoom;
  const dispH = ch * state.fitZoom * state.zoom;
  glCanvas.style.width = `${dispW}px`;
  glCanvas.style.height = `${dispH}px`;
  canvasHolder.style.width = `${dispW}px`;
  canvasHolder.style.height = `${dispH}px`;
  canvasHolder.style.transform = `translate(${state.panX}px, ${state.panY}px)`;

  const dpr = window.devicePixelRatio || 1;
  const ow = Math.max(1, Math.round(dispW * dpr));
  const oh = Math.max(1, Math.round(dispH * dpr));
  if (overlayCanvas.width !== ow || overlayCanvas.height !== oh) {
    overlayCanvas.width = ow;
    overlayCanvas.height = oh;
  }

  const realPct = Math.round(state.fitZoom * state.zoom * 100);
  $('zoomReadout').textContent = realPct + '%';
}

// =========================================================================
// Interactive Viewport Overlay (Crop / Mask / Brush / Split / Watermark)
// =========================================================================
let overlayCursor = null; // { x, y } normalized [0..1]
let dragState = null;
let polySession = null; // { tool: 'poly' | 'magnetic', points: [{x,y}], subtract: bool, rgbaInfo, previewPt }

function commitPolySession() {
  const ps = polySession;
  polySession = null;
  const p = getActivePhoto();
  if (ps && p && ps.points.length >= 3) {
    pushUndo(p);
    const m = ensureMaskForEditing('none', '선택 영역');
    if (m.effect === 'none') state.showMaskOverlay = true;
    const ptsPx = ps.points.map((pt) => ({ x: pt.x * m.buffer.width, y: pt.y * m.buffer.height }));
    applyLassoSelection(m.buffer, ptsPx, !!ps.subtract);
    const label = ps.tool === 'magnetic' ? '자석 올가미' : '다각형';
    showToast(`${label} 영역 ${ps.subtract ? '빼기' : '추가'} 완료!`);
    renderRightTab();
    scheduleRender(true);
  } else {
    drawOverlay();
  }
}

function cancelPolySession() {
  if (!polySession) return;
  polySession = null;
  drawOverlay();
  showToast('선택 경로를 취소했습니다.');
}

function undoLastPolyPoint() {
  if (!polySession) return;
  polySession.points.pop();
  if (polySession.points.length === 0) polySession = null;
  drawOverlay();
}

function drawOverlay() {
  const ctx = overlayCanvas.getContext('2d');
  const w = overlayCanvas.width;
  const h = overlayCanvas.height;
  ctx.clearRect(0, 0, w, h);

  const p = getActivePhoto();
  if (!p) return;

  const isCropTab = state.activeTab === 'crop';
  const cmp = isCropTab ? 'after' : state.compareMode;

  // 1) Live Watermark preview when not in crop/before view
  if (state.watermark.enabled && !isCropTab && cmp !== 'before') {
    if (cmp === 'split') {
      const sx = state.splitPos * w;
      ctx.save();
      ctx.beginPath(); ctx.rect(sx, 0, w - sx, h); ctx.clip();
      drawWatermarkOnCanvas(ctx, w, h, state.watermark, state.wmImgEl);
      ctx.restore();
    } else if (cmp === 'side') {
      ctx.save();
      ctx.translate(w * 0.5, 0);
      drawWatermarkOnCanvas(ctx, w * 0.5, h, state.watermark, state.wmImgEl);
      ctx.restore();
    } else {
      drawWatermarkOnCanvas(ctx, w, h, state.watermark, state.wmImgEl);
    }
  }

  // 2) Selection Overlay (subtle tint + crisp dashed marching-ants contour)
  if (state.activeTab === 'mask') {
    const m = getActiveMask();
    if (m && m.buffer && m.buffer.data && (m.effect === 'none' || state.showMaskOverlay)) {
      const mw = m.buffer.width, mh = m.buffer.height;
      const off = document.createElement('canvas');
      off.width = mw; off.height = mh;
      const octx = off.getContext('2d');
      const img = octx.createImageData(mw, mh);
      const md = m.buffer.data;
      const od = img.data;
      const inv = !!m.inverted;

      for (let y = 0; y < mh; y++) {
        const row = y * mw;
        for (let x = 0; x < mw; x++) {
          const i = row + x;
          const v = inv ? 255 - md[i] : md[i];
          if (v <= 127) continue;

          // Check 4-neighbors to detect selection boundary
          const l = x > 0 ? (inv ? 255 - md[i - 1] : md[i - 1]) : 0;
          const r = x < mw - 1 ? (inv ? 255 - md[i + 1] : md[i + 1]) : 0;
          const u = y > 0 ? (inv ? 255 - md[i - mw] : md[i - mw]) : 0;
          const d = y < mh - 1 ? (inv ? 255 - md[i + mw] : md[i + mw]) : 0;
          const isEdge = (l <= 127 || r <= 127 || u <= 127 || d <= 127);

          const oi = i * 4;
          if (isEdge) {
            if (((x + y) & 7) < 4) {
              od[oi] = 255; od[oi + 1] = 255; od[oi + 2] = 255; od[oi + 3] = 248;
            } else {
              od[oi] = 15; od[oi + 1] = 23; od[oi + 2] = 42; od[oi + 3] = 248;
            }
          } else {
            od[oi] = 45; od[oi + 1] = 212; od[oi + 2] = 191; od[oi + 3] = 62;
          }
        }
      }
      octx.putImageData(img, 0, 0);
      ctx.drawImage(off, 0, 0, w, h);
    }
  }

  // 3) Crop Overlay & Handles
  if (state.activeTab === 'crop') {
    const c = p.edit.crop;
    const x = c.x * w, y = c.y * h, cw = c.w * w, ch = c.h * h;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.56)';
    ctx.fillRect(0, 0, w, y);
    ctx.fillRect(0, y + ch, w, h - (y + ch));
    ctx.fillRect(0, y, x, ch);
    ctx.fillRect(x + cw, y, w - (x + cw), ch);

    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      ctx.beginPath(); ctx.moveTo(x + (cw * i) / 3, y); ctx.lineTo(x + (cw * i) / 3, y + ch); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x, y + (ch * i) / 3); ctx.lineTo(x + cw, y + (ch * i) / 3); ctx.stroke();
    }

    ctx.strokeStyle = '#2dd4bf';
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, cw, ch);

    // Corner handles
    const hs = 12;
    ctx.fillStyle = '#2dd4bf';
    [[x, y], [x + cw, y], [x, y + ch], [x + cw, y + ch]].forEach(([hx, hy]) => {
      ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
    });
  }

  // 4) Before / Split / Side-by-Side Comparison Overlays
  const drawBadge = (label, x, y, widthPx = 62) => {
    ctx.font = 'bold 12px "Malgun Gothic", sans-serif';
    ctx.fillStyle = 'rgba(0,0,0,0.68)';
    ctx.fillRect(x, y, widthPx, 24);
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + widthPx * 0.5, y + 12);
  };

  if (cmp === 'before') {
    drawBadge('원본 (보정 전)', 12, 12, 108);
  } else if (cmp === 'split') {
    const sx = state.splitPos * w;
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, h); ctx.stroke();
    ctx.fillStyle = 'rgba(17,19,23,0.85)';
    ctx.strokeStyle = '#2dd4bf';
    ctx.beginPath(); ctx.arc(sx, h * 0.5, 14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('⇆', sx, h * 0.5);

    drawBadge('원본', 12, 12, 54);
    drawBadge('보정후', w - 70, 12, 58);
  } else if (cmp === 'side') {
    ctx.strokeStyle = 'rgba(45, 212, 191, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(w * 0.5, 0); ctx.lineTo(w * 0.5, h); ctx.stroke();
    drawBadge('원본', 12, 12, 54);
    drawBadge('보정후', Math.round(w * 0.5) + 12, 12, 58);
  }

  // 5) Drag rectangle preview for GrabCut / Rect / Ellipse / Quick Box
  if (dragState && dragState.kind === 'box') {
    const x0 = dragState.x0 * w, y0 = dragState.y0 * h;
    const x1 = dragState.x1 * w, y1 = dragState.y1 * h;
    ctx.strokeStyle = dragState.subtract ? '#fb7185' : '#2dd4bf';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    if (state.maskTool === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    }
    ctx.setLineDash([]);
  }

  // 5b) Live Polygonal / Magnetic Lasso path preview
  if (polySession && polySession.points.length >= 1) {
    const pts = polySession.points;
    const livePt = polySession.previewPt || overlayCursor;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0].x * w, pts[0].y * h);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x * w, pts[i].y * h);
    }
    if (livePt) ctx.lineTo(livePt.x * w, livePt.y * h);
    if (pts.length >= 2) {
      ctx.closePath();
      ctx.fillStyle = polySession.subtract ? 'rgba(244, 63, 94, 0.16)' : 'rgba(45, 212, 191, 0.16)';
      ctx.fill();
    }
    ctx.strokeStyle = polySession.subtract ? '#fb7185' : '#2dd4bf';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Vertex anchor dots
    for (let i = 0; i < pts.length; i++) {
      ctx.fillStyle = i === 0 ? '#ffffff' : (polySession.subtract ? '#fb7185' : '#2dd4bf');
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(pts[i].x * w, pts[i].y * h, i === 0 ? 4.5 : 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Close-loop snap ring around starting vertex
    if (pts.length >= 3 && livePt && Math.hypot(livePt.x - pts[0].x, livePt.y - pts[0].y) < 0.025) {
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(pts[0].x * w, pts[0].y * h, 10, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 6) Brush / Quick Selection Cursor Circle (1:1 match with radius)
  if (state.activeTab === 'mask' && overlayCursor &&
      (state.maskTool === 'wand' || state.maskTool === 'brush' || state.maskTool === 'qmosaic_brush' || state.maskTool === 'qblur_brush')) {
    const activeM = getActiveMask();
    const mw = activeM && activeM.buffer ? activeM.buffer.width : Math.max(1, getMaskWorkingSize(p).w);
    const mScale = w / Math.max(1, mw);
    const r = getBrushRadiusPx(mw) * mScale;
    ctx.strokeStyle = state.maskSubtract ? '#fb7185' : '#2dd4bf';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(overlayCursor.x * w, overlayCursor.y * h, Math.max(4, r), 0, Math.PI * 2);
    ctx.stroke();
  }
}

overlayCanvas.addEventListener('contextmenu', (e) => e.preventDefault());

function getOverlayNorm(e) {
  const r = overlayCanvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
    y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
  };
}

let isSpaceDown = false;
overlayCanvas.addEventListener('pointerdown', (e) => {
  const p = getActivePhoto();
  if (!p) return;
  const pt = getOverlayNorm(e);

  // Pan with Space or Middle mouse button
  if (isSpaceDown || e.button === 1) {
    dragState = { kind: 'pan', sx: e.clientX, sy: e.clientY, px: state.panX, py: state.panY };
    overlayCanvas.setPointerCapture(e.pointerId);
    return;
  }

  // Before/After split dragging
  if (state.activeTab !== 'crop' && state.compareMode === 'split' && Math.abs(pt.x - state.splitPos) < 0.03) {
    dragState = { kind: 'split' };
    overlayCanvas.setPointerCapture(e.pointerId);
    return;
  }

  // Crop handle dragging
  if (state.activeTab === 'crop') {
    const c = p.edit.crop;
    const hitTol = 0.04;
    const corners = [
      { id: 'tl', x: c.x, y: c.y },
      { id: 'tr', x: c.x + c.w, y: c.y },
      { id: 'bl', x: c.x, y: c.y + c.h },
      { id: 'br', x: c.x + c.w, y: c.y + c.h }
    ];
    for (const cn of corners) {
      if (Math.hypot(pt.x - cn.x, pt.y - cn.y) < hitTol) {
        dragState = { kind: 'crop', handle: cn.id, orig: { ...c }, sx: pt.x, sy: pt.y };
        overlayCanvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    if (pt.x > c.x && pt.x < c.x + c.w && pt.y > c.y && pt.y < c.y + c.h) {
      dragState = { kind: 'crop', handle: 'move', orig: { ...c }, sx: pt.x, sy: pt.y };
      overlayCanvas.setPointerCapture(e.pointerId);
      return;
    }
  }

  // Mask tools (Left-click = Add/Subtract mode, Right-click or Alt+Click = Erase/Subtract)
  if (state.activeTab === 'mask' && (e.button === 0 || e.button === 2)) {
    if (state.compareMode === 'before' || state.compareMode === 'side') {
      setCompareMode('after');
    }
    const isSub = (e.button === 2) || e.altKey || state.maskSubtract;
    const tool = state.maskTool;
    if (tool === 'brush' || tool === 'qmosaic_brush' || tool === 'qblur_brush') {
      pushUndo(p);
      let m;
      if (tool === 'qmosaic_brush') {
        m = getOrCreateQuickMask(p, 'mosaic', '빠른 모자이크');
        state.showMaskOverlay = false;
      } else if (tool === 'qblur_brush') {
        m = getOrCreateQuickMask(p, 'blur', '빠른 블러');
        state.showMaskOverlay = false;
      } else {
        m = ensureMaskForEditing('none', '선택 영역');
        if (m.effect === 'none') state.showMaskOverlay = true;
      }
      const lx = pt.x * m.buffer.width;
      const ly = pt.y * m.buffer.height;
      const rad = getBrushRadiusPx(m.buffer.width);
      applyBrushStroke(m.buffer, lx, ly, lx, ly, rad, state.brushHardness, isSub);
      dragState = { kind: 'brush', mask: m, lx, ly, radius: rad, subtract: isSub };
      overlayCanvas.setPointerCapture(e.pointerId);
      scheduleRender(false);
      return;
    }

    if (tool === 'wand') {
      // Quick Selection (works on single click AND continuous drag!)
      pushUndo(p);
      const m = ensureMaskForEditing('none', '선택 영역');
      if (m.effect === 'none') state.showMaskOverlay = true;
      const rgbaInfo = getActiveRgbaPreview();
      if (!rgbaInfo) return;
      if (m.buffer.width !== rgbaInfo.w || m.buffer.height !== rgbaInfo.h) {
        m.buffer = createMaskBuffer(rgbaInfo.w, rgbaInfo.h, 0);
      }
      const reachPx = Math.max(24, getBrushRadiusPx(rgbaInfo.w) * 3.2);
      applyMagicWand(rgbaInfo.data, rgbaInfo.w, rgbaInfo.h, m.buffer,
        pt.x * rgbaInfo.w, pt.y * rgbaInfo.h, state.wandTolerance, state.wandContiguous, isSub, reachPx);
      dragState = { kind: 'wand', mask: m, rgbaInfo, subtract: isSub, reachPx, lx: pt.x, ly: pt.y };
      overlayCanvas.setPointerCapture(e.pointerId);
      scheduleRender(false);
      return;
    }

    if (tool === 'poly') {
      if (e.button === 2 && polySession) {
        undoLastPolyPoint();
        return;
      }
      if (!polySession || polySession.tool !== 'poly') {
        polySession = { tool: 'poly', points: [pt], subtract: isSub, rgbaInfo: null, previewPt: pt };
        drawOverlay();
        return;
      }
      const first = polySession.points[0];
      if (polySession.points.length >= 3 && Math.hypot(pt.x - first.x, pt.y - first.y) < 0.025) {
        commitPolySession();
        return;
      }
      polySession.points.push(pt);
      polySession.previewPt = pt;
      drawOverlay();
      return;
    }

    if (tool === 'magnetic') {
      if (e.button === 2 && polySession) {
        undoLastPolyPoint();
        return;
      }
      if (!polySession || polySession.tool !== 'magnetic') {
        const rgbaInfo = getActiveRgbaPreview();
        if (!rgbaInfo) return;
        const snap = findMagneticEdgePoint(rgbaInfo.data, rgbaInfo.w, rgbaInfo.h,
          pt.x * rgbaInfo.w, pt.y * rgbaInfo.h, 12);
        const sPt = { x: snap.x / rgbaInfo.w, y: snap.y / rgbaInfo.h };
        polySession = { tool: 'magnetic', points: [sPt], subtract: isSub, rgbaInfo, previewPt: sPt };
        drawOverlay();
        return;
      }
      const first = polySession.points[0];
      const cur = polySession.previewPt || pt;
      if (polySession.points.length >= 3 && Math.hypot(cur.x - first.x, cur.y - first.y) < 0.025) {
        commitPolySession();
        return;
      }
      polySession.points.push(cur);
      drawOverlay();
      return;
    }

    if (tool === 'rect' || tool === 'ellipse' || tool === 'qmosaic_box' || tool === 'qblur_box') {
      dragState = { kind: 'box', x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y, subtract: isSub };
      overlayCanvas.setPointerCapture(e.pointerId);
      return;
    }
  }
});

overlayCanvas.addEventListener('pointermove', (e) => {
  const pt = getOverlayNorm(e);
  overlayCursor = pt;

  if (!dragState) {
    if (polySession && state.activeTab === 'mask') {
      if (polySession.tool === 'magnetic' && polySession.rgbaInfo) {
        const ri = polySession.rgbaInfo;
        const snap = findMagneticEdgePoint(ri.data, ri.w, ri.h, pt.x * ri.w, pt.y * ri.h, 12);
        const sPt = { x: snap.x / ri.w, y: snap.y / ri.h };
        polySession.previewPt = sPt;
        const last = polySession.points[polySession.points.length - 1];
        if (Math.hypot(sPt.x - last.x, sPt.y - last.y) >= 0.026) {
          polySession.points.push(sPt);
        }
      } else {
        polySession.previewPt = pt;
      }
      drawOverlay();
      return;
    }
    if (state.activeTab === 'mask') drawOverlay();
    return;
  }

  if (dragState.kind === 'pan') {
    state.panX = dragState.px + (e.clientX - dragState.sx);
    state.panY = dragState.py + (e.clientY - dragState.sy);
    updateCanvasLayout();
    return;
  }

  if (dragState.kind === 'split') {
    state.splitPos = pt.x;
    scheduleRender(false);
    return;
  }

  if (dragState.kind === 'crop') {
    const p = getActivePhoto();
    if (!p) return;
    const o = dragState.orig;
    const dx = pt.x - dragState.sx;
    const dy = pt.y - dragState.sy;
    const c = p.edit.crop;
    if (dragState.handle === 'move') {
      c.x = Math.max(0, Math.min(1 - o.w, o.x + dx));
      c.y = Math.max(0, Math.min(1 - o.h, o.y + dy));
    } else {
      let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
      if (dragState.handle.includes('l')) x0 = Math.max(0, Math.min(x1 - 0.08, o.x + dx));
      if (dragState.handle.includes('r')) x1 = Math.min(1, Math.max(x0 + 0.08, o.x + o.w + dx));
      if (dragState.handle.includes('t')) y0 = Math.max(0, Math.min(y1 - 0.08, o.y + dy));
      if (dragState.handle.includes('b')) y1 = Math.min(1, Math.max(y0 + 0.08, o.y + o.h + dy));
      c.x = x0; c.y = y0; c.w = x1 - x0; c.h = y1 - y0;
    }
    drawOverlay();
    return;
  }

  if (dragState.kind === 'brush') {
    const m = dragState.mask;
    const nx = pt.x * m.buffer.width;
    const ny = pt.y * m.buffer.height;
    applyBrushStroke(m.buffer, dragState.lx, dragState.ly, nx, ny, dragState.radius, state.brushHardness, dragState.subtract);
    dragState.lx = nx;
    dragState.ly = ny;
    scheduleRender(false);
    return;
  }

  if (dragState.kind === 'wand') {
    if (Math.hypot(pt.x - dragState.lx, pt.y - dragState.ly) >= 0.015) {
      dragState.lx = pt.x;
      dragState.ly = pt.y;
      const ri = dragState.rgbaInfo;
      applyMagicWand(ri.data, ri.w, ri.h, dragState.mask.buffer,
        pt.x * ri.w, pt.y * ri.h, state.wandTolerance, state.wandContiguous, dragState.subtract, dragState.reachPx);
      scheduleRender(false);
    }
    return;
  }

  if (dragState.kind === 'lasso') {
    const last = dragState.points[dragState.points.length - 1];
    if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.004) {
      dragState.points.push(pt);
      drawOverlay();
    }
    return;
  }

  if (dragState.kind === 'box') {
    dragState.x1 = pt.x;
    dragState.y1 = pt.y;
    drawOverlay();
  }
});

overlayCanvas.addEventListener('pointerup', async () => {
  if (!dragState) return;
  const ds = dragState;
  dragState = null;
  const p = getActivePhoto();

  if (ds.kind === 'brush' || ds.kind === 'wand') {
    renderRightTab();
    scheduleRender(true);
    return;
  }

  if (ds.kind === 'lasso' && p) {
    if (ds.points.length >= 3) {
      pushUndo(p);
      const m = ensureMaskForEditing('none', '선택 영역');
      if (m.effect === 'none') state.showMaskOverlay = true;
      const ptsPx = ds.points.map((pt) => ({ x: pt.x * m.buffer.width, y: pt.y * m.buffer.height }));
      applyLassoSelection(m.buffer, ptsPx, !!ds.subtract);
      showToast(ds.subtract ? '올가미 영역 빼기 완료' : '올가미 영역 추가 완료');
    }
    renderRightTab();
    scheduleRender(true);
    return;
  }

  if (ds.kind === 'box' && p) {
    const rx = Math.min(ds.x0, ds.x1);
    const ry = Math.min(ds.y0, ds.y1);
    const rw = Math.abs(ds.x1 - ds.x0);
    const rh = Math.abs(ds.y1 - ds.y0);
    if (rw < 0.01 || rh < 0.01) { drawOverlay(); return; }

    const tool = state.maskTool;
    const isSub = !!ds.subtract;
    if (tool === 'qmosaic_box' || tool === 'qblur_box') {
      pushUndo(p);
      const isMos = tool === 'qmosaic_box';
      const m = getOrCreateQuickMask(p, isMos ? 'mosaic' : 'blur', isMos ? '빠른 모자이크' : '빠른 블러');
      state.showMaskOverlay = false;
      const sz = m.buffer;
      applyShapeSelection(sz, 'rect', rx * sz.width, ry * sz.height, (rx + rw) * sz.width, (ry + rh) * sz.height, isSub, 0);
      showToast(isMos ? '빠른 모자이크 영역 반영됨' : '빠른 블러 영역 반영됨');
    } else {
      pushUndo(p);
      const m = ensureMaskForEditing('none', '선택 영역');
      if (m.effect === 'none') state.showMaskOverlay = true;
      const sz = m.buffer;
      applyShapeSelection(sz, tool === 'ellipse' ? 'ellipse' : 'rect',
        rx * sz.width, ry * sz.height, (rx + rw) * sz.width, (ry + rh) * sz.height, isSub, 0);
    }
    renderRightTab();
    scheduleRender(true);
  }
});

overlayCanvas.addEventListener('pointerleave', () => {
  overlayCursor = null;
  if (state.activeTab === 'mask') drawOverlay();
});

overlayCanvas.addEventListener('wheel', (e) => {
  if (!getActivePhoto()) return;
  e.preventDefault();
  if (e.shiftKey && state.activeTab === 'mask') {
    const delta = e.deltaY < 0 ? 4 : -4;
    state.brushSize = Math.max(4, Math.min(160, state.brushSize + delta));
    const sEl = tabBody.querySelector('#mk_bsize');
    const vEl = tabBody.querySelector('#mk_bsize_val');
    if (sEl) sEl.value = state.brushSize;
    if (vEl) vEl.textContent = state.brushSize + 'px';
    drawOverlay();
    return;
  }
  const factor = e.deltaY < 0 ? 1.14 : 0.88;
  state.zoom = Math.max(0.25, Math.min(8, state.zoom * factor));
  updateCanvasLayout();
}, { passive: false });

overlayCanvas.addEventListener('dblclick', () => {
  if (!getActivePhoto()) return;
  if (state.activeTab === 'mask' && (state.maskTool === 'poly' || state.maskTool === 'magnetic')) {
    if (polySession) commitPolySession();
    return;
  }
  state.zoom = state.zoom < 1.2 ? 1 / Math.max(0.15, state.fitZoom) : 1;
  state.panX = 0; state.panY = 0;
  updateCanvasLayout();
});

window.addEventListener('resize', () => {
  if (getActivePhoto()) updateCanvasLayout();
});

// =========================================================================
// Photo Loading & Filmstrip
// =========================================================================
function addPhotosToSession(dtos) {
  if (!Array.isArray(dtos) || dtos.length === 0) return;
  let firstNewId = null;
  for (const d of dtos) {
    if (state.photos.some((p) => p.id === d.id)) continue;
    const photo = {
      ...d,
      fav: false,
      selected: false,
      edit: createDefaultEdit(),
      masks: [],
      undo: [],
      redo: []
    };
    state.photos.push(photo);
    if (!firstNewId) firstNewId = photo.id;
  }
  renderFilmstrip();
  if (state.activeTab === 'export') renderRightTab();
  if (!state.activeId && firstNewId) {
    selectPhoto(firstNewId);
  } else if (firstNewId) {
    showToast(`${dtos.length}장의 사진이 추가되었습니다.`);
  }
}

async function selectPhoto(id) {
  const p = state.photos.find((x) => x.id === id);
  if (!p) return;
  state.activeId = id;
  polySession = null;
  state.activeMaskId = p.masks.length ? p.masks[0].id : null;
  state.zoom = 1; state.panX = 0; state.panY = 0;

  emptyDropZone.classList.add('hidden');
  canvasHolder.classList.remove('hidden');

  setBusy(true, p.isRaw ? 'RAW 사진 현상 중…' : '사진 불러오는 중…');
  try {
    const img = await loadHtmlImage(p.previewUrl);
    state.activeImg = img;
    p.width = img.naturalWidth;
    p.height = img.naturalHeight;
    glEngine.setImage(img);
    applyActiveMyFilterLut(p);

    // Update topbar info
    $('photoTitle').textContent = p.name;
    const badge = $('photoBadge');
    badge.textContent = p.isRaw ? `RAW · ${p.ext}` : `${p.ext}`;
    badge.classList.remove('hidden');

    const ex = p.exif || {};
    const parts = [];
    if (ex.camera) parts.push(ex.camera);
    if (ex.aperture) parts.push(ex.aperture);
    if (ex.shutter) parts.push(ex.shutter);
    if (ex.iso) parts.push(ex.iso);
    if (ex.focalLength) parts.push(ex.focalLength);
    const exEl = $('exifSummary');
    if (parts.length) {
      exEl.textContent = parts.join(' · ');
      exEl.classList.remove('hidden');
    } else {
      exEl.classList.add('hidden');
    }

    updateUndoButtons();
    updateMyFilterStrengthUi();
    renderFilmstrip();
    renderRightTab();
    renderNow(true);
  } catch (err) {
    showToast('사진 로드 실패: ' + err.message);
  } finally {
    setBusy(false);
  }
}

function loadHtmlImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지 디코딩 실패'));
    img.src = url;
  });
}

function removePhotosByIds(ids, silent = false) {
  if (!ids || ids.length === 0) return;
  const idSet = new Set(ids);
  const prevIdx = state.photos.findIndex((p) => p.id === state.activeId);
  const removedActive = idSet.has(state.activeId);
  const removed = state.photos.filter((p) => idSet.has(p.id));
  if (removed.length === 0) return;

  removed.forEach((p) => callHost('removePhoto', { id: p.id }).catch(() => {}));
  state.photos = state.photos.filter((p) => !idSet.has(p.id));

  if (removedActive) {
    if (state.photos.length > 0) {
      const nextIdx = Math.min(Math.max(0, prevIdx), state.photos.length - 1);
      selectPhoto(state.photos[nextIdx].id);
    } else {
      state.activeId = null;
      state.activeImg = null;
      state.activeMaskId = null;
      state.compareMode = 'after';
      canvasHolder.classList.add('hidden');
      $('viewportHud').classList.add('hidden');
      emptyDropZone.classList.remove('hidden');
      $('photoTitle').textContent = '사진을 열어주세요';
      $('photoBadge').classList.add('hidden');
      $('exifSummary').classList.add('hidden');
      $('histDimLabel').textContent = '';
      histCanvas.getContext('2d').clearRect(0, 0, histCanvas.width, histCanvas.height);
      updateUndoButtons();
      renderRightTab();
    }
  } else if (state.activeTab === 'export') {
    renderRightTab();
  }
  renderFilmstrip();
  if (!silent) showToast(`${removed.length}장의 사진을 목록에서 제거했습니다.`);
}

function renderFilmstrip() {
  const track = $('filmstripTrack');
  const favCount = state.photos.filter((p) => p.fav).length;
  $('filterAll').textContent = `전체 (${state.photos.length})`;
  $('filterFav').textContent = `♥ 하트만 (${favCount})`;
  $('filterAll').classList.toggle('active', state.filmFilter === 'all');
  $('filterFav').classList.toggle('active', state.filmFilter === 'fav');

  const visible = state.filmFilter === 'fav' ? state.photos.filter((p) => p.fav) : state.photos;
  const selCount = state.photos.filter((p) => p.selected).length;
  $('statusSummary').textContent = state.photos.length
    ? `전체 ${state.photos.length}장 · 선택 ${selCount}장 · 하트 ${favCount}장`
    : '준비됨';

  track.innerHTML = '';
  visible.forEach((p, idx) => {
    const card = document.createElement('div');
    card.className = 'thumb-card' +
      (p.id === state.activeId ? ' active' : '') +
      (p.selected ? ' selected' : '');
    card.dataset.id = p.id;
    card.title = p.name;

    const img = document.createElement('img');
    img.src = p.thumbUrl;
    img.loading = 'lazy';
    card.appendChild(img);

    const del = document.createElement('button');
    del.className = 'thumb-del';
    del.textContent = '✕';
    del.title = '목록에서 제거 (Del)';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      removePhotosByIds([p.id]);
    });
    card.appendChild(del);

    if (isEditModified(p.edit) || p.masks.length > 0) {
      const dot = document.createElement('span');
      dot.className = 'thumb-edited';
      card.appendChild(dot);
    }

    if (p.isRaw) {
      const ext = document.createElement('span');
      ext.className = 'thumb-ext';
      ext.textContent = p.ext;
      card.appendChild(ext);
    }

    const fav = document.createElement('button');
    fav.className = 'thumb-fav' + (p.fav ? ' on' : '');
    fav.textContent = p.fav ? '♥' : '♡';
    fav.title = 'A컷 선별 (P)';
    fav.addEventListener('click', (e) => {
      e.stopPropagation();
      p.fav = !p.fav;
      renderFilmstrip();
    });
    card.appendChild(fav);

    const nm = document.createElement('div');
    nm.className = 'thumb-name';
    nm.textContent = p.name;
    card.appendChild(nm);

    card.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey) {
        p.selected = !p.selected;
      } else if (e.shiftKey && state.lastClickedIndex >= 0) {
        const [a, b] = [Math.min(state.lastClickedIndex, idx), Math.max(state.lastClickedIndex, idx)];
        for (let i = a; i <= b; i++) visible[i].selected = true;
      } else {
        selectPhoto(p.id);
      }
      state.lastClickedIndex = idx;
      renderFilmstrip();
    });

    track.appendChild(card);
  });

  // Always show a convenient "+ 추가" card at the end of the filmstrip
  const addCard = document.createElement('button');
  addCard.type = 'button';
  addCard.className = 'thumb-add-card';
  addCard.title = '사진 추가 (Ctrl+O)';
  addCard.innerHTML = '<span>＋</span><span>추가</span>';
  addCard.addEventListener('click', () => $('btnOpenFiles').click());
  track.appendChild(addCard);
}

// =========================================================================
// MyFilter & Presets
// =========================================================================
function applyActiveMyFilterLut(photo) {
  if (!photo || !photo.edit.myFilterId) {
    glEngine.setMyFilterLut(null);
    return;
  }
  const mf = state.myFilters.find((x) => x.id === photo.edit.myFilterId);
  if (!mf) { glEngine.setMyFilterLut(null); return; }
  glEngine.setMyFilterLut(buildMyFilterLut3D(mf));
}

function updateMyFilterStrengthUi() {
  const p = getActivePhoto();
  const row = $('myFilterStrengthRow');
  const has = p && !!p.edit.myFilterId;
  row.classList.toggle('hidden', !has);
  if (has) {
    $('mfStrength').value = p.edit.myFilterStrength;
    $('mfStrengthVal').textContent = p.edit.myFilterStrength + '%';
  }
}

function renderLeftSidebar() {
  // MyFilter grid
  const mfGrid = $('myFilterGrid');
  if (state.myFilters.length === 0) {
    mfGrid.innerHTML = '<div class="mf-empty">마음에 드는 사진으로<br/>나만의 색감 필터를 추출해 보세요.</div>';
  } else {
    const activeMf = getActivePhoto()?.edit.myFilterId;
    mfGrid.innerHTML = state.myFilters.map((mf) => `
      <div class="mf-card ${mf.id === activeMf ? 'active' : ''}" data-mf="${mf.id}" title="${mf.name}">
        <img src="${mf.thumb}" alt="${mf.name}" />
        <div class="mf-name">${mf.name}</div>
        <button class="mf-del" data-del-mf="${mf.id}" title="삭제">✕</button>
      </div>
    `).join('');

    mfGrid.querySelectorAll('.mf-card').forEach((card) => {
      card.addEventListener('click', () => {
        const p = getActivePhoto();
        if (!p) { showToast('먼저 사진을 열어주세요.'); return; }
        pushUndo(p);
        const id = card.dataset.mf;
        p.edit.myFilterId = p.edit.myFilterId === id ? null : id;
        applyActiveMyFilterLut(p);
        updateMyFilterStrengthUi();
        renderLeftSidebar();
        scheduleRender(true);
      });
    });

    mfGrid.querySelectorAll('[data-del-mf]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = btn.dataset.delMf;
        await callHost('deletePreset', { category: 'myfilters', id });
        state.myFilters = state.myFilters.filter((x) => x.id !== id);
        renderLeftSidebar();
        showToast('마이필터를 삭제했습니다.');
      });
    });
  }

  // Review One-Click Sets
  const setsEl = $('reviewSetsList');
  setsEl.innerHTML = REVIEW_SETS.map((s) => `
    <button type="button" class="set-card" data-set="${s.id}">
      <div class="s-title">${s.name}</div>
      <div class="s-desc">${s.desc}</div>
    </button>
  `).join('');
  setsEl.querySelectorAll('[data-set]').forEach((b) => {
    b.addEventListener('click', () => applyReviewSet(b.dataset.set));
  });

  // Presets Grid (8 built-in + user saved)
  const pGrid = $('presetsGrid');
  const allPresets = [...BUILTIN_PRESETS, ...state.userPresets];
  pGrid.innerHTML = allPresets.map((pr) => `
    <button type="button" class="preset-chip" data-preset="${pr.id}" title="${pr.badge || '사용자 프리셋'}">
      <span class="preset-swatch" style="background:${pr.swatch || 'linear-gradient(135deg,#2dd4bf,#0ea5e9)'}"></span>
      <span class="preset-name">${pr.name}</span>
      ${pr.isUser ? `<span class="mf-del" data-del-pr="${pr.id}">✕</span>` : ''}
    </button>
  `).join('');
  pGrid.querySelectorAll('[data-preset]').forEach((b) => {
    b.addEventListener('click', () => {
      const p = getActivePhoto();
      if (!p) { showToast('먼저 사진을 열어주세요.'); return; }
      const pr = allPresets.find((x) => x.id === b.dataset.preset);
      if (!pr) return;
      pushUndo(p);
      p.edit = applyPresetPatch(p.edit, pr.patch);
      applyActiveMyFilterLut(p);
      updateMyFilterStrengthUi();
      renderRightTab();
      scheduleRender(true);
      showToast(`프리셋 적용: ${pr.name}`);
    });
  });
  pGrid.querySelectorAll('[data-del-pr]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.delPr;
      await callHost('deletePreset', { category: 'develop', id });
      state.userPresets = state.userPresets.filter((x) => x.id !== id);
      renderLeftSidebar();
    });
  });
}

async function applyReviewSet(setId) {
  const s = REVIEW_SETS.find((x) => x.id === setId);
  const p = getActivePhoto();
  if (!s || !p) { showToast('먼저 사진을 열어주세요.'); return; }
  pushUndo(p);
  const preset = BUILTIN_PRESETS.find((x) => x.id === s.presetId);
  if (preset) p.edit = applyPresetPatch(p.edit, preset.patch);
  applyActiveMyFilterLut(p);
  updateMyFilterStrengthUi();
  if (s.cropAspect === '1:1') applyAspectCrop(p, '1:1');
  Object.assign(state.exportCfg, s.exportCfg);
  renderRightTab();
  scheduleRender(true);

  if (s.autoCutout) {
    await runAiMaskAction('sticker');
  }
  showToast(`'${s.name}' 적용 완료!`);
}

async function createMyFilterFromPhoto() {
  try {
    const res = await callHost('openRefImage');
    if (!res) return;
    setBusy(true, '레퍼런스 색감 분석 중…');
    const img = await loadHtmlImage(res.url);
    const c = document.createElement('canvas');
    const scale = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
    c.width = Math.max(16, Math.round(img.naturalWidth * scale));
    c.height = Math.max(16, Math.round(img.naturalHeight * scale));
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const imgData = ctx.getImageData(0, 0, c.width, c.height);

    // Mini thumbnail for card
    const tc = document.createElement('canvas');
    tc.width = 96; tc.height = 64;
    tc.getContext('2d').drawImage(img, 0, 0, 96, 64);
    const thumb = tc.toDataURL('image/jpeg', 0.72);

    const profile = extractMyFilterProfile(imgData, res.name.slice(0, 14) || '마이필터', thumb);
    await callHost('savePreset', { category: 'myfilters', id: profile.id, preset: profile });
    state.myFilters.unshift(profile);

    const p = getActivePhoto();
    if (p) {
      pushUndo(p);
      p.edit.myFilterId = profile.id;
      p.edit.myFilterStrength = 70;
      applyActiveMyFilterLut(p);
      updateMyFilterStrengthUi();
      scheduleRender(true);
    }
    renderLeftSidebar();
    showToast(`마이필터 '${profile.name}' 생성 완료!`);
  } catch (err) {
    showToast('마이필터 생성 실패: ' + err.message);
  } finally {
    setBusy(false);
  }
}

async function saveCurrentAsPreset() {
  const p = getActivePhoto();
  if (!p) { showToast('먼저 사진을 열어주세요.'); return; }
  const name = prompt('저장할 프리셋 이름을 입력하세요:', '내 리뷰 프리셋');
  if (!name || !name.trim()) return;
  const preset = {
    id: 'up_' + Date.now(),
    name: name.trim(),
    isUser: true,
    swatch: 'linear-gradient(135deg,#2dd4bf,#f59e0b)',
    patch: cloneEdit(p.edit)
  };
  delete preset.patch.crop;
  await callHost('savePreset', { category: 'develop', id: preset.id, preset });
  state.userPresets.unshift(preset);
  renderLeftSidebar();
  showToast(`프리셋 '${preset.name}' 저장됨`);
}

function applyAutoTone() {
  const p = getActivePhoto();
  if (!p || !state.activeImg) { showToast('먼저 사진을 열어주세요.'); return; }
  const off = document.createElement('canvas');
  const scale = Math.min(1, 320 / Math.max(state.activeImg.naturalWidth, state.activeImg.naturalHeight));
  off.width = Math.max(16, Math.round(state.activeImg.naturalWidth * scale));
  off.height = Math.max(16, Math.round(state.activeImg.naturalHeight * scale));
  const ctx = off.getContext('2d');
  ctx.drawImage(state.activeImg, 0, 0, off.width, off.height);
  const imgData = ctx.getImageData(0, 0, off.width, off.height);

  const auto = computeAutoAdjustments(imgData);
  pushUndo(p);
  Object.assign(p.edit, auto);
  renderRightTab();
  scheduleRender(true);
  showToast('원클릭 자동 보정(노출·WB·톤) 완료!');
}

async function runAiMaskAction(mode = 'select') {
  const p = getActivePhoto();
  if (!p || !state.activeImg) { showToast('먼저 사진을 열어주세요.'); return; }
  setBusy(true, 'AI 엔진 준비 중…');
  try {
    pushUndo(p);
    const { w, h } = getMaskWorkingSize(p);
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    glEngine.render(p.edit, [], { overrideWidth: w, overrideHeight: h });
    off.getContext('2d').drawImage(glCanvas, 0, 0, w, h);

    const data = await runAiSubjectSelect(off, w, h, (msg) => {
      $('busyText').textContent = msg;
    });

    const isSticker = mode === 'sticker' || mode === true;
    const isBgBlur = mode === 'bg_blur';
    const targetName = isBgBlur ? '배경 아웃포커싱' : isSticker ? 'AI 누끼' : 'AI 선택';
    const targetEffect = isBgBlur ? 'blur' : isSticker ? 'cutout' : 'none';

    let m = null;
    if (!isSticker && !isBgBlur) {
      const cur = getActiveMask();
      if (cur && (cur.name === 'AI 선택' || cur.name === '선택 영역')) m = cur;
    }
    if (!m) m = p.masks.find((x) => x.name === targetName) || null;
    if (!m) {
      m = createDefaultMaskLayer(targetName);
      p.masks.push(m);
    }
    m.buffer = { width: w, height: h, data };
    m.visible = true;
    m.effect = targetEffect;

    if (isBgBlur) {
      m.inverted = true;
      m.blurStrength = 18;
      m.feather = 3;
      m.outlineEnabled = false;
      state.showMaskOverlay = false;
    } else if (isSticker) {
      m.inverted = false;
      m.feather = 1;
      m.outlineEnabled = true;
      m.outlineStyle = 'solid';
      m.outlineColor = '#ffffff';
      m.outlineWidth = 10;
      state.showMaskOverlay = false;
    } else {
      // Step 1: Select ONLY — show crisp dashed contour over intact photo!
      m.inverted = false;
      m.feather = 1;
      m.outlineEnabled = false;
      state.showMaskOverlay = true;
    }

    state.activeMaskId = m.id;
    state.activeTab = 'mask';
    if (state.compareMode === 'before' || state.compareMode === 'side') {
      state.compareMode = 'after';
    }
    syncTabButtons();
    syncCompareUi();
    renderRightTab();
    scheduleRender(true);
    showToast(isBgBlur ? '배경 아웃포커싱 적용 완료!' : isSticker ? 'AI 피사체 누끼 완료!' : 'AI 영역 선택 완료! 2단계에서 효과를 선택하세요.', 2800);
  } catch (err) {
    showToast('AI 선택 실패: ' + err.message, 3500);
  } finally {
    setBusy(false);
  }
}

// =========================================================================
// Crop Helpers
// =========================================================================
function applyAspectCrop(photo, aspectStr) {
  const c = photo.edit.crop;
  c.aspect = aspectStr;
  if (aspectStr === 'free' || aspectStr === 'orig') {
    c.x = 0; c.y = 0; c.w = 1; c.h = 1;
    return;
  }
  const [aw, ah] = aspectStr.split(':').map(Number);
  const targetRatio = aw / ah;
  const dims = glEngine.getOutputDimensions(photo.edit, true);
  const imgRatio = dims.baseW / Math.max(1, dims.baseH);
  if (imgRatio > targetRatio) {
    c.h = 1;
    c.w = Math.min(1, targetRatio / imgRatio);
    c.x = (1 - c.w) * 0.5;
    c.y = 0;
  } else {
    c.w = 1;
    c.h = Math.min(1, imgRatio / targetRatio);
    c.x = 0;
    c.y = (1 - c.h) * 0.5;
  }
}

// =========================================================================
// Right Inspector (5 Tabs)
// =========================================================================
function syncTabButtons() {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === state.activeTab);
  });
}

function renderRightTab() {
  const p = getActivePhoto();
  const tab = state.activeTab;

  if (tab === 'filter') {
    tabBody.innerHTML = `
      ${accHtml('f_auto', '원클릭 자동 보정 (RAW 초보 추천)', `
        <p class="muted-xs" style="margin:6px 0 8px">칙칙한 RAW 사진이나 어두운 사진의 노출·대비·화이트밸런스를 자동으로 맞춥니다.</p>
        <button id="rf_auto" class="btn btn-primary-soft btn-full">✨ 자동 톤 & WB 적용</button>
      `, true)}
      ${accHtml('f_mf', '갤럭시 마이필터 (레퍼런스 색감)', `
        <p class="muted-xs" style="margin:6px 0 8px">마음에 드는 사진의 색감과 명암 분포(LAB 3D LUT)를 추출해 현재/여러 사진에 똑같이 입힙니다.</p>
        <button id="rf_extract" class="btn btn-teal btn-full">+ 사진에서 필터 추출하기</button>
        ${p && p.edit.myFilterId ? sliderHtml('rf_mf_str', '적용 강도', 0, 100, 1, p.edit.myFilterStrength, (v) => v + '%') +
          '<button id="rf_mf_clear" class="btn btn-xs btn-danger mt-8 btn-full">마이필터 해제</button>' : ''}
      `, true)}
      ${accHtml('f_lut', '.cube 3D LUT 파일', `
        <div class="field-row">
          <span class="muted-xs">${state.cubeLut ? state.cubeLut.name : '불러온 LUT 없음'}</span>
          <button id="rf_load_lut" class="btn btn-xs">불러오기</button>
        </div>
        ${state.cubeLut && p ? sliderHtml('rf_lut_str', 'LUT 강도', 0, 100, 1, p.edit.lutStrength, (v) => v + '%') +
          '<button id="rf_lut_clear" class="btn btn-xs btn-danger mt-8 btn-full">LUT 해제</button>' : ''}
      `, true)}
      ${accHtml('f_save', '현재 보정을 프리셋으로 저장', `
        <button id="rf_save_pr" class="btn btn-full mt-8">+ 프리셋 저장</button>
      `, true)}
    `;
    tabBody.querySelector('#rf_auto').onclick = applyAutoTone;
    tabBody.querySelector('#rf_extract').onclick = createMyFilterFromPhoto;
    tabBody.querySelector('#rf_save_pr').onclick = saveCurrentAsPreset;
    if (p && p.edit.myFilterId) {
      bindSlider(tabBody, 'rf_mf_str', (v) => Math.round(v) + '%',
        (v) => { p.edit.myFilterStrength = v; updateMyFilterStrengthUi(); scheduleRender(true); },
        () => {});
      tabBody.querySelector('#rf_mf_clear').onclick = () => {
        p.edit.myFilterId = null; applyActiveMyFilterLut(p); updateMyFilterStrengthUi();
        renderLeftSidebar(); renderRightTab(); scheduleRender(true);
      };
    }
    tabBody.querySelector('#rf_load_lut').onclick = async () => {
      try {
        const res = await callHost('openCubeLut');
        if (!res) return;
        const lut = parseCubeLut(res.content);
        state.cubeLut = { name: res.name, lut };
        glEngine.setCubeLut(lut);
        renderRightTab();
        scheduleRender(true);
        showToast(`.cube LUT '${res.name}' 로드됨`);
      } catch (err) {
        showToast(err.message);
      }
    };
    if (state.cubeLut && p) {
      bindSlider(tabBody, 'rf_lut_str', (v) => Math.round(v) + '%',
        (v) => { p.edit.lutStrength = v; scheduleRender(true); }, () => {});
      tabBody.querySelector('#rf_lut_clear').onclick = () => {
        state.cubeLut = null; glEngine.setCubeLut(null); renderRightTab(); scheduleRender(true);
      };
    }
    return;
  }

  if (tab === 'develop') {
    const e = p ? p.edit : createDefaultEdit();
    const hslVals = e.hsl[state.hslChannel] || [0, 0, 0];
    const fmtSign = (v) => (v > 0 ? '+' + v : '' + v);
    const fmtEv = (v) => (v > 0 ? '+' : '') + Number(v).toFixed(2);

    const basicHtml = [
      sliderHtml('d_temp', '색온도', -100, 100, 1, e.temperature, fmtSign),
      sliderHtml('d_tint', '색조', -100, 100, 1, e.tint, fmtSign),
      sliderHtml('d_exp', '노출 (EV)', -3, 3, 0.05, e.exposure, fmtEv),
      sliderHtml('d_con', '대비', -100, 100, 1, e.contrast, fmtSign),
      sliderHtml('d_hi', '하이라이트', -100, 100, 1, e.highlights, fmtSign),
      sliderHtml('d_sh', '섀도우', -100, 100, 1, e.shadows, fmtSign),
      sliderHtml('d_wh', '흰색 계열', -100, 100, 1, e.whites, fmtSign),
      sliderHtml('d_bl', '검정 계열', -100, 100, 1, e.blacks, fmtSign),
      sliderHtml('d_vib', '생동감', -100, 100, 1, e.vibrance, fmtSign),
      sliderHtml('d_sat', '채도', -100, 100, 1, e.saturation, fmtSign)
    ].join('');

    const curveHtml = `
      <div class="seg-row">
        ${[['rgb', 'RGB'], ['r', 'R'], ['g', 'G'], ['b', 'B']].map(([k, l]) =>
          `<button type="button" class="seg-btn ${state.curveChannel === k ? 'active' : ''}" data-curve="${k}">${l}</button>`
        ).join('')}
      </div>
      <div class="curve-wrap"><canvas id="curveCanvas" class="curve-canvas"></canvas></div>
      <div class="field-row">
        <span class="muted-xs">클릭: 점 추가 · 더블클릭: 삭제</span>
        <button id="d_curve_reset" class="btn btn-xs">커브 초기화</button>
      </div>
    `;

    const hslHtml = `
      ${renderHslDotsHtml(state.hslChannel)}
      ${sliderHtml('d_hsl_h', '색조', -100, 100, 1, hslVals[0], fmtSign)}
      ${sliderHtml('d_hsl_s', '채도', -100, 100, 1, hslVals[1], fmtSign)}
      ${sliderHtml('d_hsl_l', '휘도', -100, 100, 1, hslVals[2], fmtSign)}
    `;

    const gradeHtml = `
      <div class="wheels-grid">
        <div class="wheel-item"><canvas id="w_sh"></canvas><span>어두운 영역</span></div>
        <div class="wheel-item"><canvas id="w_md"></canvas><span>중간톤</span></div>
        <div class="wheel-item"><canvas id="w_hi"></canvas><span>밝은 영역</span></div>
      </div>
      ${sliderHtml('d_gr_bal', '밸런스', -100, 100, 1, e.grading.balance, fmtSign)}
      <div class="muted-xs mt-8">휠 더블클릭으로 개별 초기화</div>
    `;

    const detailHtml = [
      sliderHtml('d_cl', '명료도', -100, 100, 1, e.clarity, fmtSign),
      sliderHtml('d_dh', '디헤이즈', -100, 100, 1, e.dehaze, fmtSign),
      sliderHtml('d_shp', '샤프닝', 0, 100, 1, e.sharpening, (v) => v),
      sliderHtml('d_nr', '노이즈 감소', 0, 100, 1, e.noiseReduction, (v) => v),
      sliderHtml('d_vig', '비네팅', -100, 100, 1, e.vignette, fmtSign),
      sliderHtml('d_grn', '필름 그레인', 0, 100, 1, e.grain, (v) => v)
    ].join('');

    tabBody.innerHTML =
      accHtml('basic', '기본 보정', basicHtml, state.accOpen.basic) +
      accHtml('curve', '톤 커브', curveHtml, state.accOpen.curve) +
      accHtml('hsl', 'HSL 색상 믹서 (8색)', hslHtml, state.accOpen.hsl) +
      accHtml('grading', '3-Way 컬러 그레이딩', gradeHtml, state.accOpen.grading) +
      accHtml('detail', '디테일 & 효과', detailHtml, state.accOpen.detail);

    bindAccordions(tabBody, state.accOpen);
    if (!p) return;

    const mapBasic = [
      ['d_temp', 'temperature', fmtSign],
      ['d_tint', 'tint', fmtSign],
      ['d_exp', 'exposure', fmtEv],
      ['d_con', 'contrast', fmtSign],
      ['d_hi', 'highlights', fmtSign],
      ['d_sh', 'shadows', fmtSign],
      ['d_wh', 'whites', fmtSign],
      ['d_bl', 'blacks', fmtSign],
      ['d_vib', 'vibrance', fmtSign],
      ['d_sat', 'saturation', fmtSign],
      ['d_cl', 'clarity', fmtSign],
      ['d_dh', 'dehaze', fmtSign],
      ['d_shp', 'sharpening', (v) => Math.round(v)],
      ['d_nr', 'noiseReduction', (v) => Math.round(v)],
      ['d_vig', 'vignette', fmtSign],
      ['d_grn', 'grain', (v) => Math.round(v)]
    ];
    mapBasic.forEach(([id, key, fmt]) => {
      let pushed = false;
      bindSlider(tabBody, id, fmt,
        (v) => { if (!pushed) { pushUndo(p); pushed = true; } p.edit[key] = v; scheduleRender(true); },
        (v) => { p.edit[key] = v; pushed = false; scheduleRender(true); });
    });

    // Tone curve
    tabBody.querySelectorAll('[data-curve]').forEach((b) => {
      b.onclick = () => { state.curveChannel = b.dataset.curve; renderRightTab(); };
    });
    const curveCanvas = tabBody.querySelector('#curveCanvas');
    if (curveCanvas) {
      mountToneCurveEditor(curveCanvas, p.edit.curves[state.curveChannel], state.curveChannel,
        () => scheduleRender(true),
        () => { pushUndo(p); scheduleRender(true); });
    }
    const cReset = tabBody.querySelector('#d_curve_reset');
    if (cReset) cReset.onclick = () => { pushUndo(p); p.edit.curves[state.curveChannel] = [[0, 0], [1, 1]]; renderRightTab(); scheduleRender(true); };

    // HSL mixer
    tabBody.querySelectorAll('[data-hsl]').forEach((b) => {
      b.onclick = () => { state.hslChannel = b.dataset.hsl; renderRightTab(); };
    });
    ['d_hsl_h', 'd_hsl_s', 'd_hsl_l'].forEach((id, ci) => {
      let pushed = false;
      bindSlider(tabBody, id, fmtSign,
        (v) => { if (!pushed) { pushUndo(p); pushed = true; } p.edit.hsl[state.hslChannel][ci] = v; scheduleRender(true); },
        (v) => { p.edit.hsl[state.hslChannel][ci] = v; pushed = false; scheduleRender(true); });
    });

    // 3-Way Wheels
    const wheelDefs = [['w_sh', 'shadows'], ['w_md', 'midtones'], ['w_hi', 'highlights']];
    wheelDefs.forEach(([cid, key]) => {
      const wc = tabBody.querySelector('#' + cid);
      if (wc) {
        mountColorWheel(wc, p.edit.grading[key], () => scheduleRender(true), () => scheduleRender(true));
      }
    });
    bindSlider(tabBody, 'd_gr_bal', fmtSign,
      (v) => { p.edit.grading.balance = v; scheduleRender(true); }, () => {});
    return;
  }

  if (tab === 'crop') {
    const c = p ? p.edit.crop : createDefaultEdit().crop;
    const ratios = ['free', 'orig', '1:1', '4:3', '3:4', '16:9', '9:16'];
    const labels = { free: '자유', orig: '원본', '1:1': '1:1', '4:3': '4:3', '3:4': '3:4', '16:9': '16:9', '9:16': '9:16' };
    tabBody.innerHTML = `
      ${accHtml('c_ratio', '크롭 비율', `
        <div class="ratio-grid">
          ${ratios.map((r) => `<button type="button" class="btn btn-xs ${c.aspect === r ? 'active' : ''}" data-ratio="${r}">${labels[r]}</button>`).join('')}
        </div>
        <p class="muted-xs mt-8">캔버스 모서리를 드래그해 자를 영역을 맞추고, 다른 탭으로 이동하면 크롭이 적용된 상태로 보입니다.</p>
      `, true)}
      ${accHtml('c_rot', '수평 & 회전 / 반전', `
        ${sliderHtml('c_str', '수평 회전', -45, 45, 0.2, c.straighten, (v) => Number(v).toFixed(1) + '°')}
        <div class="btn-grid-2">
          <button id="c_rotL" class="btn">↶ 90° 왼쪽</button>
          <button id="c_rotR" class="btn">↷ 90° 오른쪽</button>
          <button id="c_flipH" class="btn ${c.flipH ? 'active' : ''}">⇆ 좌우 반전</button>
          <button id="c_flipV" class="btn ${c.flipV ? 'active' : ''}">⇅ 상하 반전</button>
        </div>
        <button id="c_reset" class="btn btn-danger btn-full mt-8">크롭·회전 초기화</button>
      `, true)}
    `;
    if (!p) return;
    tabBody.querySelectorAll('[data-ratio]').forEach((b) => {
      b.onclick = () => { pushUndo(p); applyAspectCrop(p, b.dataset.ratio); renderRightTab(); scheduleRender(true); };
    });
    bindSlider(tabBody, 'c_str', (v) => Number(v).toFixed(1) + '°',
      (v) => { p.edit.crop.straighten = v; scheduleRender(false); },
      (v) => { p.edit.crop.straighten = v; scheduleRender(true); });
    tabBody.querySelector('#c_rotL').onclick = () => { pushUndo(p); p.edit.crop.rotate90 = (p.edit.crop.rotate90 + 3) % 4; scheduleRender(true); };
    tabBody.querySelector('#c_rotR').onclick = () => { pushUndo(p); p.edit.crop.rotate90 = (p.edit.crop.rotate90 + 1) % 4; scheduleRender(true); };
    tabBody.querySelector('#c_flipH').onclick = () => { pushUndo(p); p.edit.crop.flipH = !p.edit.crop.flipH; renderRightTab(); scheduleRender(true); };
    tabBody.querySelector('#c_flipV').onclick = () => { pushUndo(p); p.edit.crop.flipV = !p.edit.crop.flipV; renderRightTab(); scheduleRender(true); };
    tabBody.querySelector('#c_reset').onclick = () => { pushUndo(p); p.edit.crop = createDefaultEdit().crop; renderRightTab(); scheduleRender(true); };
    return;
  }

  if (tab === 'mask') {
    const masks = p ? p.masks : [];
    const active = getActiveMask();
    const t = state.maskTool;
    const effMap = { none: '선택만', mosaic: '모자이크', blur: '블러', cutout: '배경제거', adjust: '부분보정' };

    let effectBody = '';
    if (active) {
      effectBody = `
        <button type="button" class="seg-btn ${active.effect === 'none' ? 'active' : ''}" data-eff="none" style="width:100%;margin-top:6px">선택만 (원본 위에서 영역 확인·수정)</button>
        <div class="btn-grid-4">
          ${[['mosaic', '모자이크'], ['blur', '블러'], ['cutout', '배경제거'], ['adjust', '부분보정']].map(([k, l]) =>
            `<button type="button" class="seg-btn ${active.effect === k ? 'active' : ''}" data-eff="${k}" style="white-space:nowrap;padding:0 4px">${l}</button>`
          ).join('')}
        </div>
        ${active.effect === 'none' ? '<p class="muted-xs" style="margin:6px 0">영역이 잡혔습니다! 위에서 <strong>모자이크·블러·배경제거·부분보정</strong> 중 원하는 효과를 누르세요.</p>' : ''}
        ${active.effect === 'mosaic' ? sliderHtml('m_mos', '블록 크기', 4, 60, 1, active.mosaicSize, (v) => v + 'px') : ''}
        ${active.effect === 'blur' ? sliderHtml('m_blur', '블러 강도', 1, 50, 1, active.blurStrength, (v) => v) : ''}
        ${active.effect === 'cutout' ? `
          <label class="check-row"><input type="checkbox" id="m_out_on" ${active.outlineEnabled ? 'checked' : ''} /> 투명 PNG 외곽선 (스티커 테두리)</label>
          ${active.outlineEnabled ? `
            <div class="seg-row mt-8">
              <button type="button" class="seg-btn ${active.outlineStyle === 'solid' ? 'active' : ''}" data-ost="solid">실선</button>
              <button type="button" class="seg-btn ${active.outlineStyle === 'dashed' ? 'active' : ''}" data-ost="dashed">점선</button>
            </div>
            <div class="field-row"><label>테두리 색</label><input type="color" id="m_out_col" value="${active.outlineColor}" /></div>
            ${sliderHtml('m_out_w', '두께', 1, 30, 1, active.outlineWidth, (v) => v + 'px')}
          ` : ''}
        ` : ''}
        ${active.effect === 'adjust' ? [
          sliderHtml('ma_exp', '노출 (EV)', -2.5, 2.5, 0.05, active.adjust.exposure, (v) => (v > 0 ? '+' : '') + Number(v).toFixed(2)),
          sliderHtml('ma_con', '대비', -100, 100, 1, active.adjust.contrast, (v) => v),
          sliderHtml('ma_temp', '색온도', -100, 100, 1, active.adjust.temperature, (v) => v),
          sliderHtml('ma_tint', '색조', -100, 100, 1, active.adjust.tint, (v) => v),
          sliderHtml('ma_sat', '채도', -100, 100, 1, active.adjust.saturation, (v) => v),
          sliderHtml('ma_cl', '명료도', -100, 100, 1, active.adjust.clarity, (v) => v)
        ].join('') : ''}
        ${active.effect !== 'none' ? `
          ${sliderHtml('mk_feath', '페더링', 0, 40, 1, active.feather, (v) => v + 'px')}
          ${sliderHtml('mk_exp', '여백(팽창/침식)', -20, 20, 1, active.expand, (v) => (v > 0 ? '+' : '') + v)}
        ` : ''}
      `;
    } else {
      effectBody = '<p class="muted-xs" style="margin:6px 0">먼저 위 <strong>1단계</strong>에서 영역을 잡은 뒤, 여기에서 원하는 효과를 적용하세요.</p>';
    }

    tabBody.innerHTML = `
      ${accHtml('mk_step1', '1단계 · 영역 선택 (먼저 영역 잡기)', `
        <button id="mk_ai_run" class="btn btn-primary-soft btn-full" style="height:30px">🤖 AI 피사체 선택 (영역만 잡기)</button>
        <div class="mode-switch">
          <button type="button" id="mk_mode_add" class="mode-btn add ${!state.maskSubtract ? 'active' : ''}">＋ 영역 추가</button>
          <button type="button" id="mk_mode_sub" class="mode-btn sub ${state.maskSubtract ? 'active' : ''}">－ 영역 빼기</button>
        </div>
        <div class="tool-grid-5">
          <button type="button" class="btn btn-xs ${t === 'wand' ? 'active' : ''}" data-mtool="wand" title="클릭 또는 드래그로 비슷한 색 영역 자동 선택">✨ 빠른선택</button>
          <button type="button" class="btn btn-xs ${t === 'poly' ? 'active' : ''}" data-mtool="poly" title="모서리를 탁탁 클릭해 선택 (시작점/더블클릭/Enter 완료)">📐 다각형</button>
          <button type="button" class="btn btn-xs ${t === 'magnetic' ? 'active' : ''}" data-mtool="magnetic" title="윤곽선 따라 이동하면 경계에 자동 밀착 (더블클릭/Enter 완료)">🧲 자석</button>
          <button type="button" class="btn btn-xs ${t === 'brush' ? 'active' : ''}" data-mtool="brush">🖌 브러시</button>
          <button type="button" class="btn btn-xs ${t === 'rect' ? 'active' : ''}" data-mtool="rect">▭ 사각형</button>
          <button type="button" class="btn btn-xs ${t === 'ellipse' ? 'active' : ''}" data-mtool="ellipse">◯ 원형</button>
        </div>
        <div class="muted-xs mt-8">${t === 'poly'
          ? '클릭: 점 찍기 · 시작점/더블클릭/Enter: 완료 · 우클릭: 점 취소'
          : t === 'magnetic'
          ? '경계 따라 이동: 자동 붙기 · 클릭: 고정 · 더블클릭/Enter: 완료'
          : '드래그로 선택 · 우클릭/Alt: 빼기 · Shift+휠: 크기'}</div>
        ${(t === 'wand' || t === 'brush' || t === 'qmosaic_brush' || t === 'qblur_brush') ?
          sliderHtml('mk_bsize', '브러시 크기', 4, 160, 1, state.brushSize, (v) => v + 'px') : ''}
        ${(t === 'brush' || t === 'qmosaic_brush' || t === 'qblur_brush') ?
          sliderHtml('mk_bhard', '경도', 5, 100, 1, Math.round(state.brushHardness * 100), (v) => v + '%') : ''}
        ${t === 'wand' ?
          sliderHtml('mk_wtol', '오차 범위', 4, 90, 1, state.wandTolerance, (v) => v) +
          `<label class="check-row"><input type="checkbox" id="mk_wcont" ${state.wandContiguous ? 'checked' : ''} /> 인접 영역만 선택</label>` : ''}
        ${active ? `
          <div class="btn-grid-2 mt-8">
            <button id="mk_inv" class="btn btn-xs ${active.inverted ? 'active' : ''}">⇄ 영역 반전</button>
            <button id="mk_clear" class="btn btn-xs btn-danger">영역 비우기</button>
          </div>
        ` : ''}
      `, state.accOpen.mk_step1 !== false)}

      ${accHtml('mk_step2', '2단계 · 잡은 영역에 효과 적용', effectBody, state.accOpen.mk_step2 !== false)}

      ${accHtml('mk_quick', '빠른 1클릭 가리기 (즉시 적용)', `
        <button id="mk_ai_bgblur" class="btn btn-xs btn-full" style="height:26px">📷 배경 아웃포커싱 (1클릭 즉시)</button>
        <div class="btn-grid-2 mt-8">
          <button type="button" class="btn btn-xs ${t === 'qmosaic_box' ? 'active' : ''}" data-mtool="qmosaic_box">▦ 사각 모자이크</button>
          <button type="button" class="btn btn-xs ${t === 'qmosaic_brush' ? 'active' : ''}" data-mtool="qmosaic_brush">🖌 브러시 모자이크</button>
          <button type="button" class="btn btn-xs ${t === 'qblur_box' ? 'active' : ''}" data-mtool="qblur_box">◌ 사각 블러</button>
          <button type="button" class="btn btn-xs ${t === 'qblur_brush' ? 'active' : ''}" data-mtool="qblur_brush">🖌 브러시 블러</button>
        </div>
      `, state.accOpen.mk_quick !== false)}

      ${accHtml('mk_layers', `마스크 레이어 (${masks.length})`, `
        <div class="field-row" style="margin-top:4px">
          <div style="display:flex;gap:4px">
            <button id="mk_add" class="btn btn-xs">+ 새 선택</button>
            ${masks.length ? '<button id="mk_del_all" class="btn btn-xs btn-danger">모두 삭제</button>' : ''}
          </div>
          <label class="check-row" style="margin-top:0"><input type="checkbox" id="mk_ov" ${state.showMaskOverlay ? 'checked' : ''} /> 영역 표시</label>
        </div>
        <div class="mask-list">
          ${masks.map((m) => `
            <div class="mask-item ${active && m.id === active.id ? 'active' : ''}" data-mid="${m.id}">
              <button type="button" class="btn btn-xs" data-mvis="${m.id}" title="표시/숨김">${m.visible ? '👁' : '🚫'}</button>
              <span class="m-name">${m.name}</span>
              <span class="m-tag">${effMap[m.effect] || m.effect}</span>
              <button type="button" class="btn btn-xs btn-danger" data-mdel="${m.id}" title="삭제">✕</button>
            </div>
          `).join('')}
        </div>
      `, state.accOpen.mk_layers !== false)}
    `;

    bindAccordions(tabBody, state.accOpen);
    tabBody.querySelector('#mk_ai_run').onclick = () => runAiMaskAction('select');
    tabBody.querySelector('#mk_ai_bgblur').onclick = () => runAiMaskAction('bg_blur');
    tabBody.querySelectorAll('[data-mtool]').forEach((b) => {
      b.onclick = () => {
        polySession = null;
        state.maskTool = b.dataset.mtool;
        state.showMaskOverlay = !state.maskTool.startsWith('q');
        renderRightTab();
        drawOverlay();
      };
    });
    tabBody.querySelector('#mk_mode_add').onclick = () => {
      state.maskSubtract = false; renderRightTab(); drawOverlay();
    };
    tabBody.querySelector('#mk_mode_sub').onclick = () => {
      state.maskSubtract = true; renderRightTab(); drawOverlay();
    };
    bindSlider(tabBody, 'mk_bsize', (v) => Math.round(v) + 'px', (v) => { state.brushSize = v; drawOverlay(); }, () => {});
    bindSlider(tabBody, 'mk_bhard', (v) => Math.round(v) + '%', (v) => { state.brushHardness = v / 100; }, () => {});
    bindSlider(tabBody, 'mk_wtol', (v) => Math.round(v), (v) => { state.wandTolerance = v; }, () => {});
    const wc = tabBody.querySelector('#mk_wcont');
    if (wc) wc.onchange = () => { state.wandContiguous = wc.checked; };

    tabBody.querySelector('#mk_add').onclick = () => {
      if (!p) return;
      pushUndo(p);
      const m = createDefaultMaskLayer('선택 영역 ' + (p.masks.length + 1));
      m.effect = 'none';
      const sz = getMaskWorkingSize(p);
      m.buffer = createMaskBuffer(sz.w, sz.h, 0);
      p.masks.push(m);
      state.activeMaskId = m.id;
      state.showMaskOverlay = true;
      renderRightTab(); scheduleRender(false);
    };
    const delAllBtn = tabBody.querySelector('#mk_del_all');
    if (delAllBtn) delAllBtn.onclick = () => {
      if (!p) return;
      pushUndo(p);
      p.masks = [];
      state.activeMaskId = null;
      renderRightTab(); scheduleRender(true);
    };
    tabBody.querySelector('#mk_ov').onchange = (e) => { state.showMaskOverlay = e.target.checked; drawOverlay(); };

    tabBody.querySelectorAll('[data-mid]').forEach((row) => {
      row.onclick = () => { state.activeMaskId = row.dataset.mid; renderRightTab(); drawOverlay(); };
    });
    tabBody.querySelectorAll('[data-mvis]').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        const m = p.masks.find((x) => x.id === b.dataset.mvis);
        if (m) { m.visible = !m.visible; renderRightTab(); scheduleRender(true); }
      };
    });
    tabBody.querySelectorAll('[data-mdel]').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        pushUndo(p);
        p.masks = p.masks.filter((x) => x.id !== b.dataset.mdel);
        state.activeMaskId = p.masks.length ? p.masks[0].id : null;
        renderRightTab(); scheduleRender(true);
      };
    });

    if (active) {
      const invBtn = tabBody.querySelector('#mk_inv');
      if (invBtn) invBtn.onclick = () => { pushUndo(p); active.inverted = !active.inverted; renderRightTab(); scheduleRender(true); };
      const clrBtn = tabBody.querySelector('#mk_clear');
      if (clrBtn) clrBtn.onclick = () => { pushUndo(p); if (active.buffer) active.buffer.data.fill(0); scheduleRender(true); };
      bindSlider(tabBody, 'mk_feath', (v) => Math.round(v) + 'px', (v) => { active.feather = v; scheduleRender(true); }, () => {});
      bindSlider(tabBody, 'mk_exp', (v) => (v > 0 ? '+' : '') + Math.round(v), (v) => { active.expand = v; scheduleRender(true); }, () => {});

      tabBody.querySelectorAll('[data-eff]').forEach((b) => {
        b.onclick = () => {
          pushUndo(p);
          active.effect = b.dataset.eff;
          state.showMaskOverlay = (active.effect === 'none');
          renderRightTab();
          scheduleRender(true);
        };
      });
      bindSlider(tabBody, 'm_mos', (v) => Math.round(v) + 'px', (v) => { active.mosaicSize = v; scheduleRender(true); }, () => {});
      bindSlider(tabBody, 'm_blur', (v) => Math.round(v), (v) => { active.blurStrength = v; scheduleRender(true); }, () => {});

      const outOn = tabBody.querySelector('#m_out_on');
      if (outOn) outOn.onchange = () => { active.outlineEnabled = outOn.checked; renderRightTab(); scheduleRender(true); };
      tabBody.querySelectorAll('[data-ost]').forEach((b) => {
        b.onclick = () => { active.outlineStyle = b.dataset.ost; renderRightTab(); scheduleRender(true); };
      });
      const outCol = tabBody.querySelector('#m_out_col');
      if (outCol) outCol.oninput = () => { active.outlineColor = outCol.value; scheduleRender(true); };
      bindSlider(tabBody, 'm_out_w', (v) => Math.round(v) + 'px', (v) => { active.outlineWidth = v; scheduleRender(true); }, () => {});

      [['ma_exp', 'exposure', (v) => (v > 0 ? '+' : '') + Number(v).toFixed(2)],
       ['ma_con', 'contrast', (v) => Math.round(v)],
       ['ma_temp', 'temperature', (v) => Math.round(v)],
       ['ma_tint', 'tint', (v) => Math.round(v)],
       ['ma_sat', 'saturation', (v) => Math.round(v)],
       ['ma_cl', 'clarity', (v) => Math.round(v)]].forEach(([id, k, fmt]) => {
        bindSlider(tabBody, id, fmt, (v) => { active.adjust[k] = v; scheduleRender(true); }, () => {});
      });
    }
    return;
  }

  if (tab === 'export') {
    const wm = state.watermark;
    const ec = state.exportCfg;
    const posGrid = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];
    const posSym = { tl: '↖', tc: '↑', tr: '↗', ml: '←', mc: '•', mr: '→', bl: '↙', bc: '↓', br: '↘' };

    tabBody.innerHTML = `
      ${accHtml('ex_wm', '워터마크 (텍스트 / PNG 로고)', `
        <label class="check-row"><input type="checkbox" id="wm_on" ${wm.enabled ? 'checked' : ''} /> 워터마크 표시</label>
        <div class="seg-row mt-8">
          <button type="button" class="seg-btn ${wm.type === 'text' ? 'active' : ''}" data-wmt="text">텍스트</button>
          <button type="button" class="seg-btn ${wm.type === 'image' ? 'active' : ''}" data-wmt="image">PNG 로고</button>
        </div>
        ${wm.type === 'text' ? `
          <div class="field-row"><input type="text" class="text-input" id="wm_text" value="${escapeAttr(wm.text)}" placeholder="블로그 주소 등" /></div>
          <div class="field-row"><label>글자 색</label><input type="color" id="wm_color" value="${wm.color}" />
            <label class="check-row" style="margin-top:0"><input type="checkbox" id="wm_shadow" ${wm.shadow ? 'checked' : ''} /> 그림자</label>
          </div>
          ${sliderHtml('wm_fs', '글자 크기', 12, 96, 1, wm.fontSize, (v) => v + 'px')}
        ` : `
          <div class="field-row">
            <span class="muted-xs">${wm.imageName || '선택된 로고 없음'}</span>
            <button id="wm_pick" class="btn btn-xs">PNG 선택</button>
          </div>
          ${sliderHtml('wm_sc', '로고 크기', 5, 60, 1, wm.imageScale, (v) => v + '%')}
        `}
        ${sliderHtml('wm_op', '투명도', 5, 100, 1, wm.opacity, (v) => v + '%')}
        ${sliderHtml('wm_mg', '여백', 0, 120, 2, wm.margin, (v) => v + 'px')}
        ${sliderHtml('wm_ang', '회전', -45, 45, 1, wm.angle, (v) => v + '°')}
        <div class="field-row">
          <label>위치</label>
          <div class="anchor-grid">
            ${posGrid.map((pos) => `<button type="button" class="anchor-cell ${wm.position === pos ? 'active' : ''}" data-wmp="${pos}">${posSym[pos]}</button>`).join('')}
          </div>
        </div>
        <label class="check-row"><input type="checkbox" id="wm_tile" ${wm.tile ? 'checked' : ''} /> 전체 반복 타일</label>
      `, true)}

      ${accHtml('ex_cfg', '내보내기 & 리사이즈 설정', `
        <div class="field-row">
          <label>저장 폴더</label>
          <input type="text" id="ex_folder" class="text-input" value="${escapeAttr(getEffectiveExportFolder())}" title="${escapeAttr(getEffectiveExportFolder())}" readonly placeholder="첫 이미지 폴더로 자동 지정" />
          <button id="ex_pick_folder" class="btn btn-xs">변경</button>
          ${ec.folder ? '<button id="ex_auto_folder" class="btn btn-xs" title="첫 이미지 폴더로 자동 지정">자동</button>' : ''}
        </div>
        <div class="field-row">
          <label>파일 형식</label>
          <select id="ex_fmt" class="select-input">
            <option value="jpg" ${ec.format === 'jpg' ? 'selected' : ''}>JPG (블로그·리뷰 추천)</option>
            <option value="png" ${ec.format === 'png' ? 'selected' : ''}>PNG (투명 배경·외곽선 유지)</option>
            <option value="webp" ${ec.format === 'webp' ? 'selected' : ''}>WEBP (고압축 웹)</option>
          </select>
        </div>
        ${ec.format !== 'png' ? sliderHtml('ex_q', '품질', 40, 100, 1, ec.quality, (v) => v + '%') : ''}
        <div class="field-row">
          <label>크기 조정</label>
          <select id="ex_rm" class="select-input">
            <option value="none" ${ec.resizeMode === 'none' ? 'selected' : ''}>원본 크기 유지</option>
            <option value="width" ${ec.resizeMode === 'width' ? 'selected' : ''}>가로 폭 고정 (px)</option>
            <option value="long" ${ec.resizeMode === 'long' ? 'selected' : ''}>긴 변 고정 (px)</option>
            <option value="scale" ${ec.resizeMode === 'scale' ? 'selected' : ''}>비율 축소 (%)</option>
          </select>
        </div>
        ${ec.resizeMode !== 'none' ? `
          <div class="field-row">
            <label>${ec.resizeMode === 'scale' ? '비율 (%)' : '픽셀 (px)'}</label>
            <input type="number" id="ex_rv" class="text-input" value="${ec.resizeValue}" min="10" max="10000" />
          </div>
        ` : ''}
        ${ec.format === 'jpg' ? `
          <div class="field-row">
            <label title="0 = 제한 없음. 예: 500 입력 시 500KB 이하 자동 맞춤">최대 용량(KB)</label>
            <input type="number" id="ex_maxkb" class="text-input" value="${ec.maxKb}" min="0" max="20000" placeholder="0 = 제한 없음" />
          </div>
        ` : ''}
        <div class="field-row">
          <label>파일명 접미사</label>
          <input type="text" id="ex_suf" class="text-input" value="${escapeAttr(ec.suffix)}" placeholder="_pico" />
        </div>
        <label class="check-row"><input type="checkbox" id="ex_exif" ${ec.stripExif ? 'checked' : ''} /> EXIF/GPS 개인정보 제거</label>
        <label class="check-row check-danger" title="내보내기 저장 완료 후 원본 파일을 Windows 휴지통으로 이동합니다."><input type="checkbox" id="ex_del_orig" ${ec.deleteOriginal ? 'checked' : ''} /> 내보내기 후 원본 사진 제거 <span class="muted-xs">(휴지통)</span></label>
        <div class="btn-grid-2 mt-8">
          <button id="ex_save_one" class="btn btn-primary-soft">현재 사진 저장</button>
          <button id="ex_open_batch" class="btn btn-accent">일괄 내보내기…</button>
        </div>
      `, true)}
    `;

    tabBody.querySelector('#wm_on').onchange = (e) => { wm.enabled = e.target.checked; drawOverlay(); };
    tabBody.querySelectorAll('[data-wmt]').forEach((b) => {
      b.onclick = () => { wm.type = b.dataset.wmt; renderRightTab(); drawOverlay(); };
    });
    const wmText = tabBody.querySelector('#wm_text');
    if (wmText) wmText.oninput = () => { wm.text = wmText.value; drawOverlay(); };
    const wmCol = tabBody.querySelector('#wm_color');
    if (wmCol) wmCol.oninput = () => { wm.color = wmCol.value; drawOverlay(); };
    const wmSh = tabBody.querySelector('#wm_shadow');
    if (wmSh) wmSh.onchange = () => { wm.shadow = wmSh.checked; drawOverlay(); };
    bindSlider(tabBody, 'wm_fs', (v) => Math.round(v) + 'px', (v) => { wm.fontSize = v; drawOverlay(); }, () => {});
    bindSlider(tabBody, 'wm_sc', (v) => Math.round(v) + '%', (v) => { wm.imageScale = v; drawOverlay(); }, () => {});
    const wmPick = tabBody.querySelector('#wm_pick');
    if (wmPick) wmPick.onclick = async () => {
      const res = await callHost('openWatermarkImage');
      if (!res) return;
      wm.imageUrl = res.url; wm.imageDataUrl = res.dataUrl; wm.imageName = res.name;
      state.wmImgEl = await loadHtmlImage(res.dataUrl);
      renderRightTab(); drawOverlay();
    };
    bindSlider(tabBody, 'wm_op', (v) => Math.round(v) + '%', (v) => { wm.opacity = v; drawOverlay(); }, () => {});
    bindSlider(tabBody, 'wm_mg', (v) => Math.round(v) + 'px', (v) => { wm.margin = v; drawOverlay(); }, () => {});
    bindSlider(tabBody, 'wm_ang', (v) => Math.round(v) + '°', (v) => { wm.angle = v; drawOverlay(); }, () => {});
    tabBody.querySelectorAll('[data-wmp]').forEach((b) => {
      b.onclick = () => { wm.position = b.dataset.wmp; renderRightTab(); drawOverlay(); };
    });
    tabBody.querySelector('#wm_tile').onchange = (e) => { wm.tile = e.target.checked; drawOverlay(); };

    tabBody.querySelector('#ex_pick_folder').onclick = async () => {
      const f = await callHost('chooseExportFolder');
      if (f) { ec.folder = f; renderRightTab(); }
    };
    const exAuto = tabBody.querySelector('#ex_auto_folder');
    if (exAuto) exAuto.onclick = async () => {
      await callHost('clearExportFolder');
      ec.folder = '';
      renderRightTab();
    };
    tabBody.querySelector('#ex_fmt').onchange = (e) => { ec.format = e.target.value; renderRightTab(); };
    bindSlider(tabBody, 'ex_q', (v) => Math.round(v) + '%', (v) => { ec.quality = v; }, () => {});
    tabBody.querySelector('#ex_rm').onchange = (e) => { ec.resizeMode = e.target.value; renderRightTab(); };
    const rv = tabBody.querySelector('#ex_rv');
    if (rv) rv.onchange = () => { ec.resizeValue = Math.max(10, parseInt(rv.value, 10) || 1080); };
    const mk = tabBody.querySelector('#ex_maxkb');
    if (mk) mk.onchange = () => { ec.maxKb = Math.max(0, parseInt(mk.value, 10) || 0); };
    tabBody.querySelector('#ex_suf').onchange = (e) => { ec.suffix = e.target.value; };
    tabBody.querySelector('#ex_exif').onchange = (e) => { ec.stripExif = e.target.checked; };
    tabBody.querySelector('#ex_del_orig').onchange = (e) => { ec.deleteOriginal = e.target.checked; };
    tabBody.querySelector('#ex_save_one').onclick = () => exportPhotos([getActivePhoto()].filter(Boolean));
    tabBody.querySelector('#ex_open_batch').onclick = openExportModal;
  }
}

function escapeAttr(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

// =========================================================================
// Full-Resolution Render, Clipboard Copy & Batch Export
// =========================================================================
async function renderPhotoToDataUrl(photo, format, quality, resizeMode, resizeValue) {
  const fullImg = await loadHtmlImage(photo.fullUrl);
  const offGlCanvas = document.createElement('canvas');
  const eng = new PicoWebGLEngine(offGlCanvas);
  eng.setImage(fullImg);
  if (photo.edit.myFilterId) {
    const mf = state.myFilters.find((x) => x.id === photo.edit.myFilterId);
    if (mf) eng.setMyFilterLut(buildMyFilterLut3D(mf));
  }
  if (state.cubeLut) eng.setCubeLut(state.cubeLut.lut);

  const dims = eng.getOutputDimensions(photo.edit, false);
  let targetW = dims.w, targetH = dims.h;
  if (resizeMode === 'width' && resizeValue > 0 && targetW > resizeValue) {
    const s = resizeValue / targetW;
    targetW = Math.round(resizeValue); targetH = Math.max(1, Math.round(targetH * s));
  } else if (resizeMode === 'long' && resizeValue > 0 && Math.max(targetW, targetH) > resizeValue) {
    const s = resizeValue / Math.max(targetW, targetH);
    targetW = Math.max(1, Math.round(targetW * s)); targetH = Math.max(1, Math.round(targetH * s));
  } else if (resizeMode === 'scale' && resizeValue > 0 && resizeValue < 100) {
    const s = resizeValue / 100;
    targetW = Math.max(1, Math.round(targetW * s)); targetH = Math.max(1, Math.round(targetH * s));
  }

  eng.render(photo.edit, photo.masks, { overrideWidth: targetW, overrideHeight: targetH });

  const out2d = document.createElement('canvas');
  out2d.width = targetW; out2d.height = targetH;
  const ctx = out2d.getContext('2d');
  ctx.drawImage(offGlCanvas, 0, 0, targetW, targetH);
  drawWatermarkOnCanvas(ctx, targetW, targetH, state.watermark, state.wmImgEl);

  const mime = format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/png';
  return out2d.toDataURL(mime, format === 'webp' ? quality / 100 : undefined);
}

async function copyActiveToClipboard() {
  const p = getActivePhoto();
  if (!p) { showToast('복사할 사진이 없습니다.'); return; }
  setBusy(true, '클립보드로 복사 중…');
  try {
    const dataUrl = await renderPhotoToDataUrl(p, 'png', 100, 'none', 0);
    await callHost('copyImageToClipboard', { dataUrl });
    showToast('편집된 이미지를 클립보드에 복사했습니다! (Ctrl+V)');
  } catch (err) {
    showToast('복사 실패: ' + err.message);
  } finally {
    setBusy(false);
  }
}

function getDefaultAutoExportFolder() {
  if (state.photos.length > 0 && state.photos[0].dir) return state.photos[0].dir;
  const active = getActivePhoto();
  if (active && active.dir) return active.dir;
  return state.lastOpenFolder || '';
}

function getEffectiveExportFolder() {
  return state.exportCfg.folder || getDefaultAutoExportFolder();
}

async function exportPhotos(list, progressCb = null) {
  if (!list || list.length === 0) { showToast('내보낼 사진이 없습니다.'); return; }
  const ec = state.exportCfg;
  let folder = getEffectiveExportFolder();
  if (!folder) {
    folder = await callHost('chooseExportFolder');
    if (!folder) return;
    ec.folder = folder;
  }

  setBusy(true, `내보내는 중 (0/${list.length})…`);
  let done = 0;
  const deletedIds = [];
  let overwroteCount = 0;
  try {
    for (const p of list) {
      const base = p.name.replace(/\.[^.]+$/, '');
      const ext = ec.format === 'png' ? '.png' : ec.format === 'webp' ? '.webp' : '.jpg';
      const fileName = `${base}${ec.suffix || ''}${ext}`;
      const dataUrl = await renderPhotoToDataUrl(p, ec.format, ec.quality, ec.resizeMode, ec.resizeValue);
      const res = await callHost('saveExportedImage', {
        folder,
        fileName,
        format: ec.format,
        quality: ec.quality,
        maxKb: ec.maxKb,
        stripExif: ec.stripExif,
        photoId: p.id,
        deleteOriginal: !!ec.deleteOriginal,
        dataUrl
      });
      if (res && res.deletedOriginal) deletedIds.push(p.id);
      if (res && res.overwroteOriginal) overwroteCount++;
      done++;
      $('busyText').textContent = `내보내는 중 (${done}/${list.length})…`;
      if (progressCb) progressCb(done, list.length);
    }
    if (deletedIds.length > 0) removePhotosByIds(deletedIds, true);
    await callHost('saveSettings', {
      watermarkText: state.watermark.text,
      exportFormat: ec.format,
      exportQuality: ec.quality,
      exportResizeMode: ec.resizeMode,
      exportResizeValue: ec.resizeValue,
      exportMaxKb: ec.maxKb,
      exportStripExif: ec.stripExif,
      exportSuffix: ec.suffix
    });
    if (deletedIds.length > 0) {
      showToast(`${done}장 내보내기 완료! (원본 ${deletedIds.length}장 휴지통 이동)`, 3500);
    } else if (ec.deleteOriginal && overwroteCount > 0) {
      showToast(`${done}장 내보내기 완료! (동일 파일 덮어쓰기)`, 3500);
    } else {
      showToast(`${done}장 내보내기 완료!`, 3000);
    }
    callHost('openInExplorer', { path: folder });
  } catch (err) {
    showToast('내보내기 오류: ' + err.message, 3500);
  } finally {
    setBusy(false);
  }
}

function openExportModal() {
  if (!state.photos.length) { showToast('먼저 사진을 열어주세요.'); return; }
  const ec = state.exportCfg;
  const effFolder = getEffectiveExportFolder();
  const selCnt = state.photos.filter((p) => p.selected).length;
  const favCnt = state.photos.filter((p) => p.fav).length;
  const body = $('exportModalBody');
  body.innerHTML = `
    <div class="field-row">
      <label>내보낼 대상</label>
      <select id="em_scope" class="select-input">
        <option value="current">현재 사진만 (1장)</option>
        <option value="selected" ${selCnt > 0 ? 'selected' : ''}>선택된 사진 (${selCnt}장)</option>
        <option value="fav" ${selCnt === 0 && favCnt > 0 ? 'selected' : ''}>♥ 하트 선별 (${favCnt}장)</option>
        <option value="all" ${selCnt === 0 && favCnt === 0 ? 'selected' : ''}>전체 사진 (${state.photos.length}장)</option>
      </select>
    </div>
    <div class="field-row">
      <label>저장 폴더</label>
      <input type="text" id="em_folder" class="text-input" value="${escapeAttr(effFolder)}" title="${escapeAttr(effFolder)}" readonly placeholder="첫 이미지 폴더로 자동 지정" />
      <button id="em_pick" class="btn btn-xs">변경</button>
      <button id="em_auto" class="btn btn-xs ${ec.folder ? '' : 'hidden'}" title="첫 이미지 폴더로 자동 지정">자동</button>
    </div>
    <div class="field-row">
      <label>형식 / 품질</label>
      <select id="em_fmt" class="select-input">
        <option value="jpg" ${ec.format === 'jpg' ? 'selected' : ''}>JPG</option>
        <option value="png" ${ec.format === 'png' ? 'selected' : ''}>PNG</option>
        <option value="webp" ${ec.format === 'webp' ? 'selected' : ''}>WEBP</option>
      </select>
      <input type="number" id="em_q" class="text-input" style="max-width:72px" value="${ec.quality}" min="40" max="100" />
    </div>
    <div class="field-row">
      <label>최대 KB 제한</label>
      <input type="number" id="em_maxkb" class="text-input" value="${ec.maxKb}" min="0" max="20000" />
      <span class="muted-xs">0 = 무제한</span>
    </div>
    <label class="check-row check-danger" style="margin-top:8px" title="내보내기 저장 완료 후 원본 파일을 Windows 휴지통으로 이동합니다.">
      <input type="checkbox" id="em_del_orig" ${ec.deleteOriginal ? 'checked' : ''} /> 내보내기 후 원본 사진 제거 <span class="muted-xs">(휴지통으로 이동)</span>
    </label>
    <div class="progress-bar hidden" id="em_prog_wrap"><div class="progress-fill" id="em_prog"></div></div>
    <div class="btn-grid-2 mt-12">
      <button id="em_cancel" class="btn">취소</button>
      <button id="em_start" class="btn btn-accent">내보내기 시작</button>
    </div>
  `;
  $('exportModal').classList.remove('hidden');

  body.querySelector('#em_pick').onclick = async () => {
    const f = await callHost('chooseExportFolder');
    if (f) {
      ec.folder = f;
      const inp = body.querySelector('#em_folder');
      inp.value = f;
      inp.title = f;
      body.querySelector('#em_auto').classList.remove('hidden');
      if (state.activeTab === 'export') renderRightTab();
    }
  };
  body.querySelector('#em_auto').onclick = async () => {
    await callHost('clearExportFolder');
    ec.folder = '';
    const autoF = getEffectiveExportFolder();
    const inp = body.querySelector('#em_folder');
    inp.value = autoF;
    inp.title = autoF;
    body.querySelector('#em_auto').classList.add('hidden');
    if (state.activeTab === 'export') renderRightTab();
  };
  body.querySelector('#em_del_orig').onchange = (e) => {
    ec.deleteOriginal = e.target.checked;
    if (state.activeTab === 'export') renderRightTab();
  };
  body.querySelector('#em_cancel').onclick = () => $('exportModal').classList.add('hidden');
  body.querySelector('#em_start').onclick = async () => {
    ec.format = body.querySelector('#em_fmt').value;
    ec.quality = parseInt(body.querySelector('#em_q').value, 10) || 90;
    ec.maxKb = parseInt(body.querySelector('#em_maxkb').value, 10) || 0;
    ec.deleteOriginal = body.querySelector('#em_del_orig').checked;
    const sc = body.querySelector('#em_scope').value;
    let list = [];
    if (sc === 'current') list = [getActivePhoto()].filter(Boolean);
    else if (sc === 'selected') list = state.photos.filter((p) => p.selected);
    else if (sc === 'fav') list = state.photos.filter((p) => p.fav);
    else list = state.photos.slice();

    const pw = body.querySelector('#em_prog_wrap');
    const pf = body.querySelector('#em_prog');
    pw.classList.remove('hidden');
    await exportPhotos(list, (d, t) => { pf.style.width = `${Math.round((d / t) * 100)}%`; });
    $('exportModal').classList.add('hidden');
  };
}

function openInfoModal() {
  const ai = state.appInfo || { name: 'PicoRoom', version: '1.0.0', author: 'bONg' };
  const body = $('infoModalBody');
  body.innerHTML = `
    <div class="info-box">
      <div style="font-size:15px;font-weight:700;margin-bottom:4px">${ai.name} v${ai.version}</div>
      <div>초경량 무설치 포터블 사진 보정 스튜디오</div>
      <div class="muted-xs" style="margin-top:6px">
        제작자: <strong>${ai.author}</strong><br/>
        저장 모드: ${ai.isPortable ? '포터블 (exe 옆 폴더)' : '%AppData% 폴백'}<br/>
        AI 모델: u2netp.onnx (${ai.hasModel ? '내장됨 · 오프라인 동작' : '없음'})
      </div>
    </div>
    <div class="btn-grid-2 mt-12">
      <button id="in_blog" class="btn btn-primary-soft">블로그 방문</button>
      <button id="in_gh" class="btn">GitHub 저장소</button>
      <button id="in_upd" class="btn">업데이트 확인</button>
      <button id="in_dir" class="btn">프리셋 폴더 열기</button>
    </div>
    <p class="muted-xs mt-12">포함된 오픈소스(U²-Net Apache 2.0, ONNX Runtime Web MIT, WebView2 SDK, LibRaw LGPL 2.1/CDDL 1.0)는 모두 상업적 이용 및 재배포가 가능하며, 상세 라이선스 전문은 프로그램 폴더의 <code>licenses/</code>에 수록되어 있습니다.</p>
  `;
  $('infoModal').classList.remove('hidden');
  body.querySelector('#in_blog').onclick = () => callHost('openExternal', { url: ai.postUrl || ai.blogUrl });
  body.querySelector('#in_gh').onclick = () => callHost('openExternal', { url: ai.gitHubUrl });
  body.querySelector('#in_dir').onclick = () => callHost('openInExplorer', { path: ai.presetsDir });
  body.querySelector('#in_upd').onclick = async () => {
    try {
      const r = await callHost('checkUpdate');
      if (r.status === 'latest') showToast(`최신 버전(v${r.current})을 사용 중입니다.`);
      else if (r.status === 'updateAvailable') showToast(`새 버전(v${r.latest})을 찾았습니다!`);
    } catch (err) {
      showToast('업데이트 확인 실패 (오프라인?): ' + err.message);
    }
  };
}

// =========================================================================
// Drag & Drop (Native WebView2 paths)
// =========================================================================
viewport.addEventListener('dragover', (e) => {
  e.preventDefault();
  viewport.classList.add('drag-over');
});
viewport.addEventListener('dragleave', () => viewport.classList.remove('drag-over'));
viewport.addEventListener('drop', (e) => {
  e.preventDefault();
  viewport.classList.remove('drag-over');
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length && window.chrome && window.chrome.webview) {
    window.chrome.webview.postMessageWithAdditionalObjects('drop', e.dataTransfer.files);
  }
});

// Drag-and-drop onto bottom filmstrip too!
const filmstripEl = document.querySelector('.filmstrip');
filmstripEl.addEventListener('dragover', (e) => {
  e.preventDefault();
  filmstripEl.classList.add('drag-over');
});
filmstripEl.addEventListener('dragleave', () => filmstripEl.classList.remove('drag-over'));
filmstripEl.addEventListener('drop', (e) => {
  e.preventDefault();
  filmstripEl.classList.remove('drag-over');
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length && window.chrome && window.chrome.webview) {
    window.chrome.webview.postMessageWithAdditionalObjects('drop', e.dataTransfer.files);
  }
});

// =========================================================================
// Topbar, Sidebar & Keyboard Bindings
// =========================================================================
$('btnOpenFiles').onclick = $('btnEmptyOpenFiles').onclick = async () => {
  const added = await callHost('openFiles');
  addPhotosToSession(added);
};
$('btnOpenFolder').onclick = $('btnEmptyOpenFolder').onclick = async () => {
  const added = await callHost('openFolder');
  addPhotosToSession(added);
};
$('btnUndo').onclick = () => {
  const p = getActivePhoto();
  if (!p || !p.undo.length) return;
  p.redo.push({ edit: cloneEdit(p.edit), masks: cloneMasks(p.masks), activeMaskId: state.activeMaskId });
  applySnapshot(p, p.undo.pop());
  applyActiveMyFilterLut(p);
  updateMyFilterStrengthUi();
  updateUndoButtons(); renderRightTab(); scheduleRender(true);
};
$('btnRedo').onclick = () => {
  const p = getActivePhoto();
  if (!p || !p.redo.length) return;
  p.undo.push({ edit: cloneEdit(p.edit), masks: cloneMasks(p.masks), activeMaskId: state.activeMaskId });
  applySnapshot(p, p.redo.pop());
  applyActiveMyFilterLut(p);
  updateMyFilterStrengthUi();
  updateUndoButtons(); renderRightTab(); scheduleRender(true);
};
$('btnSplit').onclick = () => {
  setCompareMode(state.compareMode === 'split' ? 'after' : 'split');
};
$('viewportHud').querySelectorAll('[data-cmp]').forEach((btn) => {
  btn.onclick = () => setCompareMode(btn.dataset.cmp);
});
$('btnReset').onclick = () => {
  const p = getActivePhoto();
  if (!p) return;
  pushUndo(p);
  p.edit = createDefaultEdit();
  p.masks = [];
  state.activeMaskId = null;
  applyActiveMyFilterLut(p);
  updateMyFilterStrengthUi();
  renderRightTab();
  scheduleRender(true);
  showToast('보정을 초기화했습니다.');
};
$('btnZoomFit').onclick = () => { state.zoom = 1; state.panX = 0; state.panY = 0; updateCanvasLayout(); };
$('btnZoom100').onclick = () => { state.zoom = 1 / Math.max(0.15, state.fitZoom); state.panX = 0; state.panY = 0; updateCanvasLayout(); };
$('btnCopySettings').onclick = () => {
  const p = getActivePhoto();
  if (!p) return;
  state.copiedSettings = cloneEdit(p.edit);
  delete state.copiedSettings.crop;
  showToast('보정 설정을 복사했습니다. (Ctrl+Shift+V)');
};
$('btnPasteSettings').onclick = () => {
  const p = getActivePhoto();
  if (!p || !state.copiedSettings) { showToast('복사한 설정이 없습니다.'); return; }
  pushUndo(p);
  p.edit = applyPresetPatch(p.edit, state.copiedSettings);
  applyActiveMyFilterLut(p);
  updateMyFilterStrengthUi();
  renderRightTab(); scheduleRender(true);
  showToast('설정을 붙여넣었습니다.');
};
$('btnSyncAll').onclick = () => {
  const p = getActivePhoto();
  if (!p) return;
  const targets = state.photos.filter((x) => x.selected && x.id !== p.id);
  const finalTargets = targets.length ? targets : state.photos.filter((x) => x.fav && x.id !== p.id);
  if (!finalTargets.length) { showToast('동기화할 사진을 Ctrl+클릭하거나 ♥ 표시하세요.'); return; }
  const patch = cloneEdit(p.edit); delete patch.crop;
  finalTargets.forEach((t) => { pushUndo(t); t.edit = applyPresetPatch(t.edit, patch); });
  renderFilmstrip();
  showToast(`${finalTargets.length}장의 사진에 보정 설정을 일괄 동기화했습니다!`);
};
$('btnCopyImage').onclick = copyActiveToClipboard;
$('btnExportModal').onclick = openExportModal;
$('btnInfo').onclick = $('btnFooterLink').onclick = openInfoModal;
$('btnCloseExportModal').onclick = () => $('exportModal').classList.add('hidden');
$('btnCloseInfoModal').onclick = () => $('infoModal').classList.add('hidden');

$('btnAutoTone').onclick = applyAutoTone;
$('btnCreateMyFilter').onclick = createMyFilterFromPhoto;
$('btnSavePresetLeft').onclick = saveCurrentAsPreset;
$('mfStrength').addEventListener('input', (e) => {
  const p = getActivePhoto();
  if (!p) return;
  p.edit.myFilterStrength = parseInt(e.target.value, 10);
  $('mfStrengthVal').textContent = p.edit.myFilterStrength + '%';
  scheduleRender(true);
});

$('btnFilmAdd').onclick = () => $('btnOpenFiles').click();
$('filterAll').onclick = () => { state.filmFilter = 'all'; renderFilmstrip(); };
$('filterFav').onclick = () => { state.filmFilter = 'fav'; renderFilmstrip(); };
$('btnSelectAll').onclick = () => { state.photos.forEach((p) => (p.selected = true)); renderFilmstrip(); };
$('btnClearSel').onclick = () => { state.photos.forEach((p) => (p.selected = false)); renderFilmstrip(); };
$('btnDeleteSelected').onclick = () => {
  const sel = state.photos.filter((p) => p.selected).map((p) => p.id);
  if (sel.length > 0) removePhotosByIds(sel);
  else if (state.activeId) removePhotosByIds([state.activeId]);
};
$('btnClearAllPhotos').onclick = () => {
  if (!state.photos.length) return;
  removePhotosByIds(state.photos.map((p) => p.id));
};

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.onclick = () => {
    polySession = null;
    state.activeTab = btn.dataset.tab;
    syncTabButtons();
    renderRightTab();
    scheduleRender(false);
  };
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.code === 'Space') { isSpaceDown = true; return; }

  if (polySession) {
    if (e.key === 'Enter') { e.preventDefault(); commitPolySession(); return; }
    if (e.key === 'Escape') { e.preventDefault(); cancelPolySession(); return; }
    if (e.key === 'Backspace') { e.preventDefault(); undoLastPolyPoint(); return; }
  }

  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); $('btnOpenFiles').click(); }
  else if (ctrl && e.key.toLowerCase() === 'e') { e.preventDefault(); openExportModal(); }
  else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); $('btnCopySettings').click(); }
  else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'v') { e.preventDefault(); $('btnPasteSettings').click(); }
  else if (ctrl && e.key.toLowerCase() === 'c') { e.preventDefault(); copyActiveToClipboard(); }
  else if (ctrl && e.key.toLowerCase() === 'z') { e.preventDefault(); $('btnUndo').click(); }
  else if (ctrl && e.key.toLowerCase() === 'y') { e.preventDefault(); $('btnRedo').click(); }
  else if (e.key === '\\') { setCompareMode(state.compareMode === 'before' ? 'after' : 'before'); }
  else if (e.key.toLowerCase() === 'y' && !ctrl) { setCompareMode(state.compareMode === 'side' ? 'after' : 'side'); }
  else if (e.key.toLowerCase() === 'p') {
    const p = getActivePhoto(); if (p) { p.fav = !p.fav; renderFilmstrip(); }
  } else if (e.key.toLowerCase() === 'c' && !ctrl) {
    state.activeTab = 'crop'; syncTabButtons(); renderRightTab(); scheduleRender(false);
  } else if (e.key.toLowerCase() === 'm' && !ctrl) {
    state.activeTab = 'mask'; syncTabButtons(); renderRightTab(); scheduleRender(false);
  } else if (e.key === '0') { $('btnZoomFit').click(); }
  else if (e.key === '1') { $('btnZoom100').click(); }
  else if (e.key === '[') { state.brushSize = Math.max(4, state.brushSize - 6); drawOverlay(); }
  else if (e.key === ']') { state.brushSize = Math.min(160, state.brushSize + 6); drawOverlay(); }
  else if (e.key === 'Delete') {
    const sel = state.photos.filter((p) => p.selected).map((p) => p.id);
    if (sel.length > 0) removePhotosByIds(sel);
    else if (state.activeId) removePhotosByIds([state.activeId]);
  }
  else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    const idx = state.photos.findIndex((x) => x.id === state.activeId);
    if (idx < 0) return;
    const next = idx + (e.key === 'ArrowRight' ? 1 : -1);
    if (next >= 0 && next < state.photos.length) selectPhoto(state.photos[next].id);
  }
});
window.addEventListener('keyup', (e) => { if (e.code === 'Space') isSpaceDown = false; });

// =========================================================================
// Self-Test Runner (used by automated WebView2 verification)
// =========================================================================
async function runSelfTestIfRequested(info) {
  if (!info.runSelfTest) return;
  const results = [];
  const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'} | ${name}${detail ? ' | ' + detail : ''}`);

  check('WebGL2 context', !!glEngine && !!glEngine.gl);
  check('Photo loaded', !!state.activeImg && glCanvas.width > 0 && glCanvas.height > 0, `${glCanvas.width}x${glCanvas.height}`);

  // Test MyFilter extraction
  try {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#e09a50'; ctx.fillRect(0, 0, 64, 64);
    const mf = extractMyFilterProfile(ctx.getImageData(0, 0, 64, 64), 'test');
    const lut = buildMyFilterLut3D(mf);
    glEngine.setMyFilterLut(lut);
    glEngine.setMyFilterLut(null);
    check('MyFilter LUT extraction', lut.size === 17 && lut.data.length === 17 * 17 * 17 * 4);
  } catch (e) { check('MyFilter LUT extraction', false, e.message); }

  // Test u2netp.onnx AI inference in WebView2
  try {
    const off = document.createElement('canvas'); off.width = 320; off.height = 320;
    off.getContext('2d').drawImage(state.activeImg, 0, 0, 320, 320);
    const mask = await runAiSubjectSelect(off, 160, 160);
    let nonZero = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i] > 128) nonZero++;
    const ratio = nonZero / mask.length;
    check('AI u2netp.onnx inference', mask.length === 160 * 160 && nonZero > 0, `fgRatio=${ratio.toFixed(3)}`);
  } catch (e) {
    check('AI u2netp.onnx inference', false, e.message);
  }

  // Test 2-step selection -> effect flow (AI Select leaves photo intact, then Cutout yields alpha=0)
  try {
    await runAiMaskAction('select');
    renderNow(true);
    const p = getActivePhoto();
    const m = getActiveMask();
    const gl = glEngine.gl;
    const pxIntact = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(5, 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pxIntact);
    check('Step 1 select-only keeps photo intact', m && m.effect === 'none' && pxIntact[3] === 255,
      `effect=${m ? m.effect : 'null'} alpha=${pxIntact[3]}`);

    // Step 2: apply cutout + white outline
    m.effect = 'cutout';
    m.outlineEnabled = true;
    m.outlineWidth = 10;
    renderNow(true);
    const pxCut = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(5, 5, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pxCut);
    check('Step 2 cutout corner alpha==0', pxCut[3] === 0, `rgba=(${pxCut[0]},${pxCut[1]},${pxCut[2]},${pxCut[3]})`);

    // Verify Undo/Redo works
    const beforeCnt = p.masks.length;
    $('btnUndo').click();
    const afterUndoCnt = p.masks.length;
    $('btnRedo').click();
    const afterRedoCnt = p.masks.length;
    check('Mask Undo/Redo works', beforeCnt === 1 && afterUndoCnt === 0 && afterRedoCnt === 1,
      `counts=${beforeCnt}->${afterUndoCnt}->${afterRedoCnt}`);

    // Switch back to Step 1 selection view for visual verification screenshot
    const m2 = getActiveMask();
    if (m2) {
      m2.effect = 'none';
      state.showMaskOverlay = true;
      renderRightTab();
      renderNow(true);
    }
  } catch (e) {
    check('2-step selection & Undo', false, e.message);
  }

  await callHost('reportSelfTest', { report: results.join('\n') });
}

// =========================================================================
// Boot
// =========================================================================
(async function init() {
  try {
    const info = await callHost('getAppInfo');
    state.appInfo = info;
    $('versionBadge').textContent = 'v' + info.version;
    $('btnFooterLink').textContent = `Made by ${info.author} · v${info.version}`;
    if (info.settings) {
      state.lastOpenFolder = info.settings.LastOpenFolder || '';
      state.watermark.text = info.settings.WatermarkText || 'blog.naver.com/10hsb04';
      state.exportCfg.format = info.settings.ExportFormat || 'jpg';
      state.exportCfg.quality = info.settings.ExportQuality || 90;
      state.exportCfg.resizeMode = info.settings.ExportResizeMode || 'width';
      state.exportCfg.resizeValue = info.settings.ExportResizeValue || 1080;
      state.exportCfg.maxKb = info.settings.ExportMaxKb || 0;
      state.exportCfg.stripExif = info.settings.ExportStripExif !== false;
      state.exportCfg.suffix = info.settings.ExportSuffix || '_pico';
      state.exportCfg.folder = info.settings.LastExportFolder || '';
    }

    try { state.myFilters = (await callHost('listPresets', { category: 'myfilters' })) || []; } catch {}
    try { state.userPresets = (await callHost('listPresets', { category: 'develop' })) || []; } catch {}

    renderLeftSidebar();
    renderRightTab();

    if (info.initialPhotos && info.initialPhotos.length > 0) {
      addPhotosToSession(info.initialPhotos);
      await selectPhoto(info.initialPhotos[0].id);
    }

    if (info.showcaseScene) {
      const p = getActivePhoto();
      if (p) {
        if (info.showcaseScene === 'develop_side') {
          const pr = BUILTIN_PRESETS.find((x) => x.id === 'builtin_warm_cafe');
          if (pr) p.edit = applyPresetPatch(p.edit, pr.patch);
          state.activeTab = 'develop';
          state.compareMode = 'side';
          syncTabButtons(); syncCompareUi(); renderRightTab(); renderNow(true);
        } else if (info.showcaseScene === 'split') {
          const pr = BUILTIN_PRESETS.find((x) => x.id === 'builtin_vivid_travel');
          if (pr) p.edit = applyPresetPatch(p.edit, pr.patch);
          state.activeTab = 'develop';
          state.compareMode = 'split';
          state.splitPos = 0.5;
          syncTabButtons(); syncCompareUi(); renderRightTab(); renderNow(true);
        } else if (info.showcaseScene === 'ai_select') {
          await runAiMaskAction('select');
          $('toast').classList.add('hidden');
        } else if (info.showcaseScene === 'cutout_sticker') {
          await runAiMaskAction('sticker');
          $('toast').classList.add('hidden');
        } else if (info.showcaseScene === 'review_export') {
          await runAiMaskAction('bg_blur');
          state.watermark.enabled = true;
          state.watermark.text = 'blog.naver.com/10hsb04';
          state.watermark.opacity = 78;
          state.watermark.fontSize = 42;
          state.activeTab = 'export';
          syncTabButtons(); syncCompareUi(); renderRightTab(); renderNow(true);
          $('toast').classList.add('hidden');
        } else if (info.showcaseScene === 'advanced_develop') {
          const pr = BUILTIN_PRESETS.find((x) => x.id === 'builtin_warm_cafe');
          if (pr) p.edit = applyPresetPatch(p.edit, pr.patch);
          p.edit.curves.rgb = [[0, 0], [0.25, 0.21], [0.75, 0.79], [1, 1]];
          p.edit.hsl.orange = [-4, 18, 8];
          p.edit.grading.shadows = { hue: 215, sat: 16, lum: -4 };
          p.edit.grading.highlights = { hue: 38, sat: 18, lum: 4 };
          state.hslChannel = 'orange';
          state.accOpen = { basic: false, curve: true, hsl: true, grading: true, detail: false };
          state.activeTab = 'develop';
          state.compareMode = 'after';
          syncTabButtons(); syncCompareUi(); renderRightTab(); renderNow(true);
          tabBody.scrollTop = 90;
          $('toast').classList.add('hidden');
        } else if (info.showcaseScene === 'myfilter') {
          const mc = document.createElement('canvas');
          mc.width = 128; mc.height = 84;
          const mctx = mc.getContext('2d');
          const grad = mctx.createLinearGradient(0, 0, 128, 84);
          grad.addColorStop(0.0, '#3b1f47');
          grad.addColorStop(0.38, '#d95f43');
          grad.addColorStop(0.72, '#f5a64a');
          grad.addColorStop(1.0, '#ffe299');
          mctx.fillStyle = grad;
          mctx.fillRect(0, 0, 128, 84);
          const sun = mctx.createRadialGradient(92, 34, 4, 92, 34, 34);
          sun.addColorStop(0, 'rgba(255,248,210,0.95)');
          sun.addColorStop(1, 'rgba(245,150,70,0)');
          mctx.fillStyle = sun;
          mctx.fillRect(0, 0, 128, 84);
          const imgData = mctx.getImageData(0, 0, 128, 84);
          const thumbDataUrl = mc.toDataURL('image/jpeg', 0.8);
          const profile = extractMyFilterProfile(imgData, '노을 감성', thumbDataUrl);
          state.myFilters.unshift(profile);
          p.edit.myFilterId = profile.id;
          p.edit.myFilterStrength = 75;
          applyActiveMyFilterLut(p);
          updateMyFilterStrengthUi();
          renderLeftSidebar();
          state.activeTab = 'filter';
          state.compareMode = 'split';
          state.splitPos = 0.45;
          syncTabButtons(); syncCompareUi(); renderRightTab(); renderNow(true);
          $('toast').classList.add('hidden');
        } else if (info.showcaseScene === 'crop') {
          applyAspectCrop(p, '1:1');
          p.edit.crop.straighten = 1.5;
          state.activeTab = 'crop';
          syncTabButtons(); syncCompareUi(); renderRightTab(); renderNow(true);
          drawOverlay();
          $('toast').classList.add('hidden');
        } else if (info.showcaseScene === 'mosaic') {
          const sz = getMaskWorkingSize(p);
          const m = createDefaultMaskLayer('TV 모자이크');
          m.effect = 'mosaic';
          m.mosaicSize = 20;
          m.feather = 0;
          m.buffer = createMaskBuffer(sz.w, sz.h, 0);
          applyShapeSelection(m.buffer, 'rect', sz.w * 0.64, sz.h * 0.19, sz.w * 0.99, sz.h * 0.48, false, 0);
          p.masks.push(m);
          state.activeMaskId = m.id;
          if (state.photos[0]) { state.photos[0].fav = true; state.photos[0].selected = true; }
          if (state.photos[1]) { state.photos[1].fav = true; state.photos[1].selected = true; }
          state.activeTab = 'mask';
          state.showMaskOverlay = false;
          syncTabButtons(); syncCompareUi(); renderRightTab(); renderFilmstrip(); renderNow(true);
          $('toast').classList.add('hidden');
        } else if (info.showcaseScene === 'batch_mosaic') {
          const sz = getMaskWorkingSize(p);
          const m = createDefaultMaskLayer('TV 모자이크');
          m.effect = 'mosaic';
          m.mosaicSize = 18;
          m.feather = 0;
          m.buffer = createMaskBuffer(sz.w, sz.h, 0);
          applyShapeSelection(m.buffer, 'rect', sz.w * 0.64, sz.h * 0.20, sz.w * 0.99, sz.h * 0.48, false, 0);
          p.masks.push(m);
          state.activeMaskId = m.id;
          if (state.photos[0]) { state.photos[0].fav = true; state.photos[0].selected = true; }
          if (state.photos[1]) { state.photos[1].fav = true; state.photos[1].selected = true; }
          state.exportCfg.maxKb = 500;
          state.activeTab = 'mask';
          syncTabButtons(); syncCompareUi(); renderRightTab(); renderFilmstrip(); renderNow(true);
          openExportModal();
          $('toast').classList.add('hidden');
        }
      }
    } else if (info.runSelfTest) {
      await runSelfTestIfRequested(info);
    }

    await callHost('readyForScreenshot');
  } catch (err) {
    console.error('Boot error:', err);
    showToast('초기화 오류: ' + err.message, 5000);
    try { await callHost('readyForScreenshot'); } catch {}
  }
})();
