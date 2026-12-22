import { Vector } from "@graphif/data-structures";
import { Line, Rectangle, SymmetryCurve } from "@graphif/shapes";

export type GraphLayoutDirection = "horizontal" | "vertical";
export type GraphLayoutStrategy = "layered" | "circular" | "force";
export type GraphLabelMode = "bezier" | "straight";

export type GraphLayoutNode = {
  id: string;
  width: number;
  height: number;
};

export type GraphLayoutEdge = {
  id: string;
  source: string;
  target: string;
  labelWidth?: number;
  labelHeight?: number;
  shiftIndex?: number;
  canonicalReversed?: boolean;
};

export type GraphLayoutOptions = {
  nodeGap?: number;
  layerGap?: number;
  labelPadding?: number;
  direction?: GraphLayoutDirection;
  labelMode?: GraphLabelMode;
  seed?: number;
};

export type GraphLayoutPoint = { x: number; y: number };

export type GraphLayoutBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type GraphLayoutMetrics = {
  nodeOverlapCount: number;
  labelLabelOverlapCount: number;
  labelNodeOverlapCount: number;
  edgeCrossingCount: number;
  edgeLabelCrossingCount: number;
  edgeNodeIntersectionCount: number;
  width: number;
  height: number;
  area: number;
};

export type GraphLayoutEvaluation = GraphLayoutMetrics & {
  nodeOverlaps: Array<[string, string]>;
  labelLabelOverlaps: Array<[string, string]>;
  labelNodeOverlaps: Array<[string, string]>;
  edgeCrossings: Array<[string, string]>;
  edgeLabelCrossings: Array<[string, string]>;
  edgeNodeIntersections: Array<[string, string]>;
};

type GraphLayoutAnalysis = GraphLayoutEvaluation & {
  nodeOverlapArea: number;
  labelLabelOverlapArea: number;
  labelNodeOverlapArea: number;
  bounds: GraphLayoutBounds;
};

export type GraphGeometryNode = { id: string; rect: Rectangle };
export type GraphGeometryLabel = { id: string; rect: Rectangle };
export type GraphGeometryEdge = {
  id: string;
  source: string;
  target: string;
  start: Vector;
  end: Vector;
  points: Vector[];
};

export type GraphLayoutResult = {
  strategy: GraphLayoutStrategy;
  direction: GraphLayoutDirection;
  positions: Record<string, GraphLayoutPoint>;
  bounds: GraphLayoutBounds;
  metrics: GraphLayoutEvaluation;
};

export type GraphLayoutRequest = GraphLayoutOptions & {
  strategy: GraphLayoutStrategy | "auto";
};

const DEFAULT_NODE_GAP = 56;
const DEFAULT_LAYER_GAP_HORIZONTAL = 150;
const DEFAULT_LAYER_GAP_VERTICAL = 120;
export const GRAPH_LAYOUT_LABEL_PADDING = 12;
const DEFAULT_LABEL_PADDING = GRAPH_LAYOUT_LABEL_PADDING;
const DEFAULT_SEED = 1;
const FORCE_SEED_CANDIDATES = [1, 4, 9, 14, 24, 29, 40, 54, 72, 91, 128, 173, 211, 259, 300];
const SHIFT_BASE_OFFSET = 60;
const EDGE_CURVE_SEGMENTS = 6;

function getNodeGap(options: GraphLayoutOptions): number {
  return options.nodeGap ?? DEFAULT_NODE_GAP;
}

function getLabelMode(options: GraphLayoutOptions): GraphLabelMode {
  return options.labelMode ?? "bezier";
}

function getLabelPadding(options: GraphLayoutOptions): number {
  return options.labelPadding ?? DEFAULT_LABEL_PADDING;
}

function rectOf(node: GraphLayoutNode, position: GraphLayoutPoint): Rectangle {
  return new Rectangle(new Vector(position.x, position.y), new Vector(node.width, node.height));
}

function getShiftedMidPoint(
  sourceRect: Rectangle,
  targetRect: Rectangle,
  edge: Pick<GraphLayoutEdge, "shiftIndex" | "canonicalReversed">,
): Vector {
  const shiftIndex = edge.shiftIndex ?? 0;
  const sourceCenter = sourceRect.center;
  const targetCenter = targetRect.center;
  const midPoint = Vector.average(sourceCenter, targetCenter);
  if (shiftIndex === 0) return midPoint;
  const canonicalFrom = edge.canonicalReversed ? targetCenter : sourceCenter;
  const canonicalTo = edge.canonicalReversed ? sourceCenter : targetCenter;
  return midPoint.add(
    canonicalTo
      .subtract(canonicalFrom)
      .normalize()
      .rotateDegrees(90)
      .multiply(shiftIndex * SHIFT_BASE_OFFSET),
  );
}

function buildShiftedCurve(
  sourceRect: Rectangle,
  targetRect: Rectangle,
  edge: Pick<GraphLayoutEdge, "shiftIndex" | "canonicalReversed">,
): SymmetryCurve {
  const sourceCenter = sourceRect.center;
  const targetCenter = targetRect.center;
  const shiftingMidPoint = getShiftedMidPoint(sourceRect, targetRect, edge);
  const startLine = new Line(sourceCenter, shiftingMidPoint);
  const endLine = new Line(shiftingMidPoint, targetCenter);
  let startPoint = sourceRect.getLineIntersectionPoint(startLine);
  if (startPoint.equals(sourceCenter)) {
    startPoint = sourceRect.getLineIntersectionPoint(endLine);
  }
  let endPoint = targetRect.getLineIntersectionPoint(endLine);
  if (endPoint.equals(targetCenter)) {
    endPoint = targetRect.getLineIntersectionPoint(startLine);
  }
  return new SymmetryCurve(
    startPoint,
    startLine.direction(),
    endPoint,
    endLine.direction().multiply(-1),
    Math.abs(endPoint.subtract(startPoint).magnitude()) / 2,
  );
}

function buildUnshiftedCurve(sourceRect: Rectangle, targetRect: Rectangle): SymmetryCurve {
  const centerLine = new Line(sourceRect.center, targetRect.center);
  const start = sourceRect.getLineIntersectionPoint(centerLine);
  const end = targetRect.getLineIntersectionPoint(centerLine);
  const startDirection = sourceRect.getNormalVectorAt(start);
  const endDirection = targetRect.getNormalVectorAt(end);
  return new SymmetryCurve(start, startDirection, end, endDirection);
}

function getEdgeCurve(
  sourceRect: Rectangle,
  targetRect: Rectangle,
  edge: Pick<GraphLayoutEdge, "shiftIndex" | "canonicalReversed">,
): SymmetryCurve {
  return (edge.shiftIndex ?? 0) !== 0
    ? buildShiftedCurve(sourceRect, targetRect, edge)
    : buildUnshiftedCurve(sourceRect, targetRect);
}

