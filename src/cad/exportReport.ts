import { jsPDF } from 'jspdf';
import type {
  Camera,
  Measurement,
  ParsedCadModel,
  Point2D,
  UnitType,
} from '../types/cad';
import { renderBaseCad, renderOverlayCanvas } from './cadRenderer';
import {
  computeGroupDerivedMetrics,
  convertArea,
  dist2D,
  formatArea,
  formatLength,
  formatNumber,
} from './measureUtils';

function getMeasurementPoints(m: Measurement): Point2D[] {
  if (m.kind === 'distance' || m.kind === 'cutout') return [m.p1, m.p2];
  if (m.kind === 'area') return m.points;
  return [m.p1, m.vertex, m.p2];
}

interface IndexedMeasurement {
  m: Measurement;
  index: number;
}

function measurementsSharePoint(a: Measurement, b: Measurement, tol: number): boolean {
  const ptsA = getMeasurementPoints(a);
  const ptsB = getMeasurementPoints(b);
  for (const pa of ptsA) {
    for (const pb of ptsB) {
      if (dist2D(pa, pb) <= tol) {
        return true;
      }
    }
  }
  return false;
}

function measurementsShareGroup(a: Measurement, b: Measurement): boolean {
  const ga = a.group?.trim().toLowerCase();
  const gb = b.group?.trim().toLowerCase();
  return Boolean(ga && gb && ga === gb);
}

function groupLinkedMeasurements(
  measurements: Measurement[],
  tol: number
): IndexedMeasurement[][] {
  const n = measurements.length;
  const visited = new Array<boolean>(n).fill(false);
  const groups: IndexedMeasurement[][] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = true;
    const group: IndexedMeasurement[] = [];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      group.push({ m: measurements[curr], index: curr + 1 });
      for (let j = 0; j < n; j++) {
        if (
          !visited[j] &&
          (measurementsShareGroup(measurements[curr], measurements[j]) ||
            measurementsSharePoint(measurements[curr], measurements[j], tol))
        ) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }

    group.sort((a, b) => a.index - b.index);
    groups.push(group);
  }

  return groups;
}

function getBBoxSpan(items: IndexedMeasurement[]): number {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { m } of items) {
    for (const p of getMeasurementPoints(m)) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return Math.max(maxX - minX, maxY - minY, 1e-3);
}

function splitSpatialClusters(group: IndexedMeasurement[], shareTol: number): IndexedMeasurement[][] {
  if (group.length <= 1) return [group];
  let maxItemSpan = 1;
  for (const item of group) {
    maxItemSpan = Math.max(maxItemSpan, getBBoxSpan([item]));
  }
  const proximityTol = Math.max(shareTol, maxItemSpan * 2.5);

  const visited = new Array<boolean>(group.length).fill(false);
  const clusters: IndexedMeasurement[][] = [];

  for (let i = 0; i < group.length; i++) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = true;
    const cluster: IndexedMeasurement[] = [];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      cluster.push(group[curr]);
      for (let j = 0; j < group.length; j++) {
        if (!visited[j] && measurementsSharePoint(group[curr].m, group[j].m, proximityTol)) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }
    cluster.sort((a, b) => a.index - b.index);
    clusters.push(cluster);
  }
  return clusters;
}

