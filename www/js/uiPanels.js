/**
 * PicoRoom Interactive UI Widgets & Right Inspector Panels
 * - RGB + Luma Histogram renderer
 * - Interactive Draggable Cubic Spline Tone Curve canvas
 * - Interactive 3-Way Color Grading Wheels
 * - All 5 inspector tabs: filter / develop / crop / mask / export
 */
import { HSL_CHANNELS } from './presets.js';

export function drawHistogram(canvas, hist) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Subtle vertical grid lines
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    const x = Math.round((w * i) / 4) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
  }

  let peak = 1;
  for (let i = 2; i < 254; i++) {
    peak = Math.max(peak, hist.r[i], hist.g[i], hist.b[i], hist.l[i]);
  }

  const drawChan = (arr, fill) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * w;
      const v = Math.min(1, Math.sqrt(arr[i] / peak));
      ctx.lineTo(x, h - v * (h - 6));
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  };

  ctx.globalCompositeOperation = 'lighter';
  drawChan(hist.r, 'rgba(239, 68, 68, 0.52)');
  drawChan(hist.g, 'rgba(34, 197, 94, 0.52)');
  drawChan(hist.b, 'rgba(59, 130, 246, 0.52)');
  ctx.globalCompositeOperation = 'source-over';
  drawChan(hist.l, 'rgba(226, 232, 240, 0.22)');
}

export function mountToneCurveEditor(canvas, points, channel, onChange, onCommit) {
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const cw = canvas.clientWidth || 272;
  const ch = canvas.clientHeight || 196;
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  ctx.scale(dpr, dpr);

  const colorMap = { rgb: '#e2e8f0', r: '#f87171', g: '#4ade80', b: '#60a5fa' };
  const lineCol = colorMap[channel] || '#e2e8f0';

  const draw = () => {
    ctx.clearRect(0, 0, cw, ch);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const gx = (cw * i) / 4;
      const gy = (ch * i) / 4;
      ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, ch); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(cw, gy); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(0, ch); ctx.lineTo(cw, 0); ctx.stroke();
    ctx.setLineDash([]);

    const sorted = points.slice().sort((a, b) => a[0] - b[0]);
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 2;
    ctx.beginPath();
    sorted.forEach((p, i) => {
      const x = p[0] * cw, y = (1 - p[1]) * ch;
      if (i === 0) ctx.moveTo(x, y);
      else {
        const prev = sorted[i - 1];
        const mx = (prev[0] + p[0]) * 0.5 * cw;
        ctx.bezierCurveTo(mx, (1 - prev[1]) * ch, mx, y, x, y);
      }
    });
    ctx.stroke();

    sorted.forEach((p) => {
      const x = p[0] * cw, y = (1 - p[1]) * ch;
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = lineCol;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    });
  };
  draw();

  let dragIdx = -1;
  const getNorm = (e) => {
    const r = canvas.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))
    ];
  };

  canvas.onpointerdown = (e) => {
    const [nx, ny] = getNorm(e);
    let hit = -1;
    let bestD = 0.075;
    points.forEach((p, i) => {
      const d = Math.hypot(p[0] - nx, p[1] - ny);
      if (d < bestD) { bestD = d; hit = i; }
    });
    if (hit < 0) {
      points.push([nx, ny]);
      hit = points.length - 1;
    }
    dragIdx = hit;
    canvas.setPointerCapture(e.pointerId);
    draw();
    onChange(points);
  };

  canvas.onpointermove = (e) => {
    if (dragIdx < 0) return;
    const [nx, ny] = getNorm(e);
    if (dragIdx === 0) {
      points[dragIdx][0] = Math.min(0.45, nx);
    } else if (dragIdx === points.length - 1) {
      points[dragIdx][0] = Math.max(0.55, nx);
    } else {
      points[dragIdx][0] = nx;
    }
    points[dragIdx][1] = ny;
    draw();
    onChange(points);
  };

  canvas.onpointerup = (e) => {
    if (dragIdx < 0) return;
    dragIdx = -1;
    points.sort((a, b) => a[0] - b[0]);
    onCommit(points);
  };

  canvas.ondblclick = (e) => {
    const [nx, ny] = getNorm(e);
    if (points.length <= 2) return;
    let hit = -1, bestD = 0.08;
    for (let i = 1; i < points.length - 1; i++) {
      const d = Math.hypot(points[i][0] - nx, points[i][1] - ny);
      if (d < bestD) { bestD = d; hit = i; }
    }
    if (hit >= 0) {
      points.splice(hit, 1);
      draw();
      onCommit(points);
    }
  };
}