function sampleCurve(curve: SymmetryCurve): Vector[] {
  const points: Vector[] = [];
  for (let index = 0; index <= EDGE_CURVE_SEGMENTS; index++) {
    points.push(curve.bezier.getPointByT(index / EDGE_CURVE_SEGMENTS));
  }
  return points;
}

function buildEdgePolyline(
  sourceRect: Rectangle,
  targetRect: Rectangle,
  edge: Pick<GraphLayoutEdge, "shiftIndex" | "canonicalReversed">,
  labelMode: GraphLabelMode,
): Vector[] {
  if (labelMode === "bezier") {
    return sampleCurve(getEdgeCurve(sourceRect, targetRect, edge));
  }
  const sourceCenter = sourceRect.center;
  const targetCenter = targetRect.center;
  if ((edge.shiftIndex ?? 0) !== 0) {
    const shiftingMidPoint = getShiftedMidPoint(sourceRect, targetRect, edge);
    const startLine = new Line(sourceCenter, shiftingMidPoint);
    const endLine = new Line(shiftingMidPoint, targetCenter);
    const start = sourceRect.getLineIntersectionPoint(startLine);
    const end = targetRect.getLineIntersectionPoint(endLine);
    return [start, shiftingMidPoint, end];
  }
  const centerLine = new Line(sourceCenter, targetCenter);
  return [sourceRect.getLineIntersectionPoint(centerLine), targetRect.getLineIntersectionPoint(centerLine)];
}

/**
 * 按真实渲染规则估算连线文字的绘制中心。
 * bezier 模式复刻 SymmetryCurveEdgeRenderer：文字落在对称贝塞尔曲线中点；
 * straight 模式对应 LineEdge.textRectangle 的中点（多重边使用 shiftingMidPoint）。
 */
export function computeEdgeLabelCenter(
  sourceRect: Rectangle,
  targetRect: Rectangle,
  edge: Pick<GraphLayoutEdge, "shiftIndex" | "canonicalReversed">,
  labelMode: GraphLabelMode,
): Vector {
  if (labelMode === "bezier") {
    return getEdgeCurve(sourceRect, targetRect, edge).bezier.getPointByT(0.5);
  }
  if ((edge.shiftIndex ?? 0) !== 0) {
    return getShiftedMidPoint(sourceRect, targetRect, edge);
  }
  const centerLine = new Line(sourceRect.center, targetRect.center);
  const start = sourceRect.getLineIntersectionPoint(centerLine);
  const end = targetRect.getLineIntersectionPoint(centerLine);
  return new Line(start, end).midPoint();
}

function createLabelRect(center: Vector, edge: GraphLayoutEdge, padding: number): Rectangle | undefined {
  if (!edge.labelWidth || !edge.labelHeight || edge.labelWidth <= 0 || edge.labelHeight <= 0) {
    return undefined;
  }
  const width = edge.labelWidth + padding * 2;
  const height = edge.labelHeight + padding * 2;
  return new Rectangle(new Vector(center.x - width / 2, center.y - height / 2), new Vector(width, height));
}

