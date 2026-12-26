import type {
  BBox,
  CadPrimitive,
  LayerInfo,
  ParsedCadModel,
  Point2D,
  SnapConfig,
  SnapIndex,
  SnapPoint,
} from '../types/cad';
import { aciToHex, rgbIntToHex } from '../utils/aciColors';
import { insunitsToUnitType } from './measureUtils';

interface Mat2D {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

const IDENTITY: Mat2D = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

function mulMat(m1: Mat2D, m2: Mat2D): Mat2D {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    tx: m1.a * m2.tx + m1.c * m2.ty + m1.tx,
    ty: m1.b * m2.tx + m1.d * m2.ty + m1.ty,
  };
}

function makeInsertMat(
  ix: number,
  iy: number,
  sx: number,
  sy: number,
  rotRad: number,
  bx: number,
  by: number
): Mat2D {
  const cos = Math.cos(rotRad);
  const sin = Math.sin(rotRad);
  // T(ix, iy) * R(rot) * S(sx, sy) * T(-bx, -by)
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  return {
    a,
    b,
    c,
    d,
    tx: ix - (a * bx + c * by),
    ty: iy - (b * bx + d * by),
  };
}

function xformPt(m: Mat2D, x: number, y: number): Point2D {
  return {
    x: m.a * x + m.c * y + m.tx,
    y: m.b * x + m.d * y + m.ty,
  };
}

function isUniformScale(m: Mat2D): number | null {
  const sx = Math.hypot(m.a, m.b);
  const sy = Math.hypot(m.c, m.d);
  if (Math.abs(sx - sy) < 1e-4 * Math.max(1, sx)) {
    return sx;
  }
  return null;
}

function cleanMText(raw: string): { text: string; heightScale: number } {
  if (!raw) return { text: '', heightScale: 1 };
  let heightScale = 1;
  const hMatch = raw.match(/\\H(\d+(?:\.\d+)?)x;/i);
  if (hMatch) {
    const parsed = parseFloat(hMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 20) {
      heightScale = parsed;
    }
  }
  const text = raw
    .replace(/\\P/g, '\n')
    .replace(/\\p[^;]*;/g, '')
    .replace(/\\~/g, ' ')
    .replace(/\\[fFhHwWcCqQaAtTsSlLoOkK][^;]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/[{}]/g, '')
    .replace(/%%[uUoO]/g, '')
    .replace(/%%[dDcCpP]/g, (m) => {
      const ch = m[2].toLowerCase();
      if (ch === 'd') return '°';
      if (ch === 'p') return '±';
      if (ch === 'c') return 'Ø';
      return m;
    })
    .trim();
  return { text, heightScale };
}

function tessellateBulgeSegment(
  p1: Point2D,
  p2: Point2D,
  bulge: number,
  out: Point2D[]
): void {
  if (!bulge || Math.abs(bulge) < 1e-6) {
    out.push(p2);
    return;
  }
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9) {
    out.push(p2);
    return;
  }
  const theta = 4 * Math.atan(bulge);
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const sagitta = (bulge * chord) / 2;
  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  // Normal to chord
  const nx = -dy / chord;
  const ny = dx / chord;
  const dCenter = r - Math.abs(sagitta);
  const sign = bulge > 0 ? 1 : -1;
  // Center is offset from midpoint
  const cx = mx + sign * nx * (Math.abs(theta) > Math.PI ? -dCenter : dCenter);
  const cy = my + sign * ny * (Math.abs(theta) > Math.PI ? -dCenter : dCenter);

  const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
  const steps = Math.max(4, Math.min(24, Math.ceil(Math.abs(theta) / (Math.PI / 12))));
  for (let i = 1; i <= steps; i++) {
    const a = startAngle + (theta * i) / steps;
    out.push({
      x: cx + r * Math.cos(a),
      y: cy + r * Math.sin(a),
    });
  }
}

