import type { Measurement, Point2D, UnitType } from '../types/cad';

/** Meters per 1 unit of each UnitType */
const UNIT_TO_METERS: Record<UnitType, number> = {
  mm: 0.001,
  cm: 0.01,
  m: 1.0,
  in: 0.0254,
  ft: 0.3048,
};

/** Map DWG header $INSUNITS code to our UnitType */
export function insunitsToUnitType(insunits: number | undefined): UnitType {
  switch (insunits) {
    case 1:
      return 'in';
    case 2:
      return 'ft';
    case 4:
      return 'mm';
    case 5:
      return 'cm';
    case 6:
      return 'm';
    default:
      return 'm';
  }
}

export function getUnitLabel(unit: UnitType): string {
  return unit;
}

/**
 * Convert a raw length in drawing units to the target display unit,
 * applying `calibrationFactor` (which defaults to 1.0).
 */
export function convertLength(
  rawLength: number,
  drawingUnit: UnitType,
  displayUnit: UnitType,
  calibrationFactor: number
): number {
  const inMeters = rawLength * calibrationFactor * UNIT_TO_METERS[drawingUnit];
  return inMeters / UNIT_TO_METERS[displayUnit];
}

export function displayLengthToRaw(
  displayLength: number,
  drawingUnit: UnitType,
  displayUnit: UnitType,
  calibrationFactor: number
): number {
  const inMeters = displayLength * UNIT_TO_METERS[displayUnit];
  return inMeters / (calibrationFactor * UNIT_TO_METERS[drawingUnit]);
}

export function convertArea(
  rawArea: number,
  drawingUnit: UnitType,
  displayUnit: UnitType,
  calibrationFactor: number
): number {
  const linearScale = (calibrationFactor * UNIT_TO_METERS[drawingUnit]) / UNIT_TO_METERS[displayUnit];
  return rawArea * linearScale * linearScale;
}

export function formatNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  if (abs >= 1000) return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (abs >= 10) return value.toFixed(2);
  if (abs >= 0.1) return value.toFixed(3);
  return value.toFixed(4);
}

export function formatLength(
  rawLength: number,
  drawingUnit: UnitType,
  displayUnit: UnitType,
  calibrationFactor: number
): string {
  const val = convertLength(rawLength, drawingUnit, displayUnit, calibrationFactor);
  return `${formatNumber(val)} ${displayUnit}`;
}

export function formatArea(
  rawArea: number,
  drawingUnit: UnitType,
  displayUnit: UnitType,
  calibrationFactor: number
): string {
  const val = convertArea(rawArea, drawingUnit, displayUnit, calibrationFactor);
  return `${formatNumber(val)} ${displayUnit}²`;
}

export function formatVolume(
  rawVolume: number,
  drawingUnit: UnitType,
  displayUnit: UnitType,
  calibrationFactor: number
): string {
  const linearScale = (calibrationFactor * UNIT_TO_METERS[drawingUnit]) / UNIT_TO_METERS[displayUnit];
  const val = rawVolume * linearScale * linearScale * linearScale;
  return `${formatNumber(val)} ${displayUnit}³`;
}

export interface GroupDerivedMetrics {
  length?: number;
  height?: number;
  wallQuantity?: number;
  cutoutQuantity: number;
  netWallQuantity?: number;
}

/** Compute Gross Wall Quantity (L × H), Cutouts sum, and Net Wall Quantity for a linked group. */
export function computeGroupDerivedMetrics(items: Measurement[]): GroupDerivedMetrics {
  let L: number | undefined;
  let H: number | undefined;
  let cutoutQuantity = 0;

  for (const m of items) {
    if (m.kind === 'distance') {
      if (m.role === 'L') L = (L ?? 0) + m.rawLength;
      else if (m.role === 'H') H = (H ?? 0) + m.rawLength;
    } else if (m.kind === 'cutout') {
      cutoutQuantity += m.rawLength * m.rawHeight;
    }
  }

  const out: GroupDerivedMetrics = { length: L, height: H, cutoutQuantity };
  if (L !== undefined && H !== undefined) {
    out.wallQuantity = L * H;
    out.netWallQuantity = out.wallQuantity - cutoutQuantity;
  }
  return out;
}

export function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Shoelace formula for polygon area + perimeter */
export function calculatePolygonAreaAndPerimeter(points: Point2D[]): {
  area: number;
  perimeter: number;
} {
  if (points.length < 2) return { area: 0, perimeter: 0 };
  let sum = 0;
  let perimeter = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const curr = points[i];
    const next = points[(i + 1) % n];
    sum += curr.x * next.y - next.x * curr.y;
    if (i < n - 1 || n > 2) {
      perimeter += dist2D(curr, next);
    }
  }
  return { area: Math.abs(sum) * 0.5, perimeter };
}

/** Angle in degrees [0, 180] between rays (vertex->p1) and (vertex->p2) */
export function calculateAngleDeg(p1: Point2D, vertex: Point2D, p2: Point2D): number {
  const v1x = p1.x - vertex.x;
  const v1y = p1.y - vertex.y;
  const v2x = p2.x - vertex.x;
  const v2y = p2.y - vertex.y;
  const len1 = Math.hypot(v1x, v1y);
  const len2 = Math.hypot(v2x, v2y);
  if (len1 < 1e-12 || len2 < 1e-12) return 0;
  const dot = (v1x * v2x + v1y * v2y) / (len1 * len2);
  const clamped = Math.max(-1, Math.min(1, dot));
  return (Math.acos(clamped) * 180) / Math.PI;
}