function cross(a: Vector, b: Vector, c: Vector): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function doSegmentsCross(a: Vector, b: Vector, c: Vector, d: Vector): boolean {
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function isPointOnSegment(point: Vector, start: Vector, end: Vector): boolean {
  const epsilon = 1e-7;
  if (Math.abs(cross(start, end, point)) > epsilon) return false;
  return (
    point.x >= Math.min(start.x, end.x) - epsilon &&
    point.x <= Math.max(start.x, end.x) + epsilon &&
    point.y >= Math.min(start.y, end.y) - epsilon &&
    point.y <= Math.max(start.y, end.y) + epsilon
  );
}

function doSegmentsIntersectInclusive(a: Vector, b: Vector, c: Vector, d: Vector): boolean {
  if (doSegmentsCross(a, b, c, d)) return true;
  return (
    isPointOnSegment(a, c, d) || isPointOnSegment(b, c, d) || isPointOnSegment(c, a, b) || isPointOnSegment(d, a, b)
  );
}

function polylinesCross(first: Vector[], second: Vector[]): boolean {
  for (let i = 0; i < first.length - 1; i++) {
    for (let j = 0; j < second.length - 1; j++) {
      if (doSegmentsCross(first[i], first[i + 1], second[j], second[j + 1])) {
        return true;
      }
    }
  }
  return false;
}

function isPointInRect(point: Vector, rect: Rectangle): boolean {
  return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
}

function segmentIntersectsRect(start: Vector, end: Vector, rect: Rectangle): boolean {
  if (isPointInRect(start, rect) || isPointInRect(end, rect)) return true;
  const leftTop = new Vector(rect.left, rect.top);
  const rightTop = new Vector(rect.right, rect.top);
  const rightBottom = new Vector(rect.right, rect.bottom);
  const leftBottom = new Vector(rect.left, rect.bottom);
  return (
    doSegmentsIntersectInclusive(start, end, leftTop, rightTop) ||
    doSegmentsIntersectInclusive(start, end, rightTop, rightBottom) ||
    doSegmentsIntersectInclusive(start, end, rightBottom, leftBottom) ||
    doSegmentsIntersectInclusive(start, end, leftBottom, leftTop)
  );
}

function polylineIntersectsRect(points: Vector[], rect: Rectangle): boolean {
  for (let i = 0; i < points.length - 1; i++) {
    if (segmentIntersectsRect(points[i], points[i + 1], rect)) {
      return true;
    }
  }
  return false;
}

function overlapArea(first: Rectangle, second: Rectangle): number {
  const overlap = first.getOverlapSize(second);
  return overlap.x * overlap.y;
}

function summarizeGeometry(
  nodeGeometries: GraphGeometryNode[],
  labelGeometries: GraphGeometryLabel[],
  edgeGeometries: GraphGeometryEdge[],
): GraphLayoutAnalysis {
  const nodeRects = new Map(nodeGeometries.map(({ id, rect }) => [id, rect]));
  const labelRects = new Map(labelGeometries.map(({ id, rect }) => [id, rect]));

  const nodeOverlaps: Array<[string, string]> = [];
  let nodeOverlapArea = 0;
  const nodeIds = nodeGeometries.map(({ id }) => id);
  for (let i = 0; i < nodeIds.length; i++) {
    for (let j = i + 1; j < nodeIds.length; j++) {
      if (nodeRects.get(nodeIds[i])!.isCollideWith(nodeRects.get(nodeIds[j])!)) {
        nodeOverlaps.push([nodeIds[i], nodeIds[j]]);
        nodeOverlapArea += overlapArea(nodeRects.get(nodeIds[i])!, nodeRects.get(nodeIds[j])!);
      }
    }
  }

  const labelLabelOverlaps: Array<[string, string]> = [];
  let labelLabelOverlapArea = 0;
  const labelIds = [...labelRects.keys()];
  for (let i = 0; i < labelIds.length; i++) {
    for (let j = i + 1; j < labelIds.length; j++) {
      if (labelRects.get(labelIds[i])!.isCollideWith(labelRects.get(labelIds[j])!)) {
        labelLabelOverlaps.push([labelIds[i], labelIds[j]]);
        labelLabelOverlapArea += overlapArea(labelRects.get(labelIds[i])!, labelRects.get(labelIds[j])!);
      }
    }
  }

  const labelNodeOverlaps: Array<[string, string]> = [];
  let labelNodeOverlapArea = 0;
  for (const labelId of labelIds) {
    const labelRect = labelRects.get(labelId)!;
    for (const nodeId of nodeIds) {
      if (labelRect.isCollideWith(nodeRects.get(nodeId)!)) {
        labelNodeOverlaps.push([labelId, nodeId]);
        labelNodeOverlapArea += overlapArea(labelRect, nodeRects.get(nodeId)!);
      }
    }
  }

  const edgeCrossings: Array<[string, string]> = [];
  const validEdges = edgeGeometries.filter(
    (edge) => edge.source !== edge.target && nodeRects.has(edge.source) && nodeRects.has(edge.target),
  );
  for (let i = 0; i < validEdges.length; i++) {
    const first = validEdges[i];
    for (let j = i + 1; j < validEdges.length; j++) {
      const second = validEdges[j];
      if (
        first.source === second.source ||
        first.source === second.target ||
        first.target === second.source ||
        first.target === second.target
      ) {
        continue;
      }
      if (polylinesCross(first.points, second.points)) {
        edgeCrossings.push([first.id, second.id]);
      }
    }
  }

  const edgeLabelCrossings: Array<[string, string]> = [];
  for (const labelId of labelIds) {
    const labelRect = labelRects.get(labelId)!;
    for (const edge of validEdges) {
      if (edge.id === labelId) continue;
      if (polylineIntersectsRect(edge.points, labelRect)) {
        edgeLabelCrossings.push([labelId, edge.id]);
      }
    }
  }

  const edgeNodeIntersections: Array<[string, string]> = [];
  for (const edge of validEdges) {
    for (const nodeId of nodeIds) {
      if (nodeId === edge.source || nodeId === edge.target) continue;
      if (polylineIntersectsRect(edge.points, nodeRects.get(nodeId)!)) {
        edgeNodeIntersections.push([edge.id, nodeId]);
      }
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const include = (rect: Rectangle) => {
    minX = Math.min(minX, rect.left);
    minY = Math.min(minY, rect.top);
    maxX = Math.max(maxX, rect.right);
    maxY = Math.max(maxY, rect.bottom);
  };
  for (const rect of nodeRects.values()) include(rect);
  for (const rect of labelRects.values()) include(rect);

  const bounds: GraphLayoutBounds = Number.isFinite(minX)
    ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    : { x: 0, y: 0, width: 0, height: 0 };

  return {
    nodeOverlapCount: nodeOverlaps.length,
    labelLabelOverlapCount: labelLabelOverlaps.length,
    labelNodeOverlapCount: labelNodeOverlaps.length,
    edgeCrossingCount: edgeCrossings.length,
    edgeLabelCrossingCount: edgeLabelCrossings.length,
    edgeNodeIntersectionCount: edgeNodeIntersections.length,
    width: bounds.width,
    height: bounds.height,
    area: bounds.width * bounds.height,
    nodeOverlaps,
    labelLabelOverlaps,
    labelNodeOverlaps,
    edgeCrossings,
    edgeLabelCrossings,
    edgeNodeIntersections,
    nodeOverlapArea,
    labelLabelOverlapArea,
    labelNodeOverlapArea,
    bounds,
  };
}

export function summarizeLayoutGeometry(
  nodeGeometries: GraphGeometryNode[],
  labelGeometries: GraphGeometryLabel[],
  edgeGeometries: GraphGeometryEdge[],
): GraphLayoutEvaluation {
  const analysis = summarizeGeometry(nodeGeometries, labelGeometries, edgeGeometries);
  return {
    nodeOverlapCount: analysis.nodeOverlapCount,
    labelLabelOverlapCount: analysis.labelLabelOverlapCount,
    labelNodeOverlapCount: analysis.labelNodeOverlapCount,
    edgeCrossingCount: analysis.edgeCrossingCount,
    edgeLabelCrossingCount: analysis.edgeLabelCrossingCount,
    edgeNodeIntersectionCount: analysis.edgeNodeIntersectionCount,
    width: analysis.width,
    height: analysis.height,
    area: analysis.area,
    nodeOverlaps: analysis.nodeOverlaps,
    labelLabelOverlaps: analysis.labelLabelOverlaps,
    labelNodeOverlaps: analysis.labelNodeOverlaps,
    edgeCrossings: analysis.edgeCrossings,
    edgeLabelCrossings: analysis.edgeLabelCrossings,
    edgeNodeIntersections: analysis.edgeNodeIntersections,
  };
}

function analyzeGraphLayout(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  positions: Record<string, GraphLayoutPoint>,
  options: GraphLayoutOptions = {},
): GraphLayoutAnalysis {
  const labelMode = getLabelMode(options);
  const labelPadding = getLabelPadding(options);
  const nodeGeometries: GraphGeometryNode[] = [];
  const nodeRects = new Map<string, Rectangle>();
  for (const node of nodes) {
    const position = positions[node.id];
    if (!position) continue;
    const rect = rectOf(node, position);
    nodeRects.set(node.id, rect);
    nodeGeometries.push({ id: node.id, rect });
  }

  const labelGeometries: GraphGeometryLabel[] = [];
  for (const edge of edges) {
    const sourceRect = nodeRects.get(edge.source);
    const targetRect = nodeRects.get(edge.target);
    if (!sourceRect || !targetRect) continue;
    const center = computeEdgeLabelCenter(sourceRect, targetRect, edge, labelMode);
    const labelRect = createLabelRect(center, edge, labelPadding);
    if (labelRect) labelGeometries.push({ id: edge.id, rect: labelRect });
  }

  const edgeGeometries: GraphGeometryEdge[] = [];
  for (const edge of edges) {
    const sourceRect = nodeRects.get(edge.source);
    const targetRect = nodeRects.get(edge.target);
    if (!sourceRect || !targetRect) continue;
    const points = buildEdgePolyline(sourceRect, targetRect, edge, labelMode);
    edgeGeometries.push({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      start: points[0] ?? sourceRect.center,
      end: points.at(-1) ?? targetRect.center,
      points,
    });
  }

  return summarizeGeometry(nodeGeometries, labelGeometries, edgeGeometries);
}

export function evaluateGraphLayout(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  positions: Record<string, GraphLayoutPoint>,
  options: GraphLayoutOptions = {},
): GraphLayoutEvaluation {
  const analysis = analyzeGraphLayout(nodes, edges, positions, options);
  return {
    nodeOverlapCount: analysis.nodeOverlapCount,
    labelLabelOverlapCount: analysis.labelLabelOverlapCount,
    labelNodeOverlapCount: analysis.labelNodeOverlapCount,
    edgeCrossingCount: analysis.edgeCrossingCount,
    edgeLabelCrossingCount: analysis.edgeLabelCrossingCount,
    edgeNodeIntersectionCount: analysis.edgeNodeIntersectionCount,
    width: analysis.width,
    height: analysis.height,
    area: analysis.area,
    nodeOverlaps: analysis.nodeOverlaps,
    labelLabelOverlaps: analysis.labelLabelOverlaps,
    labelNodeOverlaps: analysis.labelNodeOverlaps,
    edgeCrossings: analysis.edgeCrossings,
    edgeLabelCrossings: analysis.edgeLabelCrossings,
    edgeNodeIntersections: analysis.edgeNodeIntersections,
  };
}

export function getGraphLayoutBounds(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  positions: Record<string, GraphLayoutPoint>,
  options: GraphLayoutOptions = {},
): GraphLayoutBounds {
  return analyzeGraphLayout(nodes, edges, positions, options).bounds;
}

type SimpleEdge = { source: string; target: string };

function collectSimpleEdges(nodes: GraphLayoutNode[], edges: GraphLayoutEdge[]): SimpleEdge[] {
  const validIds = new Set(nodes.map((node) => node.id));
  const seen = new Set<string>();
  const result: SimpleEdge[] = [];
  for (const edge of edges) {
    if (!validIds.has(edge.source) || !validIds.has(edge.target) || edge.source === edge.target) continue;
    const key = `${edge.source}\u0000${edge.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ source: edge.source, target: edge.target });
  }
  return result;
}

function buildUndirectedAdjacency(nodes: GraphLayoutNode[], simpleEdges: SimpleEdge[]): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  const seen = new Set<string>();
  for (const edge of simpleEdges) {
    const key = edge.source < edge.target ? `${edge.source}\u0000${edge.target}` : `${edge.target}\u0000${edge.source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    adjacency.get(edge.source)?.push(edge.target);
    adjacency.get(edge.target)?.push(edge.source);
  }
  return adjacency;
}

function normalizePositions(
  nodes: GraphLayoutNode[],
  positions: Record<string, GraphLayoutPoint>,
): Record<string, GraphLayoutPoint> {
  let minX = Infinity;
  let minY = Infinity;
  for (const node of nodes) {
    const position = positions[node.id];
    if (!position) continue;
    minX = Math.min(minX, position.x);
    minY = Math.min(minY, position.y);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return positions;
  const normalized: Record<string, GraphLayoutPoint> = {};
  for (const node of nodes) {
    const position = positions[node.id];
    if (!position) continue;
    normalized[node.id] = { x: position.x - minX, y: position.y - minY };
  }
  return normalized;
}

function findFeedbackEdges(nodes: GraphLayoutNode[], simpleEdges: SimpleEdge[]): Set<string> {
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node.id, []);
  for (const edge of simpleEdges) adjacency.get(edge.source)!.push(edge.target);
  const state = new Map<string, 0 | 1 | 2>();
  const backEdges = new Set<string>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const target of adjacency.get(id) ?? []) {
      const targetState = state.get(target) ?? 0;
      if (targetState === 1) {
        backEdges.add(`${id}\u0000${target}`);
      } else if (targetState === 0) {
        visit(target);
      }
    }
    state.set(id, 2);
  };
  for (const node of nodes) {
    if ((state.get(node.id) ?? 0) === 0) visit(node.id);
  }
  return backEdges;
}

function countLayerCrossings(layers: string[][], dagEdges: SimpleEdge[]): number {
  const layerOf = new Map<string, number>();
  const positionInLayer = new Map<string, number>();
  layers.forEach((layer, layerIndex) => {
    layer.forEach((id, position) => {
      layerOf.set(id, layerIndex);
      positionInLayer.set(id, position);
    });
  });
  let total = 0;
  for (let layerIndex = 0; layerIndex < layers.length - 1; layerIndex++) {
    const pairs: Array<[number, number]> = [];
    for (const edge of dagEdges) {
      if (layerOf.get(edge.source) === layerIndex && layerOf.get(edge.target) === layerIndex + 1) {
        pairs.push([positionInLayer.get(edge.source)!, positionInLayer.get(edge.target)!]);
      }
    }
    for (let i = 0; i < pairs.length; i++) {
      for (let j = i + 1; j < pairs.length; j++) {
        if ((pairs[i][0] - pairs[j][0]) * (pairs[i][1] - pairs[j][1]) < 0) total++;
      }
    }
  }
  return total;
}

function orderLayers(layers: string[][], dagEdges: SimpleEdge[]): string[][] {
  const predecessors = new Map<string, string[]>();
  const successors = new Map<string, string[]>();
  for (const layer of layers) {
    for (const id of layer) {
      predecessors.set(id, []);
      successors.set(id, []);
    }
  }
  for (const edge of dagEdges) {
    successors.get(edge.source)?.push(edge.target);
    predecessors.get(edge.target)?.push(edge.source);
  }

  const current = layers.map((layer) => [...layer]);
  let best = current.map((layer) => [...layer]);
  let bestCrossings = countLayerCrossings(current, dagEdges);

  const sortLayer = (
    layer: string[],
    neighborMap: Map<string, string[]>,
    neighborPositions: Map<string, number>,
  ): string[] => {
    const entries = layer.map((id, index) => {
      const neighbors = (neighborMap.get(id) ?? []).filter((neighbor) => neighborPositions.has(neighbor));
      const barycenter = neighbors.length
        ? neighbors.reduce((sum, neighbor) => sum + neighborPositions.get(neighbor)!, 0) / neighbors.length
        : index;
      return { id, index, barycenter };
    });
    entries.sort((left, right) => left.barycenter - right.barycenter || left.index - right.index);
    return entries.map((entry) => entry.id);
  };

  for (let sweep = 0; sweep < 6; sweep++) {
    for (let layerIndex = 1; layerIndex < current.length; layerIndex++) {
      const previousPositions = new Map(current[layerIndex - 1].map((id, index) => [id, index]));
      current[layerIndex] = sortLayer(current[layerIndex], predecessors, previousPositions);
    }
    for (let layerIndex = current.length - 2; layerIndex >= 0; layerIndex--) {
      const nextPositions = new Map(current[layerIndex + 1].map((id, index) => [id, index]));
      current[layerIndex] = sortLayer(current[layerIndex], successors, nextPositions);
    }
    const crossings = countLayerCrossings(current, dagEdges);
    if (crossings < bestCrossings) {
      bestCrossings = crossings;
      best = current.map((layer) => [...layer]);
    }
  }
  return best;
}

function layoutLayered(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  options: GraphLayoutOptions,
): Record<string, GraphLayoutPoint> {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const nodeGap = getNodeGap(options);
  const horizontal = (options.direction ?? "horizontal") === "horizontal";
  const simpleEdges = collectSimpleEdges(nodes, edges);
  const backEdges = findFeedbackEdges(nodes, simpleEdges);
  const dagEdges: SimpleEdge[] = simpleEdges.map((edge) =>
    backEdges.has(`${edge.source}\u0000${edge.target}`) ? { source: edge.target, target: edge.source } : edge,
  );

  const outgoing = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const node of nodes) {
    outgoing.set(node.id, []);
    inDegree.set(node.id, 0);
  }
  for (const edge of dagEdges) {
    outgoing.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const layerOf = new Map<string, number>();
  for (const node of nodes) layerOf.set(node.id, 0);
  const queue = nodes.filter((node) => inDegree.get(node.id) === 0).map((node) => node.id);
  let processed = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    processed++;
    for (const next of outgoing.get(current) ?? []) {
      layerOf.set(next, Math.max(layerOf.get(next) ?? 0, (layerOf.get(current) ?? 0) + 1));
      inDegree.set(next, (inDegree.get(next) ?? 0) - 1);
      if (inDegree.get(next) === 0) queue.push(next);
    }
  }
  if (processed < nodes.length) {
    for (const node of nodes) layerOf.set(node.id, layerOf.get(node.id) ?? 0);
  }

  const maxLayer = Math.max(0, ...nodes.map((node) => layerOf.get(node.id) ?? 0));
  const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const node of nodes) layers[layerOf.get(node.id) ?? 0].push(node.id);

  const ordered = orderLayers(layers, dagEdges);
  const thicknessOf = (id: string) => {
    const node = nodeById.get(id)!;
    return horizontal ? node.width : node.height;
  };
  const breadthOf = (id: string) => {
    const node = nodeById.get(id)!;
    return horizontal ? node.height : node.width;
  };

  const layerThickness = ordered.map((layer) => layer.reduce((max, id) => Math.max(max, thicknessOf(id)), 0));
  const layerGap = options.layerGap ?? (horizontal ? DEFAULT_LAYER_GAP_HORIZONTAL : DEFAULT_LAYER_GAP_VERTICAL);
  const layerStart: number[] = [];
  let cursor = 0;
  for (let layerIndex = 0; layerIndex < ordered.length; layerIndex++) {
    layerStart.push(cursor);
    cursor += layerThickness[layerIndex] + layerGap;
  }

  const centers = new Map<string, number>();
  for (const layer of ordered) {
    const total = layer.reduce((sum, id) => sum + breadthOf(id), 0) + Math.max(0, layer.length - 1) * nodeGap;
    let position = -total / 2;
    for (const id of layer) {
      centers.set(id, position + breadthOf(id) / 2);
      position += breadthOf(id) + nodeGap;
    }
  }

  const neighbors = buildUndirectedAdjacency(nodes, simpleEdges);
  const alignLayer = (layerIndex: number, neighborLayerIndex: number) => {
    const layer = ordered[layerIndex];
    const neighborPositions = new Map(ordered[neighborLayerIndex].map((id) => [id, centers.get(id)!]));
    const desired = new Map<string, number>();
    for (const id of layer) {
      const neighborCenters = (neighbors.get(id) ?? [])
        .filter((neighbor) => neighborPositions.has(neighbor))
        .map((neighbor) => neighborPositions.get(neighbor)!);
      if (neighborCenters.length > 0) {
        desired.set(id, neighborCenters.reduce((sum, value) => sum + value, 0) / neighborCenters.length);
      }
    }
    if (desired.size === 0) return;
    const tops: number[] = [];
    for (let index = 0; index < layer.length; index++) {
      const id = layer[index];
      let top = (desired.get(id) ?? centers.get(id)!) - breadthOf(id) / 2;
      if (index > 0) {
        const previousId = layer[index - 1];
        top = Math.max(top, tops[index - 1] + breadthOf(previousId) + nodeGap);
      }
      tops.push(top);
    }
    let desiredSum = 0;
    let currentSum = 0;
    let count = 0;
    layer.forEach((id, index) => {
      if (!desired.has(id)) return;
      desiredSum += desired.get(id)!;
      currentSum += tops[index] + breadthOf(id) / 2;
      count++;
    });
    if (count > 0) {
      const shift = (desiredSum - currentSum) / count;
      layer.forEach((id, index) => {
        tops[index] += shift;
        centers.set(id, tops[index] + breadthOf(id) / 2);
      });
    }
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let layerIndex = 1; layerIndex < ordered.length; layerIndex++) {
      alignLayer(layerIndex, layerIndex - 1);
    }
    for (let layerIndex = ordered.length - 2; layerIndex >= 0; layerIndex--) {
      alignLayer(layerIndex, layerIndex + 1);
    }
  }

  const positions: Record<string, GraphLayoutPoint> = {};
  ordered.forEach((layer, layerIndex) => {
    for (const id of layer) {
      const start = layerStart[layerIndex] + (layerThickness[layerIndex] - thicknessOf(id)) / 2;
      const breadthTop = centers.get(id)! - breadthOf(id) / 2;
      positions[id] = horizontal ? { x: start, y: breadthTop } : { x: breadthTop, y: start };
    }
  });
  return normalizePositions(nodes, positions);
}