export function renderGroupThumbnail(
  group: IndexedMeasurement[],
  model: ParsedCadModel | null,
  visibleLayers: Set<string>,
  darkMode: boolean,
  drawingUnit: UnitType,
  displayUnit: UnitType,
  calibrationFactor: number,
  width = 440,
  height = 280
): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const { m } of group) {
    for (const p of getMeasurementPoints(m)) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  const spanX = Math.max(maxX - minX, 1e-3);
  const spanY = Math.max(maxY - minY, 1e-3);
  const maxSpan = Math.max(spanX, spanY);
  const padW = Math.max(spanX, maxSpan * 0.35);
  const padH = Math.max(spanY, maxSpan * 0.35);

  const thumbCam: Camera = {
    x: (minX + maxX) * 0.5,
    y: (minY + maxY) * 0.5,
    zoom: Math.min((width * 0.6) / padW, (height * 0.6) / padH),
  };

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  renderBaseCad(ctx, width, height, {
    model,
    camera: thumbCam,
    visibleLayers,
    darkMode,
    showGrid: false,
    isInteracting: false,
  });

  const labeledMeasurements: Measurement[] = group.map(({ m, index }) => {
    const roleTag = m.role && m.role !== 'none' ? `[${m.role}] ` : '';
    const baseTag = m.label?.trim() ? m.label.trim() : `#${index}`;
    return {
      ...m,
      label: `${roleTag}${baseTag}`,
    };
  });

  renderOverlayCanvas(ctx, width, height, {
    camera: thumbCam,
    measurements: labeledMeasurements,
    selectedMeasurementId: null,
    activeTool: 'pan',
    draftPoints: [],
    cursorWorld: null,
    snapPoint: null,
    drawingUnit,
    displayUnit,
    calibrationFactor,
    skipClear: true,
  });

  return canvas.toDataURL('image/png');
}

