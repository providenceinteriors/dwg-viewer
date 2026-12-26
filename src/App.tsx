import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  DoorOpen,
  Download,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  Grid,
  Hand,
  Layers,
  Loader2,
  Magnet,
  Maximize2,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Pentagon,
  Printer,
  Ruler,
  Scale,
  Search,
  Sparkles,
  Sun,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { buildCadModel, findSnapPoint } from './cad/cadEngine';
import { renderBaseCad, renderOverlayCanvas, screenToWorld } from './cad/cadRenderer';
import { exportMeasurementReportPdf } from './cad/exportReport';
import {
  calculateAngleDeg,
  calculatePolygonAreaAndPerimeter,
  computeGroupDerivedMetrics,
  convertArea,
  convertLength,
  displayLengthToRaw,
  dist2D,
  formatArea,
  formatLength,
  formatNumber,
} from './cad/measureUtils';
import {
  downloadWindowAsPdf,
  renderPrintWindowDataUrl,
  triggerBrowserPrint,
} from './cad/printWindow';
import type {
  BBox,
  Camera,
  DimensionRole,
  LayerInfo,
  MeasureTool,
  Measurement,
  ParsedCadModel,
  Point2D,
  SnapConfig,
  SnapPoint,
  UnitType,
} from './types/cad';
import type { ParseWorkerError, ParseWorkerResponse } from './workers/dwgParser.worker';

const UNITS: UnitType[] = ['mm', 'cm', 'm', 'in', 'ft'];