function countCircularCrossings(order: string[], simpleEdges: SimpleEdge[]): number {
  const indexOf = new Map(order.map((id, index) => [id, index]));
  let crossings = 0;
  for (let i = 0; i < simpleEdges.length; i++) {
    const first = simpleEdges[i];
    for (let j = i + 1; j < simpleEdges.length; j++) {
      const second = simpleEdges[j];
      if (
        first.source === second.source ||
        first.source === second.target ||
        first.target === second.source ||
        first.target === second.target
      ) {
        continue;
      }
      const a = indexOf.get(first.source)!;
      const b = indexOf.get(first.target)!;
      const c = indexOf.get(second.source)!;
      const d = indexOf.get(second.target)!;
      const between = (value: number, start: number, end: number) =>
        start < end ? value > start && value < end : value > start || value < end;
      if (between(c, a, b) !== between(d, a, b) && between(a, c, d) !== between(b, c, d)) {
        crossings++;
      }
    }
  }
  return crossings;
}

function layoutCircular(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  options: GraphLayoutOptions,
): Record<string, GraphLayoutPoint> {
  if (nodes.length === 0) return {};
  const nodeGap = getNodeGap(options);
  if (nodes.length === 1) return { [nodes[0].id]: { x: 0, y: 0 } };
  const simpleEdges = collectSimpleEdges(nodes, edges);
  const adjacency = buildUndirectedAdjacency(nodes, simpleEdges);
  const inputIndex = new Map(nodes.map((node, index) => [node.id, index]));
  const degree = (id: string) => adjacency.get(id)?.length ?? 0;

  const startId = [...nodes].sort(
    (left, right) => degree(right.id) - degree(left.id) || inputIndex.get(left.id)! - inputIndex.get(right.id)!,
  )[0].id;
  const order: string[] = [];
  const visited = new Set<string>();
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    order.push(current);
    const nextNodes = [...(adjacency.get(current) ?? [])].sort(
      (left, right) => degree(right) - degree(left) || inputIndex.get(left)! - inputIndex.get(right)!,
    );
    for (const next of nextNodes) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  for (const node of nodes) {
    if (!visited.has(node.id)) order.push(node.id);
  }

  const currentOrder = [...order];
  let bestCrossings = countCircularCrossings(currentOrder, simpleEdges);
  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    for (let index = 0; index < currentOrder.length; index++) {
      const nextIndex = (index + 1) % currentOrder.length;
      [currentOrder[index], currentOrder[nextIndex]] = [currentOrder[nextIndex], currentOrder[index]];
      const crossings = countCircularCrossings(currentOrder, simpleEdges);
      if (crossings < bestCrossings) {
        bestCrossings = crossings;
        improved = true;
      } else {
        [currentOrder[index], currentOrder[nextIndex]] = [currentOrder[nextIndex], currentOrder[index]];
      }
    }
    if (!improved) break;
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const count = currentOrder.length;
  const averageBreadth = nodes.reduce((sum, node) => sum + Math.max(node.width, node.height), 0) / nodes.length;
  let radius = Math.max(120, (averageBreadth + nodeGap) / (2 * Math.sin(Math.PI / count)));
  const place = (
    candidateOrder: string[],
    angleOffset: number,
    currentRadius: number,
  ): Record<string, GraphLayoutPoint> => {
    const positions: Record<string, GraphLayoutPoint> = {};
    candidateOrder.forEach((id, index) => {
      const node = nodeById.get(id)!;
      const angle = -Math.PI / 2 + angleOffset + (index * 2 * Math.PI) / count;
      const centerX = currentRadius * Math.cos(angle);
      const centerY = currentRadius * Math.sin(angle);
      positions[id] = { x: centerX - node.width / 2, y: centerY - node.height / 2 };
    });
    return positions;
  };
  let positions = place(currentOrder, 0, radius);
  for (let attempt = 0; attempt < 200; attempt++) {
    if (!hasNodeOverlapWithGap(nodes, positions, nodeGap)) break;
    radius *= 1.05;
    positions = place(currentOrder, 0, radius);
  }
  return normalizePositions(nodes, positions);
}