export function exportMeasurementReportPdf(opts: {
  measurements: Measurement[];
  model: ParsedCadModel | null;
  visibleLayers: Set<string>;
  darkMode: boolean;
  drawingUnit: UnitType;
  displayUnit: UnitType;
  calibrationFactor: number;
}): void {
  const {
    measurements,
    model,
    visibleLayers,
    darkMode,
    drawingUnit,
    displayUnit,
    calibrationFactor,
  } = opts;
  if (measurements.length === 0) return;

  const span = model
    ? Math.max(model.bounds.maxX - model.bounds.minX, model.bounds.maxY - model.bounds.minY, 1)
    : 100;
  const shareTol = Math.max(0.01, span * 1e-4);
  const groups = groupLinkedMeasurements(measurements, shareTol);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 12;
  const contentW = pageW - margin * 2;
  const fileName = model?.fileName || 'CAD Drawing';

  // Report Header
  let y = margin;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(15, 23, 42);
  doc.text('CAD Measurement Report', margin, y + 5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  const scaleStr = calibrationFactor === 1 ? '1:1' : `x${calibrationFactor.toFixed(4)}`;
  doc.text(
    `File: ${fileName}  |  Unit: ${displayUnit}  |  Scale: ${scaleStr}  |  ${new Date().toLocaleString()}`,
    margin,
    y + 11
  );
  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y + 14, pageW - margin, y + 14);
  y += 19;

  for (const group of groups) {
    const groupName = group.find((g) => g.m.group?.trim())?.m.group?.trim();
    const clusters = splitSpatialClusters(group, shareTol);
    const derived = computeGroupDerivedMetrics(group.map((g) => g.m));

    const headerH = groupName ? 7 : 0;
    const thumbCols = Math.min(2, clusters.length);
    const thumbGap = 3;
    const thumbW = thumbCols === 1 ? Math.min(115, contentW - 8) : (contentW - 8 - thumbGap) / 2;
    const thumbH = thumbW * (280 / 440);
    const thumbRows = Math.ceil(clusters.length / 2);
    const thumbsBlockH = thumbRows * thumbH + Math.max(0, thumbRows - 1) * thumbGap + 6;
    const itemsH = Math.ceil(group.length / 2) * 10 + 4;
    const derivedH =
      derived.wallQuantity !== undefined || derived.cutoutQuantity > 0 ? 9 : 0;
    const cardH = headerH + thumbsBlockH + itemsH + derivedH + 4;

    if (y + cardH > pageH - margin) {
      doc.addPage();
      y = margin;
    }

    // Card outer border
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin, y, contentW, cardH, 2, 2, 'FD');

    let curY = y;
    if (groupName) {
      doc.setFillColor(15, 23, 42);
      doc.rect(margin, curY, contentW, headerH, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(56, 189, 248);
      doc.text(`Group: ${groupName}`, margin + 4, curY + 4.8);
      curY += headerH;
    }

    // Thumbnails
    const innerX = margin + 4;
    curY += 3;
    clusters.forEach((cluster, cIdx) => {
      const col = cIdx % 2;
      const row = Math.floor(cIdx / 2);
      const tx = innerX + col * (thumbW + thumbGap);
      const ty = curY + row * (thumbH + thumbGap);
      const url = renderGroupThumbnail(
        cluster,
        model,
        visibleLayers,
        darkMode,
        drawingUnit,
        displayUnit,
        calibrationFactor,
        440,
        280
      );
      if (url) {
        doc.addImage(url, 'PNG', tx, ty, thumbW, thumbH);
      }
    });
    curY += thumbRows * thumbH + Math.max(0, thumbRows - 1) * thumbGap + 4;

    // Measurement values (2-column layout inside card)
    const colW = (contentW - 8) / 2;
    group.forEach(({ m, index }, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const ix = innerX + col * colW;
      const iy = curY + row * 10;

      const rolePrefix = m.role && m.role !== 'none' ? `[${m.role}] ` : '';
      const title = m.label?.trim()
        ? `#${index} ${rolePrefix}${m.label.trim()}`
        : `#${index} ${rolePrefix}${m.kind.toUpperCase()}`;

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(100, 116, 139);
      doc.text(title, ix, iy + 3);

      doc.setFont('courier', 'bold');
      doc.setFontSize(9.5);
      if (m.kind === 'distance') {
        doc.setTextColor(2, 132, 199);
        doc.text(formatLength(m.rawLength, drawingUnit, displayUnit, calibrationFactor), ix, iy + 7.5);
      } else if (m.kind === 'cutout') {
        doc.setTextColor(217, 119, 6);
        doc.text(
          `-${formatArea(m.rawLength * m.rawHeight, drawingUnit, displayUnit, calibrationFactor)} (${formatLength(
            m.rawLength,
            drawingUnit,
            displayUnit,
            calibrationFactor
          )} x ${formatLength(m.rawHeight, drawingUnit, displayUnit, calibrationFactor)})`,
          ix,
          iy + 7.5
        );
      } else if (m.kind === 'area') {
        doc.setTextColor(5, 150, 105);
        doc.text(
          `${formatArea(m.rawArea, drawingUnit, displayUnit, calibrationFactor)} (P: ${formatLength(
            m.rawPerimeter,
            drawingUnit,
            displayUnit,
            calibrationFactor
          )})`,
          ix,
          iy + 7.5
        );
      } else {
        doc.setTextColor(219, 39, 119);
        doc.text(`${m.angleDeg.toFixed(2)} deg`, ix, iy + 7.5);
      }
    });
    curY += Math.ceil(group.length / 2) * 10 + 2;

    // Derived Wall Quantity (Gross - Cutouts = Net)
    if (derived.wallQuantity !== undefined) {
      const grossM2 = convertArea(derived.wallQuantity, drawingUnit, 'm', calibrationFactor);
      const cutM2 = convertArea(derived.cutoutQuantity, drawingUnit, 'm', calibrationFactor);
      const netM2 = grossM2 - cutM2;
      const netSft = netM2 * 10.76;
      doc.setFillColor(241, 245, 249);
      doc.rect(margin + 0.3, curY, contentW - 0.6, derivedH, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      const summaryLine =
        cutM2 > 0
          ? `Gross: ${formatNumber(grossM2)} m2  |  Cutouts: -${formatNumber(cutM2)} m2  |  Net Wall Qty: ${formatNumber(netM2)} m2 (${formatNumber(netSft)} SFT)`
          : `Wall Quantity (L x H): ${formatNumber(grossM2)} m2 (${formatNumber(grossM2 * 10.76)} SFT)`;
      doc.text(summaryLine, margin + 4, curY + 6);
    } else if (derived.cutoutQuantity > 0) {
      const cutM2 = convertArea(derived.cutoutQuantity, drawingUnit, 'm', calibrationFactor);
      doc.setFillColor(255, 247, 237);
      doc.rect(margin + 0.3, curY, contentW - 0.6, derivedH, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(180, 83, 9);
      doc.text(
        `Cutouts Total: -${formatNumber(cutM2)} m2 (-${formatNumber(cutM2 * 10.76)} SFT)`,
        margin + 4,
        curY + 6
      );
    }

    y += cardH + 5;
  }

  doc.save(`${fileName.replace(/\.[^.]+$/, '')}-report.pdf`);
}
