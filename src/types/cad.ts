export interface Point2D {
  x: number;
  y: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Camera {
  x: number; // world X at screen center
  y: number; // world Y at screen center
  zoom: number; // screen pixels per world unit
}

export type SnapMode = 'endpoint' | 'midpoint' | 'center' | 'nearest';

export interface SnapConfig {
  enabled: boolean;
  endpoint: boolean;
  midpoint: boolean;
  center: boolean;
  nearest: boolean;
}

export interface SnapPoint {
  x: number;
  y: number;
  type: SnapMode;
}

export type MeasureTool = 'pan' | 'distance' | 'cutout' | 'area' | 'angle' | 'calibrate' | 'printWindow';

export type UnitType = 'mm' | 'cm' | 'm' | 'in' | 'ft';

export type DimensionRole = 'none' | 'L' | 'B' | 'H' | 'Area';

export interface DistanceMeasurement {
  id: string;
  kind: 'distance';
  p1: Point2D;
  p2: Point2D;
  rawLength: number;
  label?: string;
  group?: string;
  role?: DimensionRole;
}

export interface AreaMeasurement {
  id: string;
  kind: 'area';
  points: Point2D[];
  rawArea: number;
  rawPerimeter: number;
  label?: string;
  group?: string;
  role?: DimensionRole;
}

export interface AngleMeasurement {
  id: string;
  kind: 'angle';
  p1: Point2D;
  vertex: Point2D;
  p2: Point2D;
  angleDeg: number;
  label?: string;
  group?: string;
  role?: DimensionRole;
}

export interface CutoutMeasurement {
  id: string;
  kind: 'cutout';
  p1: Point2D;
  p2: Point2D;
  rawLength: number;
  rawHeight: number; // stored in drawing units
  label?: string;
  group?: string;
  role?: DimensionRole;
}

export type Measurement = DistanceMeasurement | CutoutMeasurement | AreaMeasurement | AngleMeasurement;

export interface LayerInfo {
  name: string;
  color: string;
  visible: boolean;
  entityCount: number;
}

export type CadPrimitive =
  | {
      kind: 'line';
      layer: string;
      color: string;
      isDefaultColor?: boolean;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'polyline';
      layer: string;
      color: string;
      isDefaultColor?: boolean;
      points: Point2D[];
      closed: boolean;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'circle';
      layer: string;
      color: string;
      isDefaultColor?: boolean;
      cx: number;
      cy: number;
      r: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'arc';
      layer: string;
      color: string;
      isDefaultColor?: boolean;
      cx: number;
      cy: number;
      r: number;
      startAngle: number;
      endAngle: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'ellipse';
      layer: string;
      color: string;
      isDefaultColor?: boolean;
      cx: number;
      cy: number;
      rx: number;
      ry: number;
      rotation: number;
      startAngle: number;
      endAngle: number;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'solid';
      layer: string;
      color: string;
      isDefaultColor?: boolean;
      points: Point2D[];
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  | {
      kind: 'text';
      layer: string;
      color: string;
      isDefaultColor?: boolean;
      x: number;
      y: number;
      text: string;
      height: number;
      rotation: number;
      align: 'left' | 'center' | 'right';
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    };

export interface SnapIndex {
  cellSize: number;
  originX: number;
  originY: number;
  buckets: Map<string, number[]>;
  primitives: CadPrimitive[];
}

export interface ParsedCadModel {
  fileName: string;
  primitives: CadPrimitive[];
  layers: LayerInfo[];
  bounds: BBox;
  insunits: number;
  detectedUnit: UnitType;
  entityStats: Record<string, number>;
  snapIndex: SnapIndex;
}