function hasNodeOverlapWithGap(
  nodes: GraphLayoutNode[],
  positions: Record<string, GraphLayoutPoint>,
  gap: number,
): boolean {
  for (let i = 0; i < nodes.length; i++) {
    const first = positions[nodes[i].id];
    if (!first) continue;
    const firstRect = rectOf(nodes[i], first);
    for (let j = i + 1; j < nodes.length; j++) {
      const second = positions[nodes[j].id];
      if (!second) continue;
      const secondRect = rectOf(nodes[j], second);
      if (
        firstRect.left < secondRect.right + gap &&
        firstRect.right + gap > secondRect.left &&
        firstRect.top < secondRect.bottom + gap &&
        firstRect.bottom + gap > secondRect.top
      ) {
        return true;
      }
    }
  }
  return false;
}

function separateNodeOverlaps(
  nodes: GraphLayoutNode[],
  positions: Record<string, GraphLayoutPoint>,
  gap: number,
): void {
  if (nodes.length < 2) return;
  for (let iteration = 0; iteration < 160; iteration++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const first = nodes[i];
        const second = nodes[j];
        const firstPos = positions[first.id];
        const secondPos = positions[second.id];
        if (!firstPos || !secondPos) continue;
        const dx = secondPos.x + second.width / 2 - (firstPos.x + first.width / 2);
        const dy = secondPos.y + second.height / 2 - (firstPos.y + first.height / 2);
        const overlapX = (first.width + second.width) / 2 + gap - Math.abs(dx);
        const overlapY = (first.height + second.height) / 2 + gap - Math.abs(dy);
        if (overlapX <= 0 || overlapY <= 0) continue;
        moved = true;
        if (overlapX <= overlapY) {
          const direction = dx >= 0 ? 1 : -1;
          firstPos.x -= (direction * overlapX) / 2;
          secondPos.x += (direction * overlapX) / 2;
        } else {
          const direction = dy >= 0 ? 1 : -1;
          firstPos.y -= (direction * overlapY) / 2;
          secondPos.y += (direction * overlapY) / 2;
        }
      }
    }
    if (!moved) break;
  }
}

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function layoutForce(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  options: GraphLayoutOptions,
): Record<string, GraphLayoutPoint> {
  if (nodes.length === 0) return {};
  if (nodes.length === 1) return { [nodes[0].id]: { x: 0, y: 0 } };
  const nodeGap = getNodeGap(options);
  const random = createSeededRandom(options.seed ?? DEFAULT_SEED);
  const simpleEdges = collectSimpleEdges(nodes, edges);
  const undirected = new Map<string, SimpleEdge>();
  for (const edge of simpleEdges) {
    const key = edge.source < edge.target ? `${edge.source}\u0000${edge.target}` : `${edge.target}\u0000${edge.source}`;
    if (!undirected.has(key)) undirected.set(key, edge);
  }
  const attractionEdges = [...undirected.values()];
  const idealLength = 240;
  const area = idealLength * idealLength * Math.max(1, nodes.length);
  const width = Math.sqrt(area);
  const height = width;
  const positions: Record<string, GraphLayoutPoint> = {};
  for (const node of nodes) {
    const centerX = width / 2 + (random() - 0.5) * width * 0.6;
    const centerY = height / 2 + (random() - 0.5) * height * 0.6;
    positions[node.id] = { x: centerX - node.width / 2, y: centerY - node.height / 2 };
  }

  const displacement = new Map<string, GraphLayoutPoint>();
  for (const node of nodes) displacement.set(node.id, { x: 0, y: 0 });
  const centerOf = (id: string): Vector => {
    const position = positions[id];
    const node = nodes.find((item) => item.id === id)!;
    return new Vector(position.x + node.width / 2, position.y + node.height / 2);
  };
  const nodeWidth = new Map(nodes.map((node) => [node.id, node.width]));
  const nodeHeight = new Map(nodes.map((node) => [node.id, node.height]));

  let temperature = Math.max(60, width / 8);
  const iterations = nodes.length > 20 ? 180 : 260;
  for (let iteration = 0; iteration < iterations; iteration++) {
    for (const point of displacement.values()) {
      point.x = 0;
      point.y = 0;
    }
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const first = centerOf(nodes[i].id);
        const second = centerOf(nodes[j].id);
        let dx = first.x - second.x;
        let dy = first.y - second.y;
        let distance = Math.hypot(dx, dy);
        if (distance < 0.01) {
          dx = 0.01 * (i - j);
          dy = 0.01;
          distance = Math.hypot(dx, dy);
        }
        const minimumDistance =
          ((nodeWidth.get(nodes[i].id)! + nodeWidth.get(nodes[j].id)!) / 2 +
            (nodeHeight.get(nodes[i].id)! + nodeHeight.get(nodes[j].id)!) / 2) /
            2 +
          nodeGap;
        const repulsion = (idealLength * idealLength) / distance;
        const extra = distance < minimumDistance ? (minimumDistance - distance) * 1.2 : 0;
        const force = repulsion + extra;
        const fx = (dx / distance) * force;
        const fy = (dy / distance) * force;
        const firstDisp = displacement.get(nodes[i].id)!;
        const secondDisp = displacement.get(nodes[j].id)!;
        firstDisp.x += fx;
        firstDisp.y += fy;
        secondDisp.x -= fx;
        secondDisp.y -= fy;
      }
    }
    for (const edge of attractionEdges) {
      const first = centerOf(edge.source);
      const second = centerOf(edge.target);
      const dx = first.x - second.x;
      const dy = first.y - second.y;
      const distance = Math.max(0.01, Math.hypot(dx, dy));
      const force = (distance * distance) / idealLength;
      const fx = (dx / distance) * force;
      const fy = (dy / distance) * force;
      const firstDisp = displacement.get(edge.source)!;
      const secondDisp = displacement.get(edge.target)!;
      firstDisp.x -= fx;
      firstDisp.y -= fy;
      secondDisp.x += fx;
      secondDisp.y += fy;
    }
    for (const node of nodes) {
      const disp = displacement.get(node.id)!;
      const length = Math.hypot(disp.x, disp.y);
      if (length > 0.0001) {
        const step = Math.min(length, temperature);
        positions[node.id].x += (disp.x / length) * step;
        positions[node.id].y += (disp.y / length) * step;
      }
    }
    temperature *= 0.98;
  }

  separateNodeOverlaps(nodes, positions, nodeGap);
  return normalizePositions(nodes, positions);
}

