import type {
  Camera,
  MeasureTool,
  Measurement,
  ParsedCadModel,
  Point2D,
  SnapPoint,
  UnitType,
} from '../types/cad';
import {
  calculateAngleDeg,
  calculatePolygonAreaAndPerimeter,
  dist2D,
  formatArea,
  formatLength,
} from './measureUtils';

export interface BaseRenderOptions {
  model: ParsedCadModel | null;
  camera: Camera;
  visibleLayers: Set<string>;
  darkMode: boolean;
  showGrid: boolean;
  isInteracting?: boolean;
  lineWidth?: number;
}

export interface OverlayRenderOptions {
  camera: Camera;
  measurements: Measurement[];
  selectedMeasurementId: string | null;
  activeTool: MeasureTool;
  draftPoints: Point2D[];
  cursorWorld: Point2D | null;
  snapPoint: SnapPoint | null;
  drawingUnit: UnitType;
  displayUnit: UnitType;
  calibrationFactor: number;
  skipClear?: boolean;
}

export function worldToScreen(
  wx: number,
  wy: number,
  cam: Camera,
  width: number,
  height: number
): Point2D {
  return {
    x: (wx - cam.x) * cam.zoom + width * 0.5,
    y: height * 0.5 - (wy - cam.y) * cam.zoom,
  };
}

export function screenToWorld(
  sx: number,
  sy: number,
  cam: Camera,
  width: number,
  height: number
): Point2D {
  return {
    x: (sx - width * 0.5) / cam.zoom + cam.x,
    y: (height * 0.5 - sy) / cam.zoom + cam.y,
  };
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  bgColor: string,
  textColor: string,
  borderColor?: string,
  angleRad = 0
) {
  ctx.save();
  ctx.translate(x, y);
  if (angleRad !== 0) {
    ctx.rotate(angleRad);
  }
  ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  const lines = text.split('\n');
  const lineHeight = 16;
  let maxW = 0;
  for (const line of lines) {
    maxW = Math.max(maxW, ctx.measureText(line).width);
  }
  const padX = 8;
  const padY = 4;
  const boxW = maxW + padX * 2;
  const boxH = lines.length * lineHeight + padY * 2;

  ctx.fillStyle = bgColor;
  ctx.beginPath();
  ctx.roundRect(-boxW * 0.5, -boxH * 0.5, boxW, boxH, 5);
  ctx.fill();
  if (borderColor) {
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < lines.length; i++) {
    const ly = -boxH * 0.5 + padY + lineHeight * (i + 0.5);
    ctx.fillText(lines[i], 0, ly);
  }
  ctx.restore();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  width: number,
  height: number,
  darkMode: boolean
) {
  const minW = screenToWorld(0, height, cam, width, height);
  const maxW = screenToWorld(width, 0, cam, width, height);
  const worldSpan = Math.max(maxW.x - minW.x, maxW.y - minW.y);
  if (worldSpan <= 0 || !Number.isFinite(worldSpan)) return;

  const targetWorldStep = 80 / cam.zoom;
  const pow10 = Math.pow(10, Math.floor(Math.log10(targetWorldStep)));
  let step = pow10;
  if (targetWorldStep / pow10 > 5) step = pow10 * 10;
  else if (targetWorldStep / pow10 > 2) step = pow10 * 5;
  else if (targetWorldStep / pow10 > 1) step = pow10 * 2;

  const startX = Math.floor(minW.x / step) * step;
  const startY = Math.floor(minW.y / step) * step;

  ctx.save();
  ctx.strokeStyle = darkMode ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.07)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = startX; x <= maxW.x; x += step) {
    const sx = (x - cam.x) * cam.zoom + width * 0.5;
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, height);
  }
  for (let y = startY; y <= maxW.y; y += step) {
    const sy = height * 0.5 - (y - cam.y) * cam.zoom;
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();

  const origin = worldToScreen(0, 0, cam, width, height);
  ctx.strokeStyle = darkMode ? 'rgba(239, 68, 68, 0.25)' : 'rgba(220, 38, 38, 0.22)';
  ctx.beginPath();
  ctx.moveTo(0, origin.y);
  ctx.lineTo(width, origin.y);
  ctx.stroke();

  ctx.strokeStyle = darkMode ? 'rgba(34, 197, 94, 0.25)' : 'rgba(22, 163, 74, 0.22)';
  ctx.beginPath();
  ctx.moveTo(origin.x, 0);
  ctx.lineTo(origin.x, height);
  ctx.stroke();

  ctx.restore();
}