function computePointsBBox(points: Point2D[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function isFinitePt(p: Point2D): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function buildCadModel(fileName: string, db: any): ParsedCadModel {
  const primitives: CadPrimitive[] = [];
  const entityStats: Record<string, number> = {};

  // 1. Build Layer Table
  const layerMap = new Map<string, LayerInfo>();
  const rawLayers = db?.tables?.LAYER?.entries ?? [];
  for (const l of rawLayers) {
    if (!l?.name) continue;
    const rgbHex = rgbIntToHex(l.color);
    const aci = aciToHex(l.colorIndex);
    const color = rgbHex ?? aci.hex;
    const visible = !(l.off || l.frozen);
    layerMap.set(l.name, {
      name: l.name,
      color,
      visible,
      entityCount: 0,
    });
  }
  if (!layerMap.has('0')) {
    layerMap.set('0', { name: '0', color: '#e2e8f0', visible: true, entityCount: 0 });
  }

  // 2. Build Block Map
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const blockMap = new Map<string, any>();
  const rawBlocks = db?.tables?.BLOCK_RECORD?.entries ?? [];
  for (const b of rawBlocks) {
    if (b?.name) {
      blockMap.set(b.name, b);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function resolveColor(entity: any, parentColor: string, parentIsDefault: boolean): { color: string; isDefault: boolean } {
    if (entity.color !== undefined && entity.color !== null && entity.color >= 0) {
      const hex = rgbIntToHex(entity.color);
      if (hex) return { color: hex, isDefault: false };
    }
    const idx = entity.colorIndex;
    if (idx === 0) {
      // BYBLOCK
      return { color: parentColor, isDefault: parentIsDefault };
    }
    if (idx !== undefined && idx !== null && idx !== 256) {
      const aci = aciToHex(idx);
      return { color: aci.hex, isDefault: aci.isDefault };
    }
    // BYLAYER
    const layer = layerMap.get(entity.layer || '0');
    if (layer) {
      const isDef = layer.color === '#e2e8f0' || layer.color === '#ffffff';
      return { color: layer.color, isDefault: isDef };
    }
    return { color: '#e2e8f0', isDefault: true };
  }

  function ensureLayer(name: string): LayerInfo {
    const key = name || '0';
    let info = layerMap.get(key);
    if (!info) {
      info = { name: key, color: '#e2e8f0', visible: true, entityCount: 0 };
      layerMap.set(key, info);
    }
    return info;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function processEntity(entity: any, mat: Mat2D, parentLayer: string, parentColor: string, parentIsDefault: boolean, depth: number) {
    if (!entity || entity.isVisible === false) return;
    if (entity.isInPaperSpace) return;

    const type: string = entity.type;
    if (depth === 0) {
      entityStats[type] = (entityStats[type] || 0) + 1;
    }

    const layerName = entity.layer && entity.layer !== '0' ? entity.layer : parentLayer || entity.layer || '0';
    const layerInfo = ensureLayer(layerName);
    const { color, isDefault } = resolveColor(entity, parentColor, parentIsDefault);

    switch (type) {
      case 'LINE': {
        if (!entity.startPoint || !entity.endPoint) return;
        const p1 = xformPt(mat, entity.startPoint.x, entity.startPoint.y);
        const p2 = xformPt(mat, entity.endPoint.x, entity.endPoint.y);
        if (!isFinitePt(p1) || !isFinitePt(p2)) return;
        layerInfo.entityCount++;
        primitives.push({
          kind: 'line',
          layer: layerName,
          color,
          isDefaultColor: isDefault,
          x1: p1.x,
          y1: p1.y,
          x2: p2.x,
          y2: p2.y,
          minX: Math.min(p1.x, p2.x),
          minY: Math.min(p1.y, p2.y),
          maxX: Math.max(p1.x, p2.x),
          maxY: Math.max(p1.y, p2.y),
        });
        break;
      }

      case 'LWPOLYLINE':
      case 'POLYLINE':
      case 'POLYLINE_2D': {
        const verts = entity.vertices;
        if (!Array.isArray(verts) || verts.length < 2) return;
        const closed = Boolean((entity.flag ?? 0) & 1);
        const pts: Point2D[] = [];
        for (let i = 0; i < verts.length; i++) {
          const v = verts[i];
          const p = xformPt(mat, v.x, v.y);
          if (!isFinitePt(p)) continue;
          if (i === 0) {
            pts.push(p);
          } else {
            const prevV = verts[i - 1];
            const prevP = pts[pts.length - 1];
            tessellateBulgeSegment(prevP, p, prevV.bulge || 0, pts);
          }
        }
        if (closed && verts.length > 2) {
          const lastV = verts[verts.length - 1];
          if (lastV.bulge && Math.abs(lastV.bulge) > 1e-6) {
            tessellateBulgeSegment(pts[pts.length - 1], pts[0], lastV.bulge, pts);
          }
        }
        if (pts.length < 2) return;
        const bbox = computePointsBBox(pts);
        layerInfo.entityCount++;
        primitives.push({
          kind: 'polyline',
          layer: layerName,
          color,
          isDefaultColor: isDefault,
          points: pts,
          closed,
          ...bbox,
        });
        break;
      }

      case 'LEADER': {
        const verts = entity.vertices;
        if (!Array.isArray(verts) || verts.length < 2) return;
        const pts: Point2D[] = [];
        for (const v of verts) {
          const p = xformPt(mat, v.x, v.y);
          if (isFinitePt(p)) pts.push(p);
        }
        if (pts.length < 2) return;
        const bbox = computePointsBBox(pts);
        layerInfo.entityCount++;
        primitives.push({
          kind: 'polyline',
          layer: layerName,
          color,
          isDefaultColor: isDefault,
          points: pts,
          closed: false,
          ...bbox,
        });
        break;
      }

      case 'CIRCLE': {
        if (!entity.center || !Number.isFinite(entity.radius) || entity.radius <= 0) return;
        const c = xformPt(mat, entity.center.x, entity.center.y);
        if (!isFinitePt(c)) return;
        const uni = isUniformScale(mat);
        if (uni !== null) {
          const r = entity.radius * uni;
          layerInfo.entityCount++;
          primitives.push({
            kind: 'circle',
            layer: layerName,
            color,
            isDefaultColor: isDefault,
            cx: c.x,
            cy: c.y,
            r,
            minX: c.x - r,
            minY: c.y - r,
            maxX: c.x + r,
            maxY: c.y + r,
          });
        } else {
          // Non-uniformly scaled circle -> approximate as 32-segment polyline
          const pts: Point2D[] = [];
          for (let i = 0; i < 32; i++) {
            const a = (i / 32) * Math.PI * 2;
            pts.push(xformPt(mat, entity.center.x + entity.radius * Math.cos(a), entity.center.y + entity.radius * Math.sin(a)));
          }
          const bbox = computePointsBBox(pts);
          layerInfo.entityCount++;
          primitives.push({
            kind: 'polyline',
            layer: layerName,
            color,
            isDefaultColor: isDefault,
            points: pts,
            closed: true,
            ...bbox,
          });
        }
        break;
      }

      case 'ARC': {
        if (!entity.center || !Number.isFinite(entity.radius) || entity.radius <= 0) return;
        const c = xformPt(mat, entity.center.x, entity.center.y);
        if (!isFinitePt(c)) return;
        const uni = isUniformScale(mat);
        const sa = entity.startAngle ?? 0;
        const ea = entity.endAngle ?? Math.PI * 2;
        if (uni !== null && mat.a * mat.d - mat.b * mat.c > 0) {
          const rot = Math.atan2(mat.b, mat.a);
          const r = entity.radius * uni;
          layerInfo.entityCount++;
          primitives.push({
            kind: 'arc',
            layer: layerName,
            color,
            isDefaultColor: isDefault,
            cx: c.x,
            cy: c.y,
            r,
            startAngle: sa + rot,
            endAngle: ea + rot,
            minX: c.x - r,
            minY: c.y - r,
            maxX: c.x + r,
            maxY: c.y + r,
          });
        } else {
          // Mirrored or non-uniform scale -> tessellate arc
          let sweep = ea - sa;
          while (sweep <= 0) sweep += Math.PI * 2;
          const steps = Math.max(8, Math.ceil(sweep / (Math.PI / 16)));
          const pts: Point2D[] = [];
          for (let i = 0; i <= steps; i++) {
            const a = sa + (sweep * i) / steps;
            pts.push(xformPt(mat, entity.center.x + entity.radius * Math.cos(a), entity.center.y + entity.radius * Math.sin(a)));
          }
          const bbox = computePointsBBox(pts);
          layerInfo.entityCount++;
          primitives.push({
            kind: 'polyline',
            layer: layerName,
            color,
            isDefaultColor: isDefault,
            points: pts,
            closed: false,
            ...bbox,
          });
        }
        break;
      }

      case 'ELLIPSE': {
        if (!entity.center || !entity.majorAxisEndPoint) return;
        const c = xformPt(mat, entity.center.x, entity.center.y);
        const maj = xformPt(mat, entity.center.x + entity.majorAxisEndPoint.x, entity.center.y + entity.majorAxisEndPoint.y);
        if (!isFinitePt(c) || !isFinitePt(maj)) return;
        const dx = maj.x - c.x;
        const dy = maj.y - c.y;
        const rx = Math.hypot(dx, dy);
        const ry = rx * (entity.axisRatio ?? 1);
        const rotation = Math.atan2(dy, dx);
        const sa = entity.startAngle ?? 0;
        const ea = entity.endAngle ?? Math.PI * 2;
        const maxR = Math.max(rx, ry);
        layerInfo.entityCount++;
        primitives.push({
          kind: 'ellipse',
          layer: layerName,
          color,
          isDefaultColor: isDefault,
          cx: c.x,
          cy: c.y,
          rx,
          ry,
          rotation,
          startAngle: sa,
          endAngle: ea,
          minX: c.x - maxR,
          minY: c.y - maxR,
          maxX: c.x + maxR,
          maxY: c.y + maxR,
        });
        break;
      }

      case 'SOLID':
      case 'TRACE':
      case '3DFACE': {
        const rawCorners = [entity.corner1, entity.corner2, entity.corner4 || entity.corner3, entity.corner3].filter(Boolean);
        if (rawCorners.length < 3) return;
        const pts = rawCorners.map((pt) => xformPt(mat, pt.x, pt.y)).filter(isFinitePt);
        if (pts.length < 3) return;
        const bbox = computePointsBBox(pts);
        layerInfo.entityCount++;
        primitives.push({
          kind: 'solid',
          layer: layerName,
          color,
          isDefaultColor: isDefault,
          points: pts,
          ...bbox,
        });
        break;
      }

      case 'HATCH': {
        const paths = entity.boundaryPaths;
        if (!Array.isArray(paths)) return;
        for (const bp of paths) {
          if (Array.isArray(bp.vertices) && bp.vertices.length >= 2) {
            const pts: Point2D[] = [];
            for (let i = 0; i < bp.vertices.length; i++) {
              const p = xformPt(mat, bp.vertices[i].x, bp.vertices[i].y);
              if (!isFinitePt(p)) continue;
              if (i === 0) pts.push(p);
              else tessellateBulgeSegment(pts[pts.length - 1], p, bp.vertices[i - 1].bulge || 0, pts);
            }
            if (pts.length >= 3) {
              const bbox = computePointsBBox(pts);
              layerInfo.entityCount++;
              primitives.push({
                kind: 'polyline',
                layer: layerName,
                color,
                isDefaultColor: isDefault,
                points: pts,
                closed: true,
                ...bbox,
              });
            }
          } else if (Array.isArray(bp.edges)) {
            for (const edge of bp.edges) {
              if (edge.start && edge.end) {
                const p1 = xformPt(mat, edge.start.x, edge.start.y);
                const p2 = xformPt(mat, edge.end.x, edge.end.y);
                if (isFinitePt(p1) && isFinitePt(p2)) {
                  layerInfo.entityCount++;
                  primitives.push({
                    kind: 'line',
                    layer: layerName,
                    color,
                    isDefaultColor: isDefault,
                    x1: p1.x,
                    y1: p1.y,
                    x2: p2.x,
                    y2: p2.y,
                    minX: Math.min(p1.x, p2.x),
                    minY: Math.min(p1.y, p2.y),
                    maxX: Math.max(p1.x, p2.x),
                    maxY: Math.max(p1.y, p2.y),
                  });
                }
              }
            }
          }
        }
        break;
      }

      case 'SPLINE': {
        const ptsRaw = entity.fitPoints?.length >= 2 ? entity.fitPoints : entity.controlPoints;
        if (!Array.isArray(ptsRaw) || ptsRaw.length < 2) return;
        const pts = ptsRaw.map((p: Point2D) => xformPt(mat, p.x, p.y)).filter(isFinitePt);
        if (pts.length < 2) return;
        const bbox = computePointsBBox(pts);
        layerInfo.entityCount++;
        primitives.push({
          kind: 'polyline',
          layer: layerName,
          color,
          isDefaultColor: isDefault,
          points: pts,
          closed: Boolean((entity.flag ?? 0) & 1),
          ...bbox,
        });
        break;
      }

      case 'TEXT': {
        const useEnd =
          ((entity.halign ?? 0) !== 0 || (entity.valign ?? 0) !== 0) &&
          entity.endPoint &&
          (entity.endPoint.x !== 0 || entity.endPoint.y !== 0);
        const pt = useEnd ? entity.endPoint : entity.startPoint || entity.endPoint;
        if (!pt || !entity.text) return;
        const p = xformPt(mat, pt.x, pt.y);
        if (!isFinitePt(p)) return;
        const scale = Math.hypot(mat.a, mat.b) || 1;
        const { text, heightScale } = cleanMText(String(entity.text));
        if (!text) return;
        const h = (entity.textHeight || 2.5) * scale * heightScale;
        const rot = (entity.rotation || 0) + Math.atan2(mat.b, mat.a);
        layerInfo.entityCount++;
        primitives.push({
          kind: 'text',
          layer: layerName,
          color,
          isDefaultColor: isDefault,
          x: p.x,
          y: p.y,
          text,
          height: h,
          rotation: rot,
          align: entity.halign === 1 || entity.halign === 4 ? 'center' : entity.halign === 2 ? 'right' : 'left',
          minX: p.x - h * text.length * 0.6,
          minY: p.y - h,
          maxX: p.x + h * text.length * 0.6,
          maxY: p.y + h,
        });
        break;
      }

      case 'MTEXT': {
        const pt = entity.insertionPoint;
        if (!pt || !entity.text) return;
        const p = xformPt(mat, pt.x, pt.y);
        if (!isFinitePt(p)) return;
        const scale = Math.hypot(mat.a, mat.b) || 1;
        const { text, heightScale } = cleanMText(String(entity.text));
        if (!text) return;
        const h = (entity.textHeight || 2.5) * scale * heightScale;
        const rot = (entity.rotation || 0) + Math.atan2(mat.b, mat.a);
        const ap = entity.attachmentPoint ?? 1;
        const align = ap === 2 || ap === 5 || ap === 8 ? 'center' : ap === 3 || ap === 6 || ap === 9 ? 'right' : 'left';
        layerInfo.entityCount++;
        primitives.push({
          kind: 'text',
          layer: layerName,
          color,
          isDefaultColor: isDefault,
          x: p.x,
          y: p.y,
          text,
          height: h,
          rotation: rot,
          align,
          minX: p.x - h * text.length * 0.6,
          minY: p.y - h,
          maxX: p.x + h * text.length * 0.6,
          maxY: p.y + h,
        });
        break;
      }

      case 'INSERT': {
        if (depth > 8 || !entity.name) return;
        const block = blockMap.get(entity.name);
        if (!block || !Array.isArray(block.entities)) return;
        const ip = entity.insertionPoint || { x: 0, y: 0 };
        const bp = block.basePoint || { x: 0, y: 0 };
        const sx = entity.xScale || 1;
        const sy = entity.yScale || 1;
        const rot = entity.rotation || 0;
        const cols = Math.max(1, entity.columnCount || 1);
        const rows = Math.max(1, entity.rowCount || 1);
        const colSp = entity.columnSpacing || 0;
        const rowSp = entity.rowSpacing || 0;

        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const ox = c * colSp;
            const oy = r * rowSp;
            const localMat = makeInsertMat(
              ip.x + ox * Math.cos(rot) - oy * Math.sin(rot),
              ip.y + ox * Math.sin(rot) + oy * Math.cos(rot),
              sx,
              sy,
              rot,
              bp.x,
              bp.y
            );
            const combined = mulMat(mat, localMat);
            for (const sub of block.entities) {
              processEntity(sub, combined, layerName, color, isDefault, depth + 1);
            }
          }
        }
        break;
      }

      case 'DIMENSION': {
        if (depth > 6 || !entity.name) return;
        const block = blockMap.get(entity.name);
        if (!block || !Array.isArray(block.entities)) return;
        for (const sub of block.entities) {
          processEntity(sub, mat, layerName, color, isDefault, depth + 1);
        }
        break;
      }
    }
  }

  const rootEntities = db?.entities ?? [];
  for (let i = 0; i < rootEntities.length; i++) {
    processEntity(rootEntities[i], IDENTITY, rootEntities[i]?.layer || '0', '#e2e8f0', true, 0);
  }

  // 3. Compute overall bounds (ignoring texts with huge fallback boxes, using geometric bounds)
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < primitives.length; i++) {
    const p = primitives[i];
    if (p.kind === 'text') continue;
    if (p.minX < minX) minX = p.minX;
    if (p.minY < minY) minY = p.minY;
    if (p.maxX > maxX) maxX = p.maxX;
    if (p.maxY > maxY) maxY = p.maxY;
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 100;
    maxY = 100;
  }
  const bounds: BBox = { minX, minY, maxX, maxY };

  // 4. Build spatial hash index for instant OSNAP
  const snapIndex = buildSnapIndex(primitives, bounds);

  const layers = Array.from(layerMap.values()).sort((a, b) => b.entityCount - a.entityCount);
  const insunits = db?.header?.INSUNITS ?? 6;

  return {
    fileName,
    primitives,
    layers,
    bounds,
    insunits,
    detectedUnit: insunitsToUnitType(insunits),
    entityStats,
    snapIndex,
  };
}

function buildSnapIndex(primitives: CadPrimitive[], bounds: BBox): SnapIndex {
  const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY, 1);
  const cellSize = span / 120; // ~120x120 grid
  const buckets = new Map<string, number[]>();

  const addToCell = (gx: number, gy: number, idx: number) => {
    const key = `${gx},${gy}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(idx);
  };

  for (let i = 0; i < primitives.length; i++) {
    const p = primitives[i];
    if (p.kind === 'text' || p.kind === 'solid') continue;
    const gx0 = Math.floor((p.minX - bounds.minX) / cellSize);
    const gy0 = Math.floor((p.minY - bounds.minY) / cellSize);
    const gx1 = Math.floor((p.maxX - bounds.minX) / cellSize);
    const gy1 = Math.floor((p.maxY - bounds.minY) / cellSize);
    // Skip giant entities that span > 400 cells in index (or cap)
    if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 400) {
      // Still index endpoints for lines
      if (p.kind === 'line') {
        addToCell(Math.floor((p.x1 - bounds.minX) / cellSize), Math.floor((p.y1 - bounds.minY) / cellSize), i);
        addToCell(Math.floor((p.x2 - bounds.minX) / cellSize), Math.floor((p.y2 - bounds.minY) / cellSize), i);
      }
      continue;
    }
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        addToCell(gx, gy, i);
      }
    }
  }

  return {
    cellSize,
    originX: bounds.minX,
    originY: bounds.minY,
    buckets,
    primitives,
  };
}

function closestPointOnSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): Point2D {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { x: x1, y: y1 };
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return { x: x1 + t * dx, y: y1 + t * dy };
}

export function findSnapPoint(
  snapIndex: SnapIndex,
  visibleLayers: Set<string>,
  worldPos: Point2D,
  worldTol: number,
  config: SnapConfig
): SnapPoint | null {
  if (!config.enabled) return null;

  const { cellSize, originX, originY, buckets, primitives } = snapIndex;
  const gx = Math.floor((worldPos.x - originX) / cellSize);
  const gy = Math.floor((worldPos.y - originY) / cellSize);
  const searchRadius = Math.min(3, Math.ceil(worldTol / cellSize));

  const seen = new Set<number>();
  let bestExact: SnapPoint | null = null;
  let bestExactDist = worldTol;
  let bestNearest: SnapPoint | null = null;
  let bestNearestDist = worldTol;

  const considerExact = (x: number, y: number, type: SnapPoint['type']) => {
    const d = Math.hypot(x - worldPos.x, y - worldPos.y);
    if (d < bestExactDist) {
      bestExactDist = d;
      bestExact = { x, y, type };
    }
  };

  const considerNearest = (x: number, y: number) => {
    const d = Math.hypot(x - worldPos.x, y - worldPos.y);
    if (d < bestNearestDist) {
      bestNearestDist = d;
      bestNearest = { x, y, type: 'nearest' };
    }
  };

  for (let dx = -searchRadius; dx <= searchRadius; dx++) {
    for (let dy = -searchRadius; dy <= searchRadius; dy++) {
      const arr = buckets.get(`${gx + dx},${gy + dy}`);
      if (!arr) continue;
      for (let k = 0; k < arr.length; k++) {
        const idx = arr[k];
        if (seen.has(idx)) continue;
        seen.add(idx);
        const p = primitives[idx];
        if (!visibleLayers.has(p.layer)) continue;

        if (p.kind === 'line') {
          if (config.endpoint) {
            considerExact(p.x1, p.y1, 'endpoint');
            considerExact(p.x2, p.y2, 'endpoint');
          }
          if (config.midpoint) {
            considerExact((p.x1 + p.x2) * 0.5, (p.y1 + p.y2) * 0.5, 'midpoint');
          }
          if (config.nearest) {
            const np = closestPointOnSegment(worldPos.x, worldPos.y, p.x1, p.y1, p.x2, p.y2);
            considerNearest(np.x, np.y);
          }
        } else if (p.kind === 'polyline') {
          const pts = p.points;
          for (let i = 0; i < pts.length; i++) {
            if (config.endpoint) {
              considerExact(pts[i].x, pts[i].y, 'endpoint');
            }
            const nextIdx = i + 1 < pts.length ? i + 1 : p.closed ? 0 : -1;
            if (nextIdx >= 0) {
              const a = pts[i];
              const b = pts[nextIdx];
              if (config.midpoint) {
                considerExact((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, 'midpoint');
              }
              if (config.nearest) {
                const np = closestPointOnSegment(worldPos.x, worldPos.y, a.x, a.y, b.x, b.y);
                considerNearest(np.x, np.y);
              }
            }
          }
        } else if (p.kind === 'circle') {
          if (config.center) {
            considerExact(p.cx, p.cy, 'center');
          }
          if (config.nearest) {
            const ang = Math.atan2(worldPos.y - p.cy, worldPos.x - p.cx);
            considerNearest(p.cx + p.r * Math.cos(ang), p.cy + p.r * Math.sin(ang));
          }
        } else if (p.kind === 'arc') {
          if (config.center) {
            considerExact(p.cx, p.cy, 'center');
          }
          if (config.endpoint) {
            considerExact(p.cx + p.r * Math.cos(p.startAngle), p.cy + p.r * Math.sin(p.startAngle), 'endpoint');
            considerExact(p.cx + p.r * Math.cos(p.endAngle), p.cy + p.r * Math.sin(p.endAngle), 'endpoint');
          }
        } else if (p.kind === 'ellipse') {
          if (config.center) {
            considerExact(p.cx, p.cy, 'center');
          }
        }
      }
    }
  }

  return bestExact ?? bestNearest;
}