function evaluatePenalty(
  analysis: GraphLayoutAnalysis,
  positions: Record<string, GraphLayoutPoint>,
  initialPositions: Record<string, GraphLayoutPoint>,
): number {
  const overlapCount = analysis.nodeOverlapCount + analysis.labelLabelOverlapCount + analysis.labelNodeOverlapCount;
  const overlap = analysis.nodeOverlapArea + analysis.labelLabelOverlapArea + analysis.labelNodeOverlapArea;
  let displacement = 0;
  for (const id of Object.keys(initialPositions)) {
    const position = positions[id];
    const initial = initialPositions[id];
    if (!position || !initial) continue;
    displacement += (position.x - initial.x) ** 2 + (position.y - initial.y) ** 2;
  }
  return (
    overlapCount * 6000 +
    overlap * 6 +
    analysis.edgeLabelCrossingCount * 700 +
    analysis.edgeNodeIntersectionCount * 1200 +
    analysis.edgeCrossingCount * 60 +
    displacement * 0.003 +
    analysis.area * 0.00002
  );
}

function refineGraphLayout(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  initialPositions: Record<string, GraphLayoutPoint>,
  options: GraphLayoutOptions,
): Record<string, GraphLayoutPoint> {
  const positions: Record<string, GraphLayoutPoint> = {};
  for (const node of nodes) {
    const position = initialPositions[node.id];
    if (position) positions[node.id] = { x: position.x, y: position.y };
  }
  if (nodes.length < 2 || nodes.length > 48 || edges.length > 140) {
    return positions;
  }
  const initialAnalysis = analyzeGraphLayout(nodes, edges, positions, options);
  const hasLabels = edges.some(
    (edge) => edge.labelWidth && edge.labelHeight && edge.labelWidth > 0 && edge.labelHeight > 0,
  );
  const hasOverlap =
    initialAnalysis.nodeOverlapCount > 0 ||
    initialAnalysis.labelLabelOverlapCount > 0 ||
    initialAnalysis.labelNodeOverlapCount > 0;
  if (!hasLabels && !hasOverlap) {
    return positions;
  }

  const axisDirections: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const allDirections: ReadonlyArray<readonly [number, number]> = [
    ...axisDirections,
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ];
  const steps = hasOverlap
    ? nodes.length > 24
      ? [24, 12, 6, 3, 1]
      : [32, 16, 8, 4, 2]
    : nodes.length > 24
      ? [16, 8, 4]
      : [24, 12, 6, 3];
  const rounds = hasOverlap ? 3 : initialAnalysis.edgeLabelCrossingCount > 0 ? 4 : 2;
  let currentCost = evaluatePenalty(analyzeGraphLayout(nodes, edges, positions, options), positions, initialPositions);
  for (const step of steps) {
    const directions = step <= 6 ? allDirections : axisDirections;
    for (let round = 0; round < rounds; round++) {
      let changed = false;
      for (const node of nodes) {
        const origin = positions[node.id];
        if (!origin) continue;
        let bestPosition = origin;
        let bestCost = currentCost;
        for (const [dx, dy] of directions) {
          positions[node.id] = { x: origin.x + dx * step, y: origin.y + dy * step };
          const cost = evaluatePenalty(
            analyzeGraphLayout(nodes, edges, positions, options),
            positions,
            initialPositions,
          );
          if (cost < bestCost - 1e-6) {
            bestCost = cost;
            bestPosition = positions[node.id];
          }
        }
        positions[node.id] = bestPosition;
        if (bestPosition !== origin) {
          changed = true;
          currentCost = bestCost;
        }
      }
      if (!changed) break;
    }
  }
  return positions;
}