export function mountColorWheel(canvas, wheelState, onChange, onCommit) {
  const size = 82;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const cx = size / 2, cy = size / 2, rad = size / 2 - 4;

  const draw = () => {
    ctx.clearRect(0, 0, size, size);
    // Hue ring disc
    for (let a = 0; a < 360; a += 2) {
      const r0 = (a * Math.PI) / 180;
      const r1 = ((a + 3) * Math.PI) / 180;
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
      grad.addColorStop(0, '#444854');
      grad.addColorStop(1, `hsl(${a}, 85%, 56%)`);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, rad, r0, r1);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();

    const ang = ((wheelState.hue || 0) * Math.PI) / 180;
    const dist = ((wheelState.sat || 0) / 100) * rad;
    const px = cx + Math.cos(ang) * dist;
    const py = cy + Math.sin(ang) * dist;

    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  };
  draw();

  let dragging = false;
  const update = (e) => {
    const r = canvas.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    const dist = Math.min(rad, Math.hypot(dx, dy));
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    wheelState.hue = Math.round(deg);
    wheelState.sat = Math.round((dist / rad) * 100);
    draw();
    onChange(wheelState);
  };

  canvas.onpointerdown = (e) => { dragging = true; canvas.setPointerCapture(e.pointerId); update(e); };
  canvas.onpointermove = (e) => { if (dragging) update(e); };
  canvas.onpointerup = () => { if (dragging) { dragging = false; onCommit(wheelState); } };
  canvas.ondblclick = () => {
    wheelState.hue = 0; wheelState.sat = 0; wheelState.lum = 0;
    draw(); onCommit(wheelState);
  };
}

export function sliderHtml(id, label, min, max, step, value, fmt) {
  const display = fmt ? fmt(value) : value;
  return `<div class="slider-row">
    <label for="${id}" title="${label}">${label}</label>
    <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}" data-default="0" />
    <span class="val" id="${id}_val" title="더블클릭 초기화">${display}</span>
  </div>`;
}

export function bindSlider(container, id, fmt, onInput, onCommit) {
  const el = container.querySelector('#' + id);
  const valEl = container.querySelector('#' + id + '_val');
  if (!el) return;
  const renderVal = (v) => { if (valEl) valEl.textContent = fmt ? fmt(v) : String(v); };
  el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    renderVal(v);
    onInput(v);
  });
  el.addEventListener('change', () => {
    const v = parseFloat(el.value);
    renderVal(v);
    onCommit(v);
  });
  const reset = () => {
    el.value = el.dataset.reset !== undefined ? el.dataset.reset : '0';
    const v = parseFloat(el.value);
    renderVal(v);
    onInput(v);
    onCommit(v);
  };
  el.addEventListener('dblclick', reset);
  if (valEl) valEl.addEventListener('dblclick', reset);
}

export function accHtml(id, title, bodyHtml, open = true) {
  return `<div class="acc ${open ? '' : 'closed'}" data-acc="${id}">
    <button class="acc-head" type="button"><span>${title}</span><span class="chev">▾</span></button>
    <div class="acc-body">${bodyHtml}</div>
  </div>`;
}

export function bindAccordions(container, openMap) {
  container.querySelectorAll('.acc').forEach((el) => {
    const id = el.dataset.acc;
    el.querySelector('.acc-head').addEventListener('click', () => {
      el.classList.toggle('closed');
      openMap[id] = !el.classList.contains('closed');
    });
  });
}

export function renderHslDotsHtml(activeChannel) {
  return `<div class="hsl-dots">${HSL_CHANNELS.map((c) =>
    `<button type="button" class="hsl-dot ${c.id === activeChannel ? 'active' : ''}" data-hsl="${c.id}" style="background:${c.color}" title="${c.label}"></button>`
  ).join('')}</div>`;
}