export function renderBaseCad(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: BaseRenderOptions
) {
  const { model, camera, visibleLayers, darkMode, showGrid, isInteracting } = opts;

  ctx.fillStyle = darkMode ? '#0b1120' : '#f8fafc';
  ctx.fillRect(0, 0, width, height);

  if (showGrid) {
    drawGrid(ctx, camera, width, height, darkMode);
  }

  if (!model) return;

  const viewMinX = camera.x - (width * 0.5) / camera.zoom;
  const viewMaxX = camera.x + (width * 0.5) / camera.zoom;
  const viewMinY = camera.y - (height * 0.5) / camera.zoom;
  const viewMaxY = camera.y + (height * 0.5) / camera.zoom;

  const defaultStroke = darkMode ? '#e2e8f0' : '#0f172a';
  const prims = model.primitives;

  const zx = camera.zoom;
  const cx = camera.x;
  const cy = camera.y;
  const hw = width * 0.5;
  const hh = height * 0.5;
  const minScreenPx = isInteracting ? 1.5 : 0.6;

  // Batch vector paths by color so we issue ~20-50 stroke() calls instead of 370,000!
  const pathBatches = new Map<string, Path2D>();
  const getBatch = (color: string): Path2D => {
    let path = pathBatches.get(color);
    if (!path) {
      path = new Path2D();
      pathBatches.set(color, path);
    }
    return path;
  };

  ctx.save();
  for (let i = 0; i < prims.length; i++) {
    const p = prims[i];
    if (!visibleLayers.has(p.layer)) continue;
    if (p.maxX < viewMinX || p.minX > viewMaxX || p.maxY < viewMinY || p.minY > viewMaxY) {
      continue;
    }

    // Subpixel LOD culling: skip invisible sub-pixel geometry
    const sw = (p.maxX - p.minX) * zx;
    const sh = (p.maxY - p.minY) * zx;
    if (sw < minScreenPx && sh < minScreenPx) {
      continue;
    }

    const strokeColor = p.isDefaultColor ? defaultStroke : p.color;

    if (p.kind === 'line') {
      const path = getBatch(strokeColor);
      path.moveTo((p.x1 - cx) * zx + hw, hh - (p.y1 - cy) * zx);
      path.lineTo((p.x2 - cx) * zx + hw, hh - (p.y2 - cy) * zx);
    } else if (p.kind === 'polyline') {
      const pts = p.points;
      if (pts.length < 2) continue;
      const path = getBatch(strokeColor);
      path.moveTo((pts[0].x - cx) * zx + hw, hh - (pts[0].y - cy) * zx);
      for (let j = 1; j < pts.length; j++) {
        path.lineTo((pts[j].x - cx) * zx + hw, hh - (pts[j].y - cy) * zx);
      }
      if (p.closed) path.closePath();
    } else if (p.kind === 'circle') {
      const sr = p.r * zx;
      if (sr < minScreenPx * 0.5) continue;
      const path = getBatch(strokeColor);
      const sx = (p.cx - cx) * zx + hw;
      const sy = hh - (p.cy - cy) * zx;
      path.moveTo(sx + sr, sy);
      path.arc(sx, sy, sr, 0, Math.PI * 2);
    } else if (p.kind === 'arc') {
      const sr = p.r * zx;
      if (sr < minScreenPx * 0.5) continue;
      const path = getBatch(strokeColor);
      const sx = (p.cx - cx) * zx + hw;
      const sy = hh - (p.cy - cy) * zx;
      path.moveTo(sx + sr * Math.cos(-p.startAngle), sy + sr * Math.sin(-p.startAngle));
      path.arc(sx, sy, sr, -p.startAngle, -p.endAngle, true);
    } else if (p.kind === 'ellipse') {
      const srx = p.rx * zx;
      const sry = p.ry * zx;
      if (srx < minScreenPx && sry < minScreenPx) continue;
      const path = getBatch(strokeColor);
      const sx = (p.cx - cx) * zx + hw;
      const sy = hh - (p.cy - cy) * zx;
      const isFull =
        Math.abs(p.endAngle - p.startAngle - Math.PI * 2) < 1e-3 ||
        Math.abs(p.endAngle - p.startAngle) < 1e-3;
      if (isFull) {
        path.ellipse(sx, sy, srx, sry, -p.rotation, 0, Math.PI * 2);
      } else {
        path.ellipse(sx, sy, srx, sry, -p.rotation, -p.startAngle, -p.endAngle, true);
      }
    } else if (p.kind === 'solid') {
      if (p.points.length < 3) continue;
      ctx.fillStyle = strokeColor;
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      ctx.moveTo((p.points[0].x - cx) * zx + hw, hh - (p.points[0].y - cy) * zx);
      for (let j = 1; j < p.points.length; j++) {
        ctx.lineTo((p.points[j].x - cx) * zx + hw, hh - (p.points[j].y - cy) * zx);
      }
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
    } else if (p.kind === 'text' && !isInteracting) {
      const pxHeight = p.height * zx;
      if (pxHeight < 2.5 || pxHeight > 500) continue;
      ctx.save();
      ctx.translate((p.x - cx) * zx + hw, hh - (p.y - cy) * zx);
      ctx.rotate(-p.rotation);
      ctx.fillStyle = strokeColor;
      ctx.font = `${pxHeight}px sans-serif`;
      ctx.textAlign = p.align;
      ctx.textBaseline = 'alphabetic';
      const lines = p.text.split('\n');
      for (let l = 0; l < lines.length; l++) {
        ctx.fillText(lines[l], 0, l * pxHeight * 1.2);
      }
      ctx.restore();
    }
  }

  // Flush all batched vector paths in one stroke per color
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = opts.lineWidth ?? 1;
  for (const [color, path] of pathBatches) {
    ctx.strokeStyle = color;
    ctx.stroke(path);
  }
  ctx.restore();
}