export function layoutQualityScore(evaluation: GraphLayoutMetrics): number {
  return (
    (evaluation.nodeOverlapCount + evaluation.labelLabelOverlapCount * 1.5 + evaluation.labelNodeOverlapCount) *
      100000 +
    evaluation.edgeLabelCrossingCount * 1200 +
    evaluation.edgeNodeIntersectionCount * 2000 +
    evaluation.edgeCrossingCount * 250 +
    evaluation.area * 0.00001
  );
}

function graphReadabilityPenalty(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  positions: Record<string, GraphLayoutPoint>,
  metrics: GraphLayoutMetrics,
): number {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  let edgeLengthSum = 0;
  let longestEdge = 0;
  let validEdgeCount = 0;
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    const sourceNode = nodeById.get(edge.source);
    const targetNode = nodeById.get(edge.target);
    const sourcePosition = positions[edge.source];
    const targetPosition = positions[edge.target];
    if (!sourceNode || !targetNode || !sourcePosition || !targetPosition) continue;
    const sourceCenter = new Vector(sourcePosition.x + sourceNode.width / 2, sourcePosition.y + sourceNode.height / 2);
    const targetCenter = new Vector(targetPosition.x + targetNode.width / 2, targetPosition.y + targetNode.height / 2);
    const length = sourceCenter.subtract(targetCenter).magnitude();
    edgeLengthSum += length;
    longestEdge = Math.max(longestEdge, length);
    validEdgeCount++;
  }
  const averageEdgeLength = validEdgeCount > 0 ? edgeLengthSum / validEdgeCount : 0;
  const longEdgeExcess = Math.max(0, longestEdge - averageEdgeLength * 1.5);
  return edgeLengthSum * 0.06 + longestEdge * 0.5 + longEdgeExcess * 0.8 + metrics.area * 0.000003;
}

function cyclicAspectPenalty(evaluation: GraphLayoutMetrics): number {
  if (evaluation.width <= 0 || evaluation.height <= 0) return 0;
  const ratio = Math.max(evaluation.width / evaluation.height, evaluation.height / evaluation.width);
  const excess = Math.max(0, ratio - 4);
  return excess * 150;
}

