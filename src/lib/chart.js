/* 右下角/左下角小图表的绘图工具（Canvas 2D） */

export const C = {
  axis: 'rgba(170,195,230,0.45)',
  grid: 'rgba(150,180,230,0.10)',
  text: 'rgba(215,228,245,0.85)',
  dim: 'rgba(170,190,215,0.6)',
  red: '#ff7a6b',
  orange: '#ffb45c',
  yellow: '#ffe07a',
  green: '#7fe0a0',
  blue: '#6fb6ff',
  cyan: '#7fe6ff',
  purple: '#c29bff',
  white: '#eef4ff',
};

const FONT = '"PingFang SC","Microsoft YaHei",sans-serif';

/**
 * 画坐标框，返回 {X, Y, x0, x1, y0, y1} 映射函数与绘图区边界
 */
export function frame(ctx, w, h, o) {
  const pad = { l: 38, r: 10, t: 10, b: 24, ...(o.pad || {}) };
  const x0 = pad.l, x1 = w - pad.r, y0 = h - pad.b, y1 = pad.t;
  const [xa, xb] = o.x, [ya, yb] = o.y;
  const X = (v) => x0 + ((v - xa) / (xb - xa)) * (x1 - x0);
  const Y = (v) => y0 - ((v - ya) / (yb - ya)) * (y0 - y1);
  ctx.font = `10px ${FONT}`;
  ctx.lineWidth = 1;
  // grid + ticks
  ctx.fillStyle = C.dim;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const v of o.xTicks || []) {
    const px = X(v);
    ctx.strokeStyle = C.grid;
    ctx.beginPath(); ctx.moveTo(px, y0); ctx.lineTo(px, y1); ctx.stroke();
    ctx.fillText(o.xFmt ? o.xFmt(v) : String(v), px, y0 + 4);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const v of o.yTicks || []) {
    const py = Y(v);
    ctx.strokeStyle = C.grid;
    ctx.beginPath(); ctx.moveTo(x0, py); ctx.lineTo(x1, py); ctx.stroke();
    ctx.fillText(o.yFmt ? o.yFmt(v) : String(v), x0 - 4, py);
  }
  ctx.strokeStyle = C.axis;
  ctx.beginPath(); ctx.moveTo(x0, y1); ctx.lineTo(x0, y0); ctx.lineTo(x1, y0); ctx.stroke();
  if (o.xLabel) {
    ctx.fillStyle = C.dim; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    ctx.fillText(o.xLabel, x1, y0 - 3);
  }
  if (o.yLabel) {
    ctx.fillStyle = C.dim; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText(o.yLabel, x0 + 4, y1);
  }
  return { X, Y, x0, x1, y0, y1 };
}

export function polyline(ctx, pts, color, width = 1.6, dash = null) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.restore();
}

export function fillPoly(ctx, pts, color) {
  if (pts.length < 3) return;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fill();
}

export function label(ctx, text, x, y, color = C.text, align = 'left', base = 'middle', size = 10) {
  ctx.font = `${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = base;
  ctx.fillText(text, x, y);
}

export function dot(ctx, x, y, r, color, glow = 0) {
  ctx.save();
  if (glow) { ctx.shadowColor = color; ctx.shadowBlur = glow; }
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/** 图例：items = [[color, text, dashed?]] */
export function legend(ctx, items, x, y, gap = 12) {
  let cy = y;
  for (const [color, text, dashed] of items) {
    polyline(ctx, [[x, cy], [x + 14, cy]], color, 2, dashed ? [3, 3] : null);
    label(ctx, text, x + 18, cy, C.text);
    cy += gap;
  }
}