export function renderOverlayCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: OverlayRenderOptions
) {
  if (!opts.skipClear) {
    ctx.clearRect(0, 0, width, height);
  }

  const {
    camera,
    measurements,
    selectedMeasurementId,
    activeTool,
    draftPoints,
    cursorWorld,
    snapPoint,
    drawingUnit,
    displayUnit,
    calibrationFactor,
  } = opts;

  // Render recorded measurements
  for (let idx = 0; idx < measurements.length; idx++) {
    const m = measurements[idx];
    const tag = m.label?.trim() ? m.label.trim() : `#${idx + 1}`;
    const isSel = m.id === selectedMeasurementId;
    if (m.kind === 'distance' || m.kind === 'cutout') {
      const s1 = worldToScreen(m.p1.x, m.p1.y, camera, width, height);
      const s2 = worldToScreen(m.p2.x, m.p2.y, camera, width, height);
      const isCutout = m.kind === 'cutout';
      const color = isSel ? '#facc15' : isCutout ? '#fb923c' : '#38bdf8';

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = isSel ? 3 : 2;
      if (isCutout) ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const pt of [s1, s2]) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isSel ? 5 : 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      const midX = (s1.x + s2.x) * 0.5;
      const midY = (s1.y + s2.y) * 0.5;
      let angle = Math.atan2(s2.y - s1.y, s2.x - s1.x);
      // Keep text upright (never upside-down)
      if (angle > Math.PI * 0.5) angle -= Math.PI;
      else if (angle < -Math.PI * 0.5) angle += Math.PI;
      // Offset perpendicular to the line (above/left in screen space)
      const offsetDist = 15;
      const lx = midX + Math.sin(angle) * offsetDist;
      const ly = midY - Math.cos(angle) * offsetDist;
      const val = formatLength(m.rawLength, drawingUnit, displayUnit, calibrationFactor);
      const text = isCutout
        ? `[-] ${tag}: ${val} x ${formatLength(m.rawHeight, drawingUnit, displayUnit, calibrationFactor)}`
        : `${tag}: ${val}`;
      drawPill(ctx, lx, ly, text, 'rgba(15, 23, 42, 0.9)', color, color, angle);
      ctx.restore();
    } else if (m.kind === 'area') {
      if (m.points.length < 3) continue;
      const sPts = m.points.map((pt) => worldToScreen(pt.x, pt.y, camera, width, height));
      const color = isSel ? '#facc15' : '#34d399';

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sPts[0].x, sPts[0].y);
      for (let i = 1; i < sPts.length; i++) ctx.lineTo(sPts[i].x, sPts[i].y);
      ctx.closePath();
      ctx.fillStyle = isSel ? 'rgba(250, 204, 21, 0.18)' : 'rgba(52, 211, 153, 0.16)';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = isSel ? 3 : 2;
      ctx.stroke();

      let cx = 0;
      let cy = 0;
      for (const pt of sPts) {
        cx += pt.x;
        cy += pt.y;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      cx /= sPts.length;
      cy /= sPts.length;
      const areaStr = formatArea(m.rawArea, drawingUnit, displayUnit, calibrationFactor);
      const perimStr = formatLength(m.rawPerimeter, drawingUnit, displayUnit, calibrationFactor);
      drawPill(ctx, cx, cy, `${tag}\n${areaStr}\nP: ${perimStr}`, 'rgba(15, 23, 42, 0.9)', color, color);
      ctx.restore();
    } else if (m.kind === 'angle') {
      const s1 = worldToScreen(m.p1.x, m.p1.y, camera, width, height);
      const sv = worldToScreen(m.vertex.x, m.vertex.y, camera, width, height);
      const s2 = worldToScreen(m.p2.x, m.p2.y, camera, width, height);
      const color = isSel ? '#facc15' : '#f472b6';

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = isSel ? 3 : 2;
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(sv.x, sv.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.stroke();

      const a1 = Math.atan2(s1.y - sv.y, s1.x - sv.x);
      const a2 = Math.atan2(s2.y - sv.y, s2.x - sv.x);
      let diff = a2 - a1;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;

      const arcR = 28;
      ctx.beginPath();
      ctx.arc(sv.x, sv.y, arcR, a1, a1 + diff, diff < 0);
      ctx.stroke();

      for (const pt of [s1, sv, s2]) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
        ctx.fill();
      }

      const midA = a1 + diff * 0.5;
      const lx = sv.x + Math.cos(midA) * (arcR + 28);
      const ly = sv.y + Math.sin(midA) * (arcR + 28);
      drawPill(ctx, lx, ly, `${tag}: ${m.angleDeg.toFixed(1)}°`, 'rgba(15, 23, 42, 0.9)', color, color);
      ctx.restore();
    }
  }

  // Render active draft measurement
  const previewTarget = snapPoint ? { x: snapPoint.x, y: snapPoint.y } : cursorWorld;
  if (draftPoints.length > 0 && previewTarget) {
    if (activeTool === 'printWindow') {
      const s1 = worldToScreen(draftPoints[0].x, draftPoints[0].y, camera, width, height);
      const s2 = worldToScreen(previewTarget.x, previewTarget.y, camera, width, height);
      const rx = Math.min(s1.x, s2.x);
      const ry = Math.min(s1.y, s2.y);
      const rw = Math.abs(s2.x - s1.x);
      const rh = Math.abs(s2.y - s1.y);
      ctx.save();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);
      drawPill(
        ctx,
        rx + rw * 0.5,
        ry - 14,
        `Print Window`,
        'rgba(15, 23, 42, 0.92)',
        '#38bdf8',
        '#38bdf8'
      );
      ctx.restore();
      return;
    }

    const pts = [...draftPoints, previewTarget];
    const sPts = pts.map((pt) => worldToScreen(pt.x, pt.y, camera, width, height));
    const draftColor =
      activeTool === 'area'
        ? '#34d399'
        : activeTool === 'angle'
          ? '#f472b6'
          : activeTool === 'calibrate'
            ? '#fb923c'
            : '#38bdf8';

    ctx.save();
    ctx.strokeStyle = draftColor;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(sPts[0].x, sPts[0].y);
    for (let i = 1; i < sPts.length; i++) {
      ctx.lineTo(sPts[i].x, sPts[i].y);
    }
    if (activeTool === 'area' && sPts.length >= 3) {
      ctx.closePath();
      ctx.fillStyle = 'rgba(52, 211, 153, 0.12)';
      ctx.fill();
    }
    ctx.stroke();
    ctx.setLineDash([]);

    for (const pt of sPts) {
      ctx.fillStyle = draftColor;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    const lastS = sPts[sPts.length - 1];
    if ((activeTool === 'distance' || activeTool === 'cutout' || activeTool === 'calibrate') && pts.length === 2) {
      const len = dist2D(pts[0], pts[1]);
      const label =
        activeTool === 'calibrate'
          ? `Raw: ${len.toFixed(3)} units`
          : activeTool === 'cutout'
            ? `Cutout L: ${formatLength(len, drawingUnit, displayUnit, calibrationFactor)}`
            : formatLength(len, drawingUnit, displayUnit, calibrationFactor);
      drawPill(ctx, lastS.x, lastS.y - 24, label, 'rgba(15, 23, 42, 0.92)', draftColor, draftColor);
    } else if (activeTool === 'area' && pts.length >= 3) {
      const { area, perimeter } = calculatePolygonAreaAndPerimeter(pts);
      const label = `${formatArea(area, drawingUnit, displayUnit, calibrationFactor)}\nP: ${formatLength(perimeter, drawingUnit, displayUnit, calibrationFactor)}`;
      drawPill(ctx, lastS.x, lastS.y - 30, label, 'rgba(15, 23, 42, 0.92)', draftColor, draftColor);
    } else if (activeTool === 'angle' && pts.length === 3) {
      const ang = calculateAngleDeg(pts[0], pts[1], pts[2]);
      drawPill(ctx, lastS.x, lastS.y - 24, `${ang.toFixed(1)}°`, 'rgba(15, 23, 42, 0.92)', draftColor, draftColor);
    }
    ctx.restore();
  }

  // Render OSNAP indicator
  if (snapPoint && activeTool !== 'pan') {
    const sp = worldToScreen(snapPoint.x, snapPoint.y, camera, width, height);
    ctx.save();
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2;
    const sz = 6;
    if (snapPoint.type === 'endpoint') {
      ctx.strokeRect(sp.x - sz, sp.y - sz, sz * 2, sz * 2);
    } else if (snapPoint.type === 'midpoint') {
      ctx.beginPath();
      ctx.moveTo(sp.x, sp.y - sz - 1);
      ctx.lineTo(sp.x + sz + 1, sp.y + sz);
      ctx.lineTo(sp.x - sz - 1, sp.y + sz);
      ctx.closePath();
      ctx.stroke();
    } else if (snapPoint.type === 'center') {
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sz + 1, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(sp.x - sz, sp.y - sz);
      ctx.lineTo(sp.x + sz, sp.y + sz);
      ctx.moveTo(sp.x + sz, sp.y - sz);
      ctx.lineTo(sp.x - sz, sp.y + sz);
      ctx.stroke();
    }
    ctx.restore();
  }
}