function computeBasePositions(
  strategy: GraphLayoutStrategy,
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  options: GraphLayoutOptions,
  seed?: number,
): Record<string, GraphLayoutPoint> {
  if (strategy === "layered") {
    return layoutLayered(nodes, edges, options);
  }
  if (strategy === "circular") {
    return layoutCircular(nodes, edges, options);
  }
  return layoutForce(nodes, edges, seed === undefined ? options : { ...options, seed });
}

function finalizeStrategy(
  strategy: GraphLayoutStrategy,
  direction: GraphLayoutDirection,
  basePositions: Record<string, GraphLayoutPoint>,
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  options: GraphLayoutOptions,
): GraphLayoutResult {
  const refined = refineGraphLayout(nodes, edges, basePositions, options);
  const normalized = normalizePositions(nodes, refined);
  const evaluation = evaluateGraphLayout(nodes, edges, normalized, options);
  const bounds = getGraphLayoutBounds(nodes, edges, normalized, options);
  return {
    strategy,
    direction,
    positions: normalized,
    bounds,
    metrics: evaluation,
  };
}

function computeSingleStrategy(
  strategy: GraphLayoutStrategy,
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  options: GraphLayoutOptions,
): GraphLayoutResult {
  const direction = options.direction ?? "horizontal";
  const basePositions = computeBasePositions(strategy, nodes, edges, options);
  return finalizeStrategy(strategy, direction, basePositions, nodes, edges, options);
}

export function computeGraphLayout(
  nodes: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
  request: GraphLayoutRequest,
): GraphLayoutResult {
  if (nodes.length < 2) {
    return computeSingleStrategy(request.strategy === "auto" ? "layered" : request.strategy, nodes, edges, request);
  }
  if (request.strategy !== "auto") {
    if (request.strategy === "force" && request.seed === undefined) {
      const scoreOfForce = (result: GraphLayoutResult) =>
        layoutQualityScore(result.metrics) +
        cyclicAspectPenalty(result.metrics) +
        graphReadabilityPenalty(nodes, edges, result.positions, result.metrics);
      let bestResult: GraphLayoutResult | undefined;
      let bestScore = Infinity;
      for (const seed of FORCE_SEED_CANDIDATES) {
        const result = computeSingleStrategy("force", nodes, edges, { ...request, seed });
        const score = scoreOfForce(result);
        if (score < bestScore - 1e-6) {
          bestResult = result;
          bestScore = score;
        }
      }
      return bestResult!;
    }
    return computeSingleStrategy(request.strategy, nodes, edges, request);
  }
  const simpleEdges = collectSimpleEdges(nodes, edges);
  const hasCycle = findFeedbackEdges(nodes, simpleEdges).size > 0;
  const scoreOf = (metrics: GraphLayoutMetrics, positions: Record<string, GraphLayoutPoint>) =>
    layoutQualityScore(metrics) +
    (hasCycle ? cyclicAspectPenalty(metrics) : 0) +
    graphReadabilityPenalty(nodes, edges, positions, metrics);
  const strategyCandidates: Array<{
    strategy: GraphLayoutStrategy;
    options: GraphLayoutOptions;
    seed?: number;
  }> = [
    { strategy: "layered" as const, options: { ...request, direction: "horizontal" as const } },
    { strategy: "layered" as const, options: { ...request, direction: "vertical" as const } },
    { strategy: "circular" as const, options: request },
    ...FORCE_SEED_CANDIDATES.map((seed) => ({
      strategy: "force" as const,
      options: request,
      seed,
    })),
  ];
  type LayoutCandidate = {
    strategy: GraphLayoutStrategy;
    options: GraphLayoutOptions;
    seed?: number;
    positions: Record<string, GraphLayoutPoint>;
    metrics: GraphLayoutEvaluation;
    score: number;
  };
  const candidates: LayoutCandidate[] = strategyCandidates.map(({ strategy, options, seed }) => {
    const positions = computeBasePositions(strategy, nodes, edges, options, seed);
    const metrics = evaluateGraphLayout(nodes, edges, positions, options);
    return {
      strategy,
      options,
      positions,
      metrics,
      score: scoreOf(metrics, positions),
      seed,
    };
  });
  candidates.sort((left, right) => left.score - right.score);
  const finalizedCache = new Map<LayoutCandidate, GraphLayoutResult>();
  const finalizeCandidate = (candidate: LayoutCandidate): GraphLayoutResult => {
    const cached = finalizedCache.get(candidate);
    if (cached) return cached;
    const effectiveOptions =
      candidate.seed === undefined ? candidate.options : { ...candidate.options, seed: candidate.seed };
    const result = finalizeStrategy(
      candidate.strategy,
      candidate.options.direction ?? "horizontal",
      candidate.positions,
      nodes,
      edges,
      effectiveOptions,
    );
    finalizedCache.set(candidate, result);
    return result;
  };
  const circularCandidate = candidates.find((candidate) => candidate.strategy === "circular");
  const circularBase = circularCandidate && hasCycle ? finalizeCandidate(circularCandidate) : undefined;
  const circularIsClean =
    circularBase !== undefined &&
    circularBase.metrics.nodeOverlapCount === 0 &&
    circularBase.metrics.labelLabelOverlapCount === 0 &&
    circularBase.metrics.labelNodeOverlapCount === 0 &&
    circularBase.metrics.edgeNodeIntersectionCount === 0 &&
    circularBase.metrics.edgeLabelCrossingCount <= 2;
  if (hasCycle && circularIsClean && circularCandidate && circularBase) {
    const others = candidates.filter((candidate) => candidate !== circularCandidate);
    const bestOther = others[0];
    const circularCrossings = circularBase.metrics.edgeCrossingCount;
    const otherCrossings = bestOther?.metrics.edgeCrossingCount ?? Infinity;
    const circularNearBest = circularCrossings <= otherCrossings + 2;
    if (circularNearBest && nodes.length <= 12) {
      return finalizeCandidate(circularCandidate);
    }
  }
  const cleanFinalists = candidates.filter(
    (candidate) =>
      candidate.metrics.nodeOverlapCount === 0 &&
      candidate.metrics.labelLabelOverlapCount === 0 &&
      candidate.metrics.labelNodeOverlapCount === 0 &&
      candidate.metrics.edgeNodeIntersectionCount === 0 &&
      candidate.metrics.edgeLabelCrossingCount === 0,
  );
  const shortlist = cleanFinalists.length > 0 ? cleanFinalists.slice(0, 4) : candidates.slice(0, 2);
  let bestResult: GraphLayoutResult | undefined;
  let bestScore = Infinity;
  for (const candidate of shortlist) {
    const result = finalizeCandidate(candidate);
    const score = scoreOf(result.metrics, result.positions);
    if (score < bestScore - 1e-6) {
      bestResult = result;
      bestScore = score;
    }
  }
  if (bestResult) return bestResult;
  throw new Error("Graph layout auto selection produced no candidates");
}
