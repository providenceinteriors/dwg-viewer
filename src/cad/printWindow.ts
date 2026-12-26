import { jsPDF } from 'jspdf';
import type {
  BBox,
  Camera,
  Measurement,
  ParsedCadModel,
  UnitType,
} from '../types/cad';
import { renderBaseCad, renderOverlayCanvas } from './cadRenderer';

export function renderPrintWindowDataUrl(opts: {
  bounds: BBox;
  model: ParsedCadModel | null;
  visibleLayers: Set<string>;
  darkMode: boolean;
  includeMeasurements: boolean;
  measurements: Measurement[];
  drawingUnit: UnitType;
  displayUnit: UnitType;
  calibrationFactor: number;
  maxPx?: number;
}): { dataUrl: string; width: number; height: number } {
  const {
    bounds,
    model,
    visibleLayers,
    darkMode,
    includeMeasurements,
    measurements,
    drawingUnit,
    displayUnit,
    calibrationFactor,
    maxPx = 4000,
  } = opts;

  const spanX = Math.max(1e-4, bounds.maxX - bounds.minX);
  const spanY = Math.max(1e-4, bounds.maxY - bounds.minY);
  const aspect = spanX / spanY;

  let width: number;
  let height: number;
  if (aspect >= 1) {
    width = maxPx;
    height = Math.max(200, Math.round(maxPx / aspect));
  } else {
    height = maxPx;
    width = Math.max(200, Math.round(maxPx * aspect));
  }

  const cam: Camera = {
    x: (bounds.minX + bounds.maxX) * 0.5,
    y: (bounds.minY + bounds.maxY) * 0.5,
    zoom: Math.min(width / spanX, height / spanY),
  };

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { dataUrl: '', width, height };

  renderBaseCad(ctx, width, height, {
    model,
    camera: cam,
    visibleLayers,
    darkMode,
    showGrid: false,
    isInteracting: false,
    lineWidth: maxPx >= 3000 ? 1.5 : 1,
  });

  if (includeMeasurements && measurements.length > 0) {
    renderOverlayCanvas(ctx, width, height, {
      camera: cam,
      measurements,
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
  }

  return { dataUrl: canvas.toDataURL('image/png'), width, height };
}

export function triggerBrowserPrint(dataUrl: string, title: string, orientation: 'landscape' | 'portrait'): void {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    document.body.removeChild(iframe);
    return;
  }

  doc.open();
  doc.write(`<!doctype html>
<html>
<head>
<title>${title}</title>
<style>
  @page { size: A4 ${orientation}; margin: 10mm; }
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; background: #fff; }
  img { max-width: 100%; max-height: 100%; object-fit: contain; }
</style>
</head>
<body>
  <img src="${dataUrl}" onload="setTimeout(() => { window.focus(); window.print(); }, 100);" />
</body>
</html>`);
  doc.close();

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    }, 1000);
  };
  iframe.contentWindow.onafterprint = cleanup;
}

export function downloadWindowAsPdf(
  dataUrl: string,
  imgW: number,
  imgH: number,
  fileName: string,
  orientation: 'landscape' | 'portrait'
): void {
  const doc = new jsPDF({ orientation, unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 10;
  const maxW = pageW - margin * 2;
  const maxH = pageH - margin * 2;

  const scale = Math.min(maxW / imgW, maxH / imgH);
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const x = (pageW - drawW) * 0.5;
  const y = (pageH - drawH) * 0.5;

  doc.addImage(dataUrl, 'PNG', x, y, drawW, drawH);
  doc.save(`${fileName.replace(/\.[^.]+$/, '')}-window.pdf`);
}