export function App() {
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const interactTimerRef = useRef<number | null>(null);

  const [model, setModel] = useState<ParsedCadModel | null>(null);
  const [layers, setLayers] = useState<LayerInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [isInteracting, setIsInteracting] = useState(false);
  const [darkMode, setDarkMode] = useState(true);
  const [showGrid, setShowGrid] = useState(true);

  const [activeTool, setActiveTool] = useState<MeasureTool>('pan');
  const [draftPoints, setDraftPoints] = useState<Point2D[]>([]);
  const [cursorWorld, setCursorWorld] = useState<Point2D | null>(null);
  const [snapPoint, setSnapPoint] = useState<SnapPoint | null>(null);

  const [snapConfig, setSnapConfig] = useState<SnapConfig>({
    enabled: true,
    endpoint: true,
    midpoint: true,
    center: true,
    nearest: true,
  });

  const [drawingUnit, setDrawingUnit] = useState<UnitType>('m');
  const [displayUnit, setDisplayUnit] = useState<UnitType>('m');
  const [calibrationFactor, setCalibrationFactor] = useState<number>(1);
  const [calibrateRawDist, setCalibrateRawDist] = useState<number | null>(null);
  const [calibrateInput, setCalibrateInput] = useState<string>('');

  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [selectedMeasurementId, setSelectedMeasurementId] = useState<string | null>(null);

  const [pendingDistance, setPendingDistance] = useState<{
    p1: Point2D;
    p2: Point2D;
    rawLength: number;
  } | null>(null);
  const [pendingGroup, setPendingGroup] = useState('');
  const [pendingLabel, setPendingLabel] = useState('');
  const [pendingRole, setPendingRole] = useState<'L' | 'H'>('L');
  const [lastGroupName, setLastGroupName] = useState('');

  const [pendingCutout, setPendingCutout] = useState<{
    p1: Point2D;
    p2: Point2D;
    rawLength: number;
  } | null>(null);
  const [cutoutGroup, setCutoutGroup] = useState('');
  const [cutoutLabel, setCutoutLabel] = useState('');
  const [cutoutHeightInput, setCutoutHeightInput] = useState('1.2');

  const [printBounds, setPrintBounds] = useState<BBox | null>(null);
  const [printDarkBg, setPrintDarkBg] = useState(false);
  const [printIncludeMeasures, setPrintIncludeMeasures] = useState(true);
  const [printOrientation, setPrintOrientation] = useState<'landscape' | 'portrait'>('landscape');

  const [showLayersPanel, setShowLayersPanel] = useState(true);
  const [showMeasurePanel, setShowMeasurePanel] = useState(true);
  const [layerSearch, setLayerSearch] = useState('');

  const panRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    camX: number;
    camY: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, camX: 0, camY: 0, moved: false });

  const visibleLayers = useMemo(() => {
    const s = new Set<string>();
    for (const l of layers) {
      if (l.visible) s.add(l.name);
    }
    return s;
  }, [layers]);

  const markInteracting = useCallback(() => {
    setIsInteracting(true);
    if (interactTimerRef.current !== null) {
      window.clearTimeout(interactTimerRef.current);
    }
    interactTimerRef.current = window.setTimeout(() => {
      setIsInteracting(false);
      interactTimerRef.current = null;
    }, 120);
  }, []);

  const zoomBy = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const sx = clientX !== undefined ? clientX - rect.left : rect.width * 0.5;
      const sy = clientY !== undefined ? clientY - rect.top : rect.height * 0.5;

      markInteracting();
      setCamera((c) => {
        const nextZoom = Math.max(1e-5, Math.min(1e6, c.zoom * factor));
        const worldBefore = screenToWorld(sx, sy, c, rect.width, rect.height);
        const nextX = worldBefore.x - (sx - rect.width * 0.5) / nextZoom;
        const nextY = worldBefore.y - (rect.height * 0.5 - sy) / nextZoom;
        return { x: nextX, y: nextY, zoom: nextZoom };
      });
    },
    [markInteracting]
  );

  const fitToScreen = useCallback(
    (targetModel?: ParsedCadModel | null) => {
      const m = targetModel ?? model;
      const container = containerRef.current;
      if (!m || !container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      const bw = Math.max(1e-3, m.bounds.maxX - m.bounds.minX);
      const bh = Math.max(1e-3, m.bounds.maxY - m.bounds.minY);
      const zoom = Math.min((w * 0.88) / bw, (h * 0.88) / bh);
      setCamera({
        x: (m.bounds.minX + m.bounds.maxX) * 0.5,
        y: (m.bounds.minY + m.bounds.maxY) * 0.5,
        zoom: Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
      });
    },
    [model]
  );

  const loadFile = useCallback(
    async (file: File) => {
      setErrorMsg(null);
      const lowerName = file.name.toLowerCase();
      if (!lowerName.endsWith('.dwg') && !lowerName.endsWith('.dxf')) {
        setErrorMsg(`Unsupported file "${file.name}". Please upload a .dwg or .dxf file.`);
        return;
      }
      if (file.size === 0) {
        setErrorMsg(`"${file.name}" is empty (0 bytes).`);
        return;
      }
      const maxBytes = 150 * 1024 * 1024;
      if (file.size > maxBytes) {
        setErrorMsg(
          `"${file.name}" is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Maximum supported size is 150 MB.`
        );
        return;
      }

      setLoading(true);
      setLoadingMsg(`Parsing ${file.name} (${(file.size / (1024 * 1024)).toFixed(1)} MB)...`);

      try {
        const buffer = await file.arrayBuffer();
        if (lowerName.endsWith('.dwg') && buffer.byteLength >= 6) {
          const header = new TextDecoder('ascii').decode(buffer.slice(0, 6));
          if (!header.startsWith('AC')) {
            setErrorMsg(`Invalid DWG file: "${file.name}" does not have a valid AutoCAD DWG header.`);
            setLoading(false);
            return;
          }
        }
        if (workerRef.current) {
          workerRef.current.terminate();
        }
        const worker = new Worker(new URL('./workers/dwgParser.worker.ts', import.meta.url), {
          type: 'module',
        });
        workerRef.current = worker;

        worker.onmessage = (ev: MessageEvent<ParseWorkerResponse | ParseWorkerError>) => {
          const data = ev.data;
          if (!data.ok) {
            setErrorMsg(data.error);
            setLoading(false);
            return;
          }
          setLoadingMsg('Building spatial index & geometry...');
          requestAnimationFrame(() => {
            try {
              const parsed = buildCadModel(data.fileName, data.database);
              setModel(parsed);
              setLayers(parsed.layers);
              setDrawingUnit(parsed.detectedUnit);
              setDisplayUnit(parsed.detectedUnit);
              setCalibrationFactor(1);
              setMeasurements([]);
              setDraftPoints([]);
              setSelectedMeasurementId(null);
              fitToScreen(parsed);
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : String(err));
            } finally {
              setLoading(false);
            }
          });
        };

        worker.onerror = (err) => {
          setErrorMsg(err.message || 'Worker failed while parsing DWG.');
          setLoading(false);
        };

        worker.postMessage({ fileName: file.name, buffer }, [buffer]);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setLoading(false);
      }
    },
    [fitToScreen]
  );

  useEffect(() => {
    const canvas = baseCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rafId = requestAnimationFrame(() => {
      const dpr = window.devicePixelRatio || 1;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      renderBaseCad(ctx, w, h, {
        model,
        camera,
        visibleLayers,
        darkMode,
        showGrid,
        isInteracting,
      });
      ctx.restore();
    });
    return () => cancelAnimationFrame(rafId);
  }, [model, camera, visibleLayers, darkMode, showGrid, isInteracting]);

  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rafId = requestAnimationFrame(() => {
      const dpr = window.devicePixelRatio || 1;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      renderOverlayCanvas(ctx, w, h, {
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
      });
      ctx.restore();
    });
    return () => cancelAnimationFrame(rafId);
  }, [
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
  ]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const obs = new ResizeObserver(() => {
      setCamera((c) => ({ ...c }));
    });
    obs.observe(container);
    return () => obs.disconnect();
  }, []);

  const finishAreaDraft = useCallback(() => {
    if (activeTool !== 'area' || draftPoints.length < 3) return;
    const { area, perimeter } = calculatePolygonAreaAndPerimeter(draftPoints);
    const id = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setMeasurements((prev) => [
      ...prev,
      { id, kind: 'area', points: draftPoints, rawArea: area, rawPerimeter: perimeter },
    ]);
    setSelectedMeasurementId(id);
    setDraftPoints([]);
  }, [activeTool, draftPoints]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        if (draftPoints.length > 0) {
          setDraftPoints([]);
        } else {
          setActiveTool('pan');
        }
      } else if (k === 'enter') {
        finishAreaDraft();
      } else if (k === 'f') {
        fitToScreen();
      } else if (k === '=' || k === '+') {
        zoomBy(1.35);
      } else if (k === '-') {
        zoomBy(1 / 1.35);
      } else if (k === 'd') {
        setActiveTool('distance');
        setDraftPoints([]);
      } else if (k === 'u') {
        setActiveTool('cutout');
        setDraftPoints([]);
      } else if (k === 'a') {
        setActiveTool('area');
        setDraftPoints([]);
      } else if (k === 'g') {
        setActiveTool('angle');
        setDraftPoints([]);
      } else if (k === 'c') {
        setActiveTool('calibrate');
        setDraftPoints([]);
      } else if (k === 'p') {
        setActiveTool('printWindow');
        setDraftPoints([]);
      } else if (k === 'v' || k === ' ') {
        if (k === ' ') e.preventDefault();
        setActiveTool('pan');
        setDraftPoints([]);
      } else if (k === 's') {
        setSnapConfig((s) => ({ ...s, enabled: !s.enabled }));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draftPoints.length, finishAreaDraft, fitToScreen, zoomBy]);

  const getPointerWorld = (clientX: number, clientY: number): { world: Point2D; snapped: SnapPoint | null } => {
    const container = containerRef.current;
    if (!container) return { world: { x: 0, y: 0 }, snapped: null };
    const rect = container.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const world = screenToWorld(sx, sy, camera, rect.width, rect.height);

    let snapped: SnapPoint | null = null;
    if (model && activeTool !== 'pan') {
      const worldTol = 14 / camera.zoom;
      snapped = findSnapPoint(model.snapIndex, visibleLayers, world, worldTol, snapConfig);
    }
    return { world, snapped };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button === 1 || e.button === 2 || (e.button === 0 && activeTool === 'pan')) {
      panRef.current = {
        active: true,
        startX: e.clientX,
        startY: e.clientY,
        camX: camera.x,
        camY: camera.y,
        moved: false,
      };
      return;
    }

    if (e.button !== 0) return;

    const { world, snapped } = getPointerWorld(e.clientX, e.clientY);
    const pt: Point2D = snapped ? { x: snapped.x, y: snapped.y } : world;

    if (activeTool === 'distance') {
      if (draftPoints.length === 0) {
        setDraftPoints([pt]);
      } else {
        const p1 = draftPoints[0];
        const rawLength = dist2D(p1, pt);
        const nextWallNum = measurements.filter((m) => m.kind === 'distance').length + 1;
        setPendingDistance({ p1, p2: pt, rawLength });
        setPendingGroup(lastGroupName);
        setPendingLabel(`Wall ${nextWallNum}`);
        setPendingRole('L');
        setDraftPoints([]);
      }
    } else if (activeTool === 'cutout') {
      if (draftPoints.length === 0) {
        setDraftPoints([pt]);
      } else {
        const p1 = draftPoints[0];
        const rawLength = dist2D(p1, pt);
        const nextCutNum = measurements.filter((m) => m.kind === 'cutout').length + 1;
        setPendingCutout({ p1, p2: pt, rawLength });
        setCutoutGroup(lastGroupName);
        setCutoutLabel(`Window ${nextCutNum}`);
        setCutoutHeightInput(displayUnit === 'mm' ? '1200' : displayUnit === 'ft' ? '4' : '1.2');
        setDraftPoints([]);
      }
    } else if (activeTool === 'area') {
      setDraftPoints((prev) => [...prev, pt]);
    } else if (activeTool === 'angle') {
      if (draftPoints.length < 2) {
        setDraftPoints((prev) => [...prev, pt]);
      } else {
        const [p1, vertex] = draftPoints;
        const angleDeg = calculateAngleDeg(p1, vertex, pt);
        const id = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        setMeasurements((prev) => [...prev, { id, kind: 'angle', p1, vertex, p2: pt, angleDeg }]);
        setSelectedMeasurementId(id);
        setDraftPoints([]);
      }
    } else if (activeTool === 'calibrate') {
      if (draftPoints.length === 0) {
        setDraftPoints([pt]);
      } else {
        const rawD = dist2D(draftPoints[0], pt);
        if (rawD > 1e-9) {
          setCalibrateRawDist(rawD);
          const currentDisplayed = convertLength(rawD, drawingUnit, displayUnit, calibrationFactor);
          setCalibrateInput(currentDisplayed.toFixed(3));
        }
        setDraftPoints([]);
      }
    } else if (activeTool === 'printWindow') {
      if (draftPoints.length === 0) {
        setDraftPoints([world]);
      } else {
        const p1 = draftPoints[0];
        const p2 = world;
        const minX = Math.min(p1.x, p2.x);
        const maxX = Math.max(p1.x, p2.x);
        const minY = Math.min(p1.y, p2.y);
        const maxY = Math.max(p1.y, p2.y);
        if (maxX - minX > 1e-4 && maxY - minY > 1e-4) {
          setPrintBounds({ minX, minY, maxX, maxY });
          setPrintOrientation(maxX - minX >= maxY - minY ? 'landscape' : 'portrait');
        }
        setDraftPoints([]);
      }
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (panRef.current.active) {
      const dx = e.clientX - panRef.current.startX;
      const dy = e.clientY - panRef.current.startY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) panRef.current.moved = true;
      markInteracting();
      setCamera((c) => ({
        ...c,
        x: panRef.current.camX - dx / c.zoom,
        y: panRef.current.camY + dy / c.zoom,
      }));
      return;
    }

    const { world, snapped } = getPointerWorld(e.clientX, e.clientY);
    setCursorWorld(world);
    setSnapPoint(snapped);
  };

  const handleMouseUp = () => {
    panRef.current.active = false;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
    zoomBy(factor, e.clientX, e.clientY);
  };

  const savePendingDistance = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingDistance) return;
    const id = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const trimmedGroup = pendingGroup.trim();
    const trimmedLabel = pendingLabel.trim();
    if (trimmedGroup) setLastGroupName(trimmedGroup);
    setMeasurements((prev) => [
      ...prev,
      {
        id,
        kind: 'distance',
        p1: pendingDistance.p1,
        p2: pendingDistance.p2,
        rawLength: pendingDistance.rawLength,
        label: trimmedLabel || undefined,
        group: trimmedGroup || undefined,
        role: pendingRole,
      },
    ]);
    setSelectedMeasurementId(id);
    setPendingDistance(null);
  };

  const savePendingCutout = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingCutout) return;
    const hVal = parseFloat(cutoutHeightInput);
    if (!Number.isFinite(hVal) || hVal <= 0) return;
    const rawHeight = displayLengthToRaw(hVal, drawingUnit, displayUnit, calibrationFactor);
    const id = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const trimmedGroup = cutoutGroup.trim();
    const trimmedLabel = cutoutLabel.trim();
    if (trimmedGroup) setLastGroupName(trimmedGroup);
    setMeasurements((prev) => [
      ...prev,
      {
        id,
        kind: 'cutout',
        p1: pendingCutout.p1,
        p2: pendingCutout.p2,
        rawLength: pendingCutout.rawLength,
        rawHeight,
        label: trimmedLabel || undefined,
        group: trimmedGroup || undefined,
      },
    ]);
    setSelectedMeasurementId(id);
    setPendingCutout(null);
  };

  const applyCalibration = (e: React.FormEvent) => {
    e.preventDefault();
    if (!calibrateRawDist) return;
    const targetVal = parseFloat(calibrateInput);
    if (!Number.isFinite(targetVal) || targetVal <= 0) return;
    const baseAtFactor1 = convertLength(calibrateRawDist, drawingUnit, displayUnit, 1);
    if (baseAtFactor1 > 0) {
      setCalibrationFactor(targetVal / baseAtFactor1);
    }
    setCalibrateRawDist(null);
    setActiveTool('distance');
  };

  const exportMeasurementsCsv = () => {
    if (measurements.length === 0) return;

    const groupHeightMap = new Map<string, number>();
    for (const m of measurements) {
      if (m.kind === 'distance' && m.role === 'H' && m.group?.trim()) {
        const key = m.group.trim().toLowerCase();
        groupHeightMap.set(key, (groupHeightMap.get(key) ?? 0) + m.rawLength);
      }
    }

    const fmtCsvNum = (n: number) => Number(n.toFixed(3)).toString();
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;

    const rows = ['Location,Description,Unit,Length,Height,Theo.Qty In M2,Theo.Qty In SFT'];
    measurements.forEach((m, idx) => {
      const location = m.group?.trim() || '';
      const desc = m.label?.trim() || (m.kind === 'distance' ? `Wall ${idx + 1}` : `#${idx + 1} ${m.kind}`);

      if (m.kind === 'distance') {
        if (m.role === 'H') return;

        const lenDisplay = convertLength(m.rawLength, drawingUnit, displayUnit, calibrationFactor);
        const rawH = location ? groupHeightMap.get(location.toLowerCase()) : undefined;
        const heightDisplay =
          rawH !== undefined
            ? convertLength(rawH, drawingUnit, displayUnit, calibrationFactor)
            : undefined;

        const qtyM2 =
          rawH !== undefined
            ? convertArea(m.rawLength * rawH, drawingUnit, 'm', calibrationFactor)
            : undefined;
        const qtySft = qtyM2 !== undefined ? qtyM2 * 10.76 : undefined;

        rows.push(
          [
            esc(location),
            esc(desc),
            displayUnit,
            fmtCsvNum(lenDisplay),
            heightDisplay !== undefined ? fmtCsvNum(heightDisplay) : '',
            qtyM2 !== undefined ? fmtCsvNum(qtyM2) : '',
            qtySft !== undefined ? fmtCsvNum(qtySft) : '',
          ].join(',')
        );
      } else if (m.kind === 'cutout') {
        const lenDisplay = convertLength(m.rawLength, drawingUnit, displayUnit, calibrationFactor);
        const hDisplay = convertLength(m.rawHeight, drawingUnit, displayUnit, calibrationFactor);
        const qtyM2 = -convertArea(m.rawLength * m.rawHeight, drawingUnit, 'm', calibrationFactor);
        const qtySft = qtyM2 * 10.76;
        rows.push(
          [
            esc(location),
            esc(`${desc} (Cutout)`),
            displayUnit,
            fmtCsvNum(lenDisplay),
            fmtCsvNum(hDisplay),
            fmtCsvNum(qtyM2),
            fmtCsvNum(qtySft),
          ].join(',')
        );
      } else if (m.kind === 'area') {
        const qtyM2 = convertArea(m.rawArea, drawingUnit, 'm', calibrationFactor);
        const qtySft = qtyM2 * 10.76;
        rows.push(
          [esc(location), esc(desc), displayUnit, '', '', fmtCsvNum(qtyM2), fmtCsvNum(qtySft)].join(',')
        );
      }
    });

    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(model?.fileName || 'measurements').replace(/\.[^.]+$/, '')}-quantity.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const linkedGroupsSummary = useMemo(() => {
    const byGroup = new Map<string, { name: string; items: Measurement[] }>();
    for (const m of measurements) {
      const g = m.group?.trim();
      if (!g) continue;
      const key = g.toLowerCase();
      let entry = byGroup.get(key);
      if (!entry) {
        entry = { name: g, items: [] };
        byGroup.set(key, entry);
      }
      entry.items.push(m);
    }
    return Array.from(byGroup.values()).map((g) => ({
      ...g,
      derived: computeGroupDerivedMetrics(g.items),
    }));
  }, [measurements]);

  const filteredLayers = useMemo(() => {
    const q = layerSearch.trim().toLowerCase();
    if (!q) return layers;
    return layers.filter((l) => l.name.toLowerCase().includes(q));
  }, [layers, layerSearch]);

  const toggleLayer = (name: string) => {
    setLayers((prev) => prev.map((l) => (l.name === name ? { ...l, visible: !l.visible } : l)));
  };

  const setAllLayers = (visible: boolean) => {
    setLayers((prev) => prev.map((l) => ({ ...l, visible })));
  };

  const toolButtonClass = (tool: MeasureTool, accent: 'sky' | 'amber' = 'sky') => {
    const isActive = activeTool === tool;
    if (isActive) {
      return accent === 'amber'
        ? 'flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold bg-amber-400 text-slate-950 shadow-sm shadow-amber-500/20 cursor-pointer transition-all'
        : 'flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold bg-sky-400 text-slate-950 shadow-sm shadow-sky-500/20 cursor-pointer transition-all';
    }
    return 'flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:text-white hover:bg-slate-800/90 cursor-pointer transition-all';
  };

  return (
    <div
      className="flex flex-col w-full h-full bg-[#070b14] text-slate-100"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={() => setIsDraggingFile(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFile(false);
        const f = e.dataTransfer.files?.[0];
        if (f) loadFile(f);
      }}
    >
      {/* Top Studio Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-900/95 backdrop-blur border-b border-slate-800/90 shrink-0 z-20">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2 pr-3 border-r border-slate-800">
            <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-400 to-indigo-500 flex items-center justify-center shadow-sm shadow-sky-500/25">
              <Ruler className="w-4 h-4 text-slate-950" />
            </div>
            <div className="leading-none">
              <span className="font-bold text-sm tracking-tight text-white">CADView</span>
              <span className="block text-[9px] text-sky-400/90 font-medium tracking-wider uppercase">
                2D Takeoff
              </span>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".dwg,.dxf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) loadFile(f);
              e.target.value = '';
            }}
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold shadow-sm shadow-sky-500/20 cursor-pointer transition-colors"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            Open File
          </button>

          {model && (
            <div className="hidden xl:flex items-center gap-2 px-2.5 py-1 rounded-md bg-slate-950/70 border border-slate-800/80 text-xs">
              <span className="text-slate-200 font-medium truncate max-w-[180px]" title={model.fileName}>
                {model.fileName}
              </span>
              <span className="text-[10px] text-slate-500 font-mono">
                {model.primitives.length.toLocaleString()} objs
              </span>
            </div>
          )}
        </div>

        {/* Center Command Dock */}
        <div className="flex items-center gap-1 bg-slate-950/80 p-1 rounded-lg border border-slate-800/90 shadow-inner">
          <button onClick={() => { setActiveTool('pan'); setDraftPoints([]); }} className={toolButtonClass('pan')} title="Pan / Navigate (V or Space)">
            <Hand className="w-3.5 h-3.5" />
            <span>Pan</span>
          </button>

          <div className="w-px h-4 bg-slate-800 mx-0.5" />

          <button onClick={() => { setActiveTool('distance'); setDraftPoints([]); }} className={toolButtonClass('distance')} title="Measure Wall / Line (D)">
            <Ruler className="w-3.5 h-3.5" />
            <span>Line</span>
          </button>
          <button onClick={() => { setActiveTool('cutout'); setDraftPoints([]); }} className={toolButtonClass('cutout', 'amber')} title="Draw Cutout: Window / Door (U)">
            <DoorOpen className="w-3.5 h-3.5" />
            <span>Cutout</span>
          </button>
          <button onClick={() => { setActiveTool('area'); setDraftPoints([]); }} className={toolButtonClass('area')} title="Measure Area & Perimeter (A)">
            <Pentagon className="w-3.5 h-3.5" />
            <span>Area</span>
          </button>
          <button onClick={() => { setActiveTool('angle'); setDraftPoints([]); }} className={toolButtonClass('angle')} title="Measure Angle (G)">
            <Compass className="w-3.5 h-3.5" />
            <span>Angle</span>
          </button>

          <div className="w-px h-4 bg-slate-800 mx-0.5" />

          <button onClick={() => { setActiveTool('calibrate'); setDraftPoints([]); }} className={toolButtonClass('calibrate')} title="Calibrate Scale from Known Distance (C)">
            <Scale className="w-3.5 h-3.5" />
            <span>Scale</span>
          </button>
          <button onClick={() => { setActiveTool('printWindow'); setDraftPoints([]); }} className={toolButtonClass('printWindow')} title="Select Area to Print / Export PDF (P)">
            <Printer className="w-3.5 h-3.5" />
            <span>Print</span>
          </button>

          {activeTool === 'area' && draftPoints.length >= 3 && (
            <button
              onClick={finishAreaDraft}
              className="ml-1 px-2.5 py-1.5 rounded-md bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-xs font-semibold cursor-pointer"
            >
              Finish (Enter)
            </button>
          )}
        </div>

        {/* Right View & Panel Controls */}
        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-1 bg-slate-950/70 border border-slate-800 rounded-md px-2 py-1 text-xs">
            <span className="text-slate-500 text-[11px]">Unit</span>
            <select
              value={displayUnit}
              onChange={(e) => setDisplayUnit(e.target.value as UnitType)}
              className="bg-transparent font-medium text-sky-300 outline-none cursor-pointer"
            >
              {UNITS.map((u) => (
                <option key={u} value={u} className="bg-slate-900 text-slate-100">
                  {u}
                </option>
              ))}
            </select>
            {calibrationFactor !== 1 && (
              <button
                onClick={() => setCalibrationFactor(1)}
                className="ml-1 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] cursor-pointer"
                title="Reset custom scale calibration to 1:1"
              >
                ×{calibrationFactor.toFixed(2)} ✕
              </button>
            )}
          </div>

          <div className="flex items-center bg-slate-950/70 border border-slate-800 rounded-md p-0.5">
            <button
              onClick={() => setShowGrid((g) => !g)}
              className={`p-1.5 rounded cursor-pointer transition-colors ${showGrid ? 'bg-slate-800 text-sky-400' : 'text-slate-500 hover:text-slate-300'}`}
              title="Toggle Grid"
            >
              <Grid className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setDarkMode((d) => !d)}
              className="p-1.5 rounded text-slate-300 hover:bg-slate-800 cursor-pointer transition-colors"
              title="Toggle Dark/Light Canvas"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
          </div>

          <div className="flex items-center bg-slate-950/70 border border-slate-800 rounded-md p-0.5">
            <button
              onClick={() => setShowLayersPanel((s) => !s)}
              className={`p-1.5 rounded cursor-pointer transition-colors ${showLayersPanel ? 'bg-slate-800 text-sky-400' : 'text-slate-500 hover:text-slate-300'}`}
              title="Toggle Layers Panel"
            >
              <Layers className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setShowMeasurePanel((s) => !s)}
              className={`p-1.5 rounded cursor-pointer transition-colors ${showMeasurePanel ? 'bg-slate-800 text-sky-400' : 'text-slate-500 hover:text-slate-300'}`}
              title="Toggle Takeoff Panel"
            >
              {showMeasurePanel ? <PanelRightClose className="w-3.5 h-3.5" /> : <PanelRightOpen className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="flex flex-1 min-h-0 relative">
        {/* Left Layers Sidebar */}
        {showLayersPanel && (
          <aside className="w-60 bg-slate-900/95 border-r border-slate-800/90 flex flex-col shrink-0">
            <div className="px-3 py-2.5 border-b border-slate-800/80 flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-slate-400" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                  Layers
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-800 text-slate-400 font-mono">
                  {layers.length}
                </span>
              </div>
              <div className="flex gap-1 items-center">
                <button
                  onClick={() => setAllLayers(true)}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800/90 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  All
                </button>
                <button
                  onClick={() => setAllLayers(false)}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800/90 hover:bg-slate-700 text-slate-300 cursor-pointer"
                >
                  None
                </button>
                <button
                  onClick={() => setShowLayersPanel(false)}
                  className="p-0.5 rounded bg-slate-800/90 hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                  title="Collapse Layers Panel"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <div className="p-2 border-b border-slate-800/80">
              <div className="flex items-center gap-1.5 bg-slate-950/90 border border-slate-800 focus-within:border-sky-500/60 rounded-md px-2 py-1.5 transition-colors">
                <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <input
                  type="text"
                  value={layerSearch}
                  onChange={(e) => setLayerSearch(e.target.value)}
                  placeholder="Search layers..."
                  className="bg-transparent text-xs text-slate-200 outline-none w-full placeholder:text-slate-600"
                />
                {layerSearch && (
                  <button onClick={() => setLayerSearch('')} className="text-slate-500 hover:text-slate-300 cursor-pointer">
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {filteredLayers.length === 0 ? (
                <p className="text-xs text-slate-500 p-4 text-center">No layers loaded</p>
              ) : (
                filteredLayers.map((l) => (
                  <button
                    key={l.name}
                    onClick={() => toggleLayer(l.name)}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md hover:bg-slate-800/60 text-left cursor-pointer group transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 border border-white/20 transition-opacity ${l.visible ? 'opacity-100' : 'opacity-30'}`}
                        style={{ backgroundColor: l.color }}
                      />
                      <span
                        className={`text-xs truncate ${l.visible ? 'text-slate-200' : 'text-slate-500 line-through'}`}
                        title={l.name}
                      >
                        {l.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] text-slate-500 font-mono">{l.entityCount}</span>
                      {l.visible ? (
                        <Eye className="w-3.5 h-3.5 text-slate-500 group-hover:text-slate-300" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-slate-600" />
                      )}
                    </div>
                  </button>
                ))
              )}
            </div>
          </aside>
        )}

        {/* Center CAD Canvas */}
        <main ref={containerRef} className="flex-1 relative min-w-0 min-h-0 overflow-hidden cad-blueprint-bg">
          <canvas ref={baseCanvasRef} className="w-full h-full block absolute inset-0 pointer-events-none" />
          <canvas
            ref={overlayCanvasRef}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
            onDoubleClick={finishAreaDraft}
            onWheel={handleWheel}
            onContextMenu={(e) => e.preventDefault()}
            className={`w-full h-full block absolute inset-0 ${activeTool === 'pan' ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'}`}
          />

          {/* Floating Expand Layers Tab (when collapsed) */}
          {!showLayersPanel && (
            <button
              onClick={() => setShowLayersPanel(true)}
              className="absolute top-3 left-3 z-10 flex items-center gap-1 px-2 py-1.5 rounded-md bg-slate-900/90 backdrop-blur border border-slate-700/80 text-xs text-slate-200 hover:text-white hover:border-sky-500/50 shadow-lg cursor-pointer"
              title="Expand Layers Panel"
            >
              <Layers className="w-3.5 h-3.5 text-sky-400" />
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Floating Expand Takeoff Tab (when collapsed) */}
          {!showMeasurePanel && (
            <button
              onClick={() => setShowMeasurePanel(true)}
              className="absolute top-3 right-3 z-10 flex items-center gap-1 px-2 py-1.5 rounded-md bg-slate-900/90 backdrop-blur border border-slate-700/80 text-xs text-slate-200 hover:text-white hover:border-sky-500/50 shadow-lg cursor-pointer"
              title="Expand Takeoff Panel"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <Ruler className="w-3.5 h-3.5 text-sky-400" />
            </button>
          )}

          {/* Floating Zoom Dock (bottom-right of canvas) */}
          {model && (
            <div className="absolute bottom-4 right-4 flex items-center gap-0.5 bg-slate-900/90 backdrop-blur border border-slate-700/80 rounded-lg p-1 shadow-xl z-10">
              <button
                onClick={() => zoomBy(1 / 1.4)}
                className="p-1.5 rounded-md hover:bg-slate-800 text-slate-200 cursor-pointer transition-colors"
                title="Zoom Out (-)"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                onClick={() => fitToScreen()}
                className="px-2 py-1 rounded-md hover:bg-slate-800 text-[11px] font-medium text-slate-300 cursor-pointer transition-colors flex items-center gap-1"
                title="Fit Drawing to Screen (F)"
              >
                <Maximize2 className="w-3.5 h-3.5" /> Fit
              </button>
              <button
                onClick={() => zoomBy(1.4)}
                className="p-1.5 rounded-md hover:bg-slate-800 text-slate-200 cursor-pointer transition-colors"
                title="Zoom In (+)"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Welcome Empty State */}
          {!model && !loading && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none p-4">
              <div className="pointer-events-auto max-w-lg w-full text-center p-8 rounded-2xl bg-slate-900/90 backdrop-blur-md border border-slate-800 shadow-2xl">
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-sky-400/20 to-indigo-500/20 border border-sky-400/30 flex items-center justify-center mx-auto mb-4">
                  <Sparkles className="w-7 h-7 text-sky-400" />
                </div>
                <h1 className="text-xl font-bold text-white tracking-tight mb-2">
                  CADView Studio
                </h1>
                <p className="text-xs text-slate-400 mb-6 leading-relaxed max-w-sm mx-auto">
                  Open AutoCAD <code className="text-sky-300 font-mono">.dwg</code> or{' '}
                  <code className="text-sky-300 font-mono">.dxf</code> drawings offline in your browser with instant OSNAP, wall &amp; cutout quantity takeoff, and PDF reports.
                </p>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-sm font-semibold shadow-lg shadow-sky-500/20 cursor-pointer transition-all"
                >
                  <FolderOpen className="w-4 h-4" /> Choose DWG / DXF File
                </button>
                <div className="flex flex-wrap items-center justify-center gap-2 mt-6 pt-5 border-t border-slate-800/80 text-[11px] text-slate-400">
                  <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800">100% Local &amp; Private</span>
                  <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800">OSNAP Snapping</span>
                  <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800">Wall &amp; Cutout BOQ</span>
                  <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800">Window Print &amp; PDF</span>
                </div>
              </div>
            </div>
          )}

          {/* Drag Over Overlay */}
          {isDraggingFile && (
            <div className="absolute inset-0 bg-sky-500/10 backdrop-blur-xs border-2 border-dashed border-sky-400 flex items-center justify-center pointer-events-none z-20">
              <div className="px-6 py-4 rounded-xl bg-slate-900/95 border border-sky-500/40 text-sky-300 font-semibold text-sm shadow-2xl">
                Drop DWG or DXF file to open
              </div>
            </div>
          )}

          {/* Loading Overlay */}
          {loading && (
            <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center z-30">
              <div className="flex flex-col items-center gap-3 p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl">
                <Loader2 className="w-8 h-8 text-sky-400 animate-spin" />
                <p className="text-sm text-slate-200 font-medium">{loadingMsg}</p>
              </div>
            </div>
          )}

          {/* Error Toast */}
          {errorMsg && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-4 py-2 rounded-lg bg-rose-950/95 border border-rose-700 text-rose-200 text-xs shadow-lg">
              <span>{errorMsg}</span>
              <button onClick={() => setErrorMsg(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Active Tool Hint Pill */}
          {model && activeTool !== 'pan' && (
            <div className="absolute top-3 left-3 pointer-events-none flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-900/90 backdrop-blur border border-slate-700/80 text-xs text-slate-200 shadow-lg">
              <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
              <span>
                {activeTool === 'distance' &&
                  (draftPoints.length === 0 ? 'Click wall / line start point (Middle-drag to pan)' : 'Click end point')}
                {activeTool === 'cutout' &&
                  (draftPoints.length === 0 ? 'Click start of Window / Door cutout' : 'Click end of Window / Door cutout')}
                {activeTool === 'area' &&
                  (draftPoints.length < 3
                    ? `Click polygon vertices (${draftPoints.length} placed)`
                    : 'Click next vertex, or Double-click / Enter to finish')}
                {activeTool === 'angle' &&
                  (draftPoints.length === 0
                    ? 'Click first ray point'
                    : draftPoints.length === 1
                      ? 'Click angle vertex'
                      : 'Click second ray point')}
                {activeTool === 'calibrate' &&
                  (draftPoints.length === 0
                    ? 'Click start of a known dimension'
                    : 'Click end of the known dimension')}
                {activeTool === 'printWindow' &&
                  (draftPoints.length === 0
                    ? 'Click first corner of print area'
                    : 'Click opposite corner to capture print window')}
              </span>
              <span className="text-[10px] text-slate-500 border-l border-slate-700 pl-2">Esc</span>
            </div>
          )}

          {/* Line Details Prompt Modal */}
          {pendingDistance && (
            <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center z-40">
              <form
                onSubmit={savePendingDistance}
                className="w-80 p-4 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Line Measurement Details</h3>
                  <button type="button" onClick={() => setPendingDistance(null)} className="text-slate-400 hover:text-white cursor-pointer">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="text-xs text-slate-400 bg-slate-950/70 px-2.5 py-1.5 rounded border border-slate-800 flex justify-between">
                  <span>Measured Length</span>
                  <span className="font-mono font-semibold text-sky-400">
                    {formatLength(pendingDistance.rawLength, drawingUnit, displayUnit, calibrationFactor)}
                  </span>
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Group Name (Location)</label>
                  <input
                    type="text"
                    list="cad-link-groups"
                    autoFocus
                    value={pendingGroup}
                    onChange={(e) => setPendingGroup(e.target.value)}
                    placeholder="e.g. Room 1"
                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-white outline-none focus:border-sky-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Wall Name</label>
                  <input
                    type="text"
                    value={pendingLabel}
                    onChange={(e) => setPendingLabel(e.target.value)}
                    placeholder="e.g. Wall 1"
                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-white outline-none focus:border-sky-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Dimension Type</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setPendingRole('L')}
                      className={`py-1.5 rounded-md text-xs font-semibold border cursor-pointer transition-colors ${
                        pendingRole === 'L'
                          ? 'bg-sky-400 text-slate-950 border-sky-400'
                          : 'bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800'
                      }`}
                    >
                      Length (L)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingRole('H')}
                      className={`py-1.5 rounded-md text-xs font-semibold border cursor-pointer transition-colors ${
                        pendingRole === 'H'
                          ? 'bg-violet-400 text-slate-950 border-violet-400'
                          : 'bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800'
                      }`}
                    >
                      Height (H)
                    </button>
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setPendingDistance(null)}
                    className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded-md bg-sky-500 hover:bg-sky-400 text-xs font-semibold text-slate-950 cursor-pointer"
                  >
                    Save
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Cutout Details Prompt Modal */}
          {pendingCutout && (
            <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center z-40">
              <form
                onSubmit={savePendingCutout}
                className="w-80 p-4 rounded-xl bg-slate-900 border border-amber-500/40 shadow-2xl space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-amber-300">Cutout Details (Deduct)</h3>
                  <button type="button" onClick={() => setPendingCutout(null)} className="text-slate-400 hover:text-white cursor-pointer">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="text-xs text-slate-400 bg-slate-950/70 px-2.5 py-1.5 rounded border border-slate-800 flex justify-between">
                  <span>Cutout Length</span>
                  <span className="font-mono font-semibold text-amber-300">
                    {formatLength(pendingCutout.rawLength, drawingUnit, displayUnit, calibrationFactor)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const n = measurements.filter((m) => m.kind === 'cutout').length + 1;
                      setCutoutLabel(`Window ${n}`);
                      setCutoutHeightInput(displayUnit === 'mm' ? '1200' : displayUnit === 'ft' ? '4' : '1.2');
                    }}
                    className="py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                  >
                    Window Preset
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const n = measurements.filter((m) => m.kind === 'cutout').length + 1;
                      setCutoutLabel(`Door ${n}`);
                      setCutoutHeightInput(displayUnit === 'mm' ? '2100' : displayUnit === 'ft' ? '7' : '2.1');
                    }}
                    className="py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                  >
                    Door Preset
                  </button>
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Group Name (Location)</label>
                  <input
                    type="text"
                    list="cad-link-groups"
                    value={cutoutGroup}
                    onChange={(e) => setCutoutGroup(e.target.value)}
                    placeholder="e.g. Room 1"
                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Cutout Name</label>
                  <input
                    type="text"
                    value={cutoutLabel}
                    onChange={(e) => setCutoutLabel(e.target.value)}
                    placeholder="e.g. Window 1 or Door 1"
                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-400">Manual Height ({displayUnit})</label>
                  <input
                    type="number"
                    step="any"
                    autoFocus
                    value={cutoutHeightInput}
                    onChange={(e) => setCutoutHeightInput(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-white outline-none focus:border-amber-500"
                  />
                </div>
                {Number.isFinite(parseFloat(cutoutHeightInput)) && parseFloat(cutoutHeightInput) > 0 && (
                  <div className="text-xs text-amber-300 font-mono bg-slate-950/70 px-2.5 py-1.5 rounded border border-slate-800 flex justify-between">
                    <span>Cutout Qty</span>
                    <span>
                      -{formatArea(
                        pendingCutout.rawLength *
                          displayLengthToRaw(parseFloat(cutoutHeightInput), drawingUnit, displayUnit, calibrationFactor),
                        drawingUnit,
                        displayUnit,
                        calibrationFactor
                      )}
                    </span>
                  </div>
                )}
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setPendingCutout(null)}
                    className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded-md bg-amber-400 hover:bg-amber-300 text-xs font-semibold text-slate-950 cursor-pointer"
                  >
                    Save Cutout
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Print Window Preview & Options Modal */}
          {printBounds && (() => {
            const preview = renderPrintWindowDataUrl({
              bounds: printBounds,
              model,
              visibleLayers,
              darkMode: printDarkBg,
              includeMeasurements: printIncludeMeasures,
              measurements,
              drawingUnit,
              displayUnit,
              calibrationFactor,
              maxPx: 1200,
            });
            const renderHiRes = () =>
              renderPrintWindowDataUrl({
                bounds: printBounds,
                model,
                visibleLayers,
                darkMode: printDarkBg,
                includeMeasurements: printIncludeMeasures,
                measurements,
                drawingUnit,
                displayUnit,
                calibrationFactor,
                maxPx: 4000,
              });
            return (
              <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center z-40 p-4">
                <div className="w-full max-w-2xl p-4 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                      <Printer className="w-4 h-4 text-sky-400" /> Print Selected Window
                    </h3>
                    <button type="button" onClick={() => setPrintBounds(null)} className="text-slate-400 hover:text-white cursor-pointer">
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="bg-slate-950 border border-slate-800 rounded-lg p-2 flex items-center justify-center max-h-[55vh] overflow-hidden">
                    <img
                      src={preview.dataUrl}
                      alt="Print Preview"
                      className="max-w-full max-h-[50vh] object-contain rounded"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs pt-1">
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-1.5 text-slate-300">
                        Orientation:
                        <select
                          value={printOrientation}
                          onChange={(e) => setPrintOrientation(e.target.value as 'landscape' | 'portrait')}
                          className="bg-slate-800 border border-slate-700 rounded px-2 py-1 text-xs text-white"
                        >
                          <option value="landscape">Landscape</option>
                          <option value="portrait">Portrait</option>
                        </select>
                      </label>

                      <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!printDarkBg}
                          onChange={(e) => setPrintDarkBg(!e.target.checked)}
                          className="accent-sky-400"
                        />
                        White Paper
                      </label>

                      <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={printIncludeMeasures}
                          onChange={(e) => setPrintIncludeMeasures(e.target.checked)}
                          className="accent-sky-400"
                        />
                        Include Measurements
                      </label>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const hi = renderHiRes();
                          const a = document.createElement('a');
                          a.href = hi.dataUrl;
                          a.download = `${(model?.fileName || 'drawing').replace(/\.[^.]+$/, '')}-window.png`;
                          a.click();
                        }}
                        className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                      >
                        Save PNG
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const hi = renderHiRes();
                          downloadWindowAsPdf(
                            hi.dataUrl,
                            hi.width,
                            hi.height,
                            model?.fileName || 'drawing',
                            printOrientation
                          );
                        }}
                        className="px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-sky-300 border border-sky-500/40 cursor-pointer"
                      >
                        Save PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const hi = renderHiRes();
                          triggerBrowserPrint(hi.dataUrl, model?.fileName || 'CAD Print', printOrientation);
                        }}
                        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-sky-500 hover:bg-sky-400 text-xs font-semibold text-slate-950 cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" /> Print
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Calibration Modal */}
          {calibrateRawDist !== null && (
            <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center z-40">
              <form
                onSubmit={applyCalibration}
                className="w-80 p-4 rounded-xl bg-slate-900 border border-slate-700 shadow-2xl space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Calibrate Drawing Scale</h3>
                  <button type="button" onClick={() => setCalibrateRawDist(null)} className="text-slate-400 hover:text-white cursor-pointer">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <p className="text-xs text-slate-400">
                  Measured raw distance: <span className="text-slate-200 font-mono">{calibrateRawDist.toFixed(4)}</span> drawing units.
                  Enter the real-world length in <strong>{displayUnit}</strong>:
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="any"
                    autoFocus
                    value={calibrateInput}
                    onChange={(e) => setCalibrateInput(e.target.value)}
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-sm text-white outline-none focus:border-sky-500"
                  />
                  <span className="text-xs text-slate-400">{displayUnit}</span>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setCalibrateRawDist(null)}
                    className="px-3 py-1.5 rounded-md bg-slate-800 text-xs text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded-md bg-sky-500 hover:bg-sky-400 text-xs font-semibold text-slate-950 cursor-pointer"
                  >
                    Apply Scale
                  </button>
                </div>
              </form>
            </div>
          )}
        </main>

        {/* Right Takeoff & Measurements Sidebar (Tabular BOQ Layout) */}
        {showMeasurePanel && (
          <aside className="w-[440px] max-w-[45vw] bg-slate-900/95 border-l border-slate-800/90 flex flex-col shrink-0">
            <div className="px-3 py-2.5 border-b border-slate-800/80 flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Ruler className="w-3.5 h-3.5 text-sky-400" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                  Takeoff
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-slate-800 text-slate-400 font-mono">
                  {measurements.length}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {measurements.length > 0 && (
                  <>
                    <button
                      onClick={() =>
                        exportMeasurementReportPdf({
                          measurements,
                          model,
                          visibleLayers,
                          darkMode,
                          drawingUnit,
                          displayUnit,
                          calibrationFactor,
                        })
                      }
                      className="flex items-center gap-1 px-2 py-1 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 text-[11px] font-semibold cursor-pointer transition-colors"
                      title="Export PDF Report with Zoomed Thumbnails"
                    >
                      <FileText className="w-3 h-3" /> PDF
                    </button>
                    <button
                      onClick={exportMeasurementsCsv}
                      className="flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium cursor-pointer transition-colors"
                      title="Export BOQ CSV"
                    >
                      <Download className="w-3 h-3" /> CSV
                    </button>
                    <button
                      onClick={() => {
                        setMeasurements([]);
                        setSelectedMeasurementId(null);
                      }}
                      className="p-1 rounded-md bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-300 cursor-pointer transition-colors"
                      title="Clear All"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
                <button
                  onClick={() => setShowMeasurePanel(false)}
                  className="p-1 rounded-md bg-slate-800/90 hover:bg-slate-700 text-slate-400 hover:text-white cursor-pointer"
                  title="Collapse Takeoff Panel"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto">
              <datalist id="cad-link-groups">
                {linkedGroupsSummary.map((g) => (
                  <option key={g.name} value={g.name} />
                ))}
              </datalist>

              {measurements.length === 0 ? (
                <div className="text-xs text-slate-500 p-8 text-center space-y-2">
                  <Ruler className="w-6 h-6 text-slate-700 mx-auto" />
                  <p className="text-slate-400 font-medium">No measurements yet</p>
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    Use <strong>Line (D)</strong> for walls, <strong>Cutout (U)</strong> for windows/doors, or <strong>Area (A)</strong>.
                  </p>
                </div>
              ) : (
                <table className="w-full text-left border-collapse text-[11px]">
                  <thead className="sticky top-0 z-10 bg-slate-950 text-[10px] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 pl-2 pr-1 font-semibold w-6">#</th>
                      <th className="py-2 px-1 font-semibold">Location</th>
                      <th className="py-2 px-1 font-semibold">Description</th>
                      <th className="py-2 px-1 font-semibold w-12">Type</th>
                      <th className="py-2 px-1 font-semibold text-right">L ({displayUnit})</th>
                      <th className="py-2 px-1 font-semibold text-right">H ({displayUnit})</th>
                      <th className="py-2 px-1 font-semibold text-right">Qty (m²)</th>
                      <th className="py-2 pl-1 pr-2 w-6"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {measurements.map((m, idx) => {
                      const isSel = m.id === selectedMeasurementId;
                      const groupH =
                        m.group?.trim()
                          ? linkedGroupsSummary.find(
                              (g) => g.name.toLowerCase() === m.group!.trim().toLowerCase()
                            )?.derived.height
                          : undefined;

                      let lenCell = '—';
                      let qtyM2Cell: React.ReactNode = <span className="text-slate-600">—</span>;

                      if (m.kind === 'distance') {
                        const valDisplay = convertLength(
                          m.rawLength,
                          drawingUnit,
                          displayUnit,
                          calibrationFactor
                        );
                        if (m.role === 'H') {
                          lenCell = '—';
                        } else {
                          lenCell = formatNumber(valDisplay);
                          if (groupH !== undefined) {
                            const q = convertArea(
                              m.rawLength * groupH,
                              drawingUnit,
                              'm',
                              calibrationFactor
                            );
                            qtyM2Cell = <span className="text-sky-300 font-semibold">{formatNumber(q)}</span>;
                          }
                        }
                      } else if (m.kind === 'cutout') {
                        lenCell = formatNumber(
                          convertLength(m.rawLength, drawingUnit, displayUnit, calibrationFactor)
                        );
                        const q = -convertArea(
                          m.rawLength * m.rawHeight,
                          drawingUnit,
                          'm',
                          calibrationFactor
                        );
                        qtyM2Cell = <span className="text-amber-400 font-semibold">{formatNumber(q)}</span>;
                      } else if (m.kind === 'area') {
                        const q = convertArea(m.rawArea, drawingUnit, 'm', calibrationFactor);
                        qtyM2Cell = <span className="text-emerald-400 font-semibold">{formatNumber(q)}</span>;
                      } else if (m.kind === 'angle') {
                        qtyM2Cell = <span className="text-pink-400 font-semibold">{m.angleDeg.toFixed(1)}°</span>;
                      }

                      return (
                        <tr
                          key={m.id}
                          onClick={() => setSelectedMeasurementId(m.id)}
                          className={`cursor-pointer transition-colors ${
                            isSel ? 'bg-sky-500/15' : 'hover:bg-slate-800/50'
                          }`}
                        >
                          <td className="py-1.5 pl-2 pr-1 font-mono text-slate-500">{idx + 1}</td>
                          <td className="py-1 px-1" onClick={(e) => e.stopPropagation()}>
                            {m.kind !== 'angle' ? (
                              <input
                                type="text"
                                list="cad-link-groups"
                                value={m.group ?? ''}
                                placeholder="Room..."
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setMeasurements((prev) =>
                                    prev.map((item) => (item.id === m.id ? { ...item, group: val } : item))
                                  );
                                }}
                                className="w-full min-w-[60px] px-1 py-0.5 rounded bg-transparent hover:bg-slate-950/70 focus:bg-slate-950 border border-transparent focus:border-sky-500 outline-none text-sky-300 placeholder:text-slate-600"
                              />
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className="py-1 px-1" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="text"
                              value={m.label ?? ''}
                              placeholder={`#${idx + 1}`}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMeasurements((prev) =>
                                  prev.map((item) => (item.id === m.id ? { ...item, label: val } : item))
                                );
                              }}
                              className="w-full min-w-[65px] px-1 py-0.5 rounded bg-transparent hover:bg-slate-950/70 focus:bg-slate-950 border border-transparent focus:border-sky-500 outline-none text-slate-100 placeholder:text-slate-600"
                            />
                          </td>
                          <td className="py-1 px-1" onClick={(e) => e.stopPropagation()}>
                            {m.kind === 'distance' ? (
                              <select
                                value={m.role ?? 'L'}
                                onChange={(e) => {
                                  const val = e.target.value as DimensionRole;
                                  setMeasurements((prev) =>
                                    prev.map((item) => (item.id === m.id ? { ...item, role: val } : item))
                                  );
                                }}
                                className={`bg-slate-950/80 border border-slate-800 rounded px-1 py-0.5 text-[10px] font-semibold outline-none cursor-pointer ${
                                  m.role === 'H' ? 'text-violet-300' : 'text-sky-300'
                                }`}
                              >
                                <option value="L">L</option>
                                <option value="H">H</option>
                              </select>
                            ) : m.kind === 'cutout' ? (
                              <span className="px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-300 text-[10px] font-semibold">
                                Cut
                              </span>
                            ) : m.kind === 'area' ? (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-400/15 text-emerald-300 text-[10px] font-semibold">
                                Area
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-pink-400/15 text-pink-300 text-[10px] font-semibold">
                                Ang
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 px-1 text-right font-mono text-slate-200">{lenCell}</td>
                          <td className="py-1 px-1 text-right font-mono" onClick={(e) => e.stopPropagation()}>
                            {m.kind === 'cutout' ? (
                              <input
                                type="number"
                                step="any"
                                min="0.001"
                                value={Number(
                                  convertLength(
                                    m.rawHeight,
                                    drawingUnit,
                                    displayUnit,
                                    calibrationFactor
                                  ).toFixed(3)
                                )}
                                onChange={(e) => {
                                  const hVal = parseFloat(e.target.value);
                                  if (!Number.isFinite(hVal) || hVal <= 0) return;
                                  const newRawH = displayLengthToRaw(
                                    hVal,
                                    drawingUnit,
                                    displayUnit,
                                    calibrationFactor
                                  );
                                  setMeasurements((prev) =>
                                    prev.map((item) =>
                                      item.id === m.id && item.kind === 'cutout'
                                        ? { ...item, rawHeight: newRawH }
                                        : item
                                    )
                                  );
                                }}
                                className="w-14 text-right px-1 py-0.5 rounded bg-slate-950/80 border border-slate-800 focus:border-amber-500 outline-none text-amber-300"
                              />
                            ) : m.kind === 'distance' && m.role === 'H' ? (
                              <span className="text-violet-300">
                                {formatNumber(
                                  convertLength(m.rawLength, drawingUnit, displayUnit, calibrationFactor)
                                )}
                              </span>
                            ) : groupH !== undefined && m.kind === 'distance' ? (
                              <span className="text-slate-400">
                                {formatNumber(
                                  convertLength(groupH, drawingUnit, displayUnit, calibrationFactor)
                                )}
                              </span>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className="py-1.5 px-1 text-right font-mono">{qtyM2Cell}</td>
                          <td className="py-1.5 pl-1 pr-2 text-right">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setMeasurements((prev) => prev.filter((item) => item.id !== m.id));
                              }}
                              className="text-slate-600 hover:text-rose-400 cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Linked Groups Net Summary Bar */}
            {linkedGroupsSummary.length > 0 && (
              <div className="border-t border-slate-800 bg-slate-950/90 px-3 py-2 max-h-36 overflow-y-auto space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-sky-400">
                  Group Summary
                </div>
                {linkedGroupsSummary.map((g) => (
                  <div key={g.name} className="flex items-center justify-between gap-2 text-[11px] border-t border-slate-800/70 pt-1">
                    <span className="font-semibold text-white truncate">{g.name}</span>
                    {g.derived.wallQuantity !== undefined ? (
                      <div className="font-mono text-right shrink-0">
                        {g.derived.cutoutQuantity > 0 && (
                          <span className="text-[10px] text-amber-400 mr-2">
                            (Cut -{formatArea(g.derived.cutoutQuantity, drawingUnit, displayUnit, calibrationFactor)})
                          </span>
                        )}
                        <span className="text-sky-300 font-semibold">
                          Net:{' '}
                          {formatArea(
                            g.derived.netWallQuantity ?? g.derived.wallQuantity,
                            drawingUnit,
                            displayUnit,
                            calibrationFactor
                          )}
                        </span>
                        <span className="text-[10px] text-slate-400 ml-1">
                          / {formatNumber(
                            convertArea(
                              g.derived.netWallQuantity ?? g.derived.wallQuantity,
                              drawingUnit,
                              'm',
                              calibrationFactor
                            ) * 10.76
                          )}{' '}
                          SFT
                        </span>
                      </div>
                    ) : g.derived.cutoutQuantity > 0 ? (
                      <span className="font-mono text-amber-400 text-[10px]">
                        Cut: -{formatArea(g.derived.cutoutQuantity, drawingUnit, displayUnit, calibrationFactor)}
                      </span>
                    ) : (
                      <span className="text-[10px] text-slate-500">Needs L &amp; H</span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {model && (
              <div className="px-3 py-2 border-t border-slate-800/80 bg-slate-950/60 text-[10px] text-slate-400 flex items-center justify-between">
                <span>Drawing Unit: <strong className="text-slate-200 font-mono">{drawingUnit}</strong></span>
                <span className="font-mono text-slate-500">INSUNITS={model.insunits}</span>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Bottom Precision Status & OSNAP Bar */}
      <footer className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-900/95 border-t border-slate-800/90 text-[11px] text-slate-400 shrink-0">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSnapConfig((s) => ({ ...s, enabled: !s.enabled }))}
            className={`flex items-center gap-1 px-2 py-0.5 rounded font-semibold cursor-pointer transition-colors ${
              snapConfig.enabled
                ? 'bg-amber-400/15 text-amber-300 border border-amber-400/40'
                : 'bg-slate-800 text-slate-500 border border-slate-700'
            }`}
            title="Toggle Object Snap (S)"
          >
            <Magnet className="w-3 h-3" /> OSNAP {snapConfig.enabled ? 'ON' : 'OFF'}
          </button>

          {(['endpoint', 'midpoint', 'center', 'nearest'] as const).map((mode) => (
            <label key={mode} className="flex items-center gap-1 cursor-pointer capitalize">
              <input
                type="checkbox"
                checked={snapConfig[mode]}
                disabled={!snapConfig.enabled}
                onChange={(e) => setSnapConfig((s) => ({ ...s, [mode]: e.target.checked }))}
                className="accent-amber-400"
              />
              <span className={snapConfig.enabled && snapConfig[mode] ? 'text-slate-200' : 'text-slate-600'}>
                {mode}
              </span>
            </label>
          ))}
        </div>

        <div className="flex items-center gap-4 font-mono">
          {snapPoint && (
            <span className="px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-300 text-[10px] font-bold uppercase">
              {snapPoint.type}
            </span>
          )}
          <span className="text-slate-300">
            X: {cursorWorld ? cursorWorld.x.toFixed(3) : '—'} &nbsp; Y: {cursorWorld ? cursorWorld.y.toFixed(3) : '—'}
          </span>
        </div>
      </footer>
    </div>
  );
}

export default App;
