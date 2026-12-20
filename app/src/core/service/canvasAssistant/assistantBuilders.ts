import type { StageMapDoc } from "@/core/service/collaboration/stageMap";

export type RGBAColor = [number, number, number, number];

export type AssistantPoint = [number, number] | { x: number; y: number; pressure?: number };

export type AssistantStrokeInput = {
  points: AssistantPoint[];
  /** 渲染线宽（世界坐标），实际 pressure = width / 5 */
  width?: number;
  color?: RGBAColor;
};

export type EmojiPreset = "smiley" | "tongue" | "smile";

export interface BuildEmojiOptions {
  preset?: EmojiPreset;
  center: [number, number];
  size?: number;
  color?: RGBAColor;
  accentColor?: RGBAColor;
}

export interface MindMapNodeInput {
  id?: string;
  text: string;
  children?: MindMapNodeInput[];
  color?: RGBAColor;
  fontScaleLevel?: number;
  edgeText?: string;
}

export interface MindMapSpec {
  root: MindMapNodeInput;
  /** 整个思维导图包围盒左上角锚点 */
  anchor?: [number, number];
  columnGap?: number;
  rowGap?: number;
  edgeColor?: RGBAColor;
  levelColors?: RGBAColor[];
  extraEdges?: Array<{ from: string; to: string; text?: string }>;
}

export interface BuiltMindMapNode {
  id: string;
  uuid: string;
  text: string;
  depth: number;
  location: [number, number];
  size: [number, number];
}

export interface BuiltMindMapEdge {
  uuid: string;
  from: string;
  to: string;
  fromUuid: string;
  toUuid: string;
  text: string;
}

export interface BuiltMindMapResult {
  nextDoc: StageMapDoc;
  nodes: BuiltMindMapNode[];
  edges: BuiltMindMapEdge[];
  bounds: { x: number; y: number; width: number; height: number };
}

const DEFAULT_TEXT_COLOR: RGBAColor = [0, 0, 0, 0];
// alpha 为 0 时渲染器会改用当前主题的描边色，避免深色墨迹落在深色画布上看不见
const DEFAULT_PEN_COLOR: RGBAColor = [0, 0, 0, 0];
const DEFAULT_EDGE_COLOR: RGBAColor = [100, 116, 139, 1];
const DEFAULT_LEVEL_COLORS: RGBAColor[] = [
  [219, 234, 254, 1],
  [220, 252, 231, 1],
  [254, 249, 195, 1],
  [254, 226, 226, 1],
];

function vec(x: number, y: number) {
  return { _: "Vector", x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
}

function color(value: RGBAColor) {
  return { _: "Color", r: value[0], g: value[1], b: value[2], a: value[3] };
}

function rect(x: number, y: number, width: number, height: number) {
  return { _: "Rectangle", location: vec(x, y), size: vec(width, height) };
}

function collisionBox(x: number, y: number, width: number, height: number) {
  return { _: "CollisionBox", shapes: [rect(x, y, width, height)] };
}

export function cloneStageDoc(doc: StageMapDoc): StageMapDoc {
  return { objects: structuredClone(doc.objects), order: [...doc.order] };
}

export function estimateTextNodeSize(text: string, fontScaleLevel = 0): [number, number] {
  const fontSize = 24 * Math.pow(2, fontScaleLevel / 2);
  const lines = text.split("\n");
  const longest = Math.max(1, ...lines.map((line) => Array.from(line).length));
  const width = Math.max(150, Math.min(420, longest * fontSize * 0.95 + 64));
  const height = Math.max(64, lines.length * fontSize * 1.35 + 36);
  return [Math.round(width), Math.round(height)];
}

export function makeTextNodeObject(options: {
  uuid?: string;
  text: string;
  location: [number, number];
  size?: [number, number];
  color?: RGBAColor;
  fontScaleLevel?: number;
  sizeAdjust?: "auto" | "manual";
}): Record<string, unknown> {
  const uuid = options.uuid ?? crypto.randomUUID();
  const fontScaleLevel = options.fontScaleLevel ?? 0;
  const [width, height] = options.size ?? estimateTextNodeSize(options.text, fontScaleLevel);
  return {
    _: "TextNode",
    details: [],
    uuid,
    text: options.text,
    collisionBox: collisionBox(options.location[0], options.location[1], width, height),
    color: color(options.color ?? DEFAULT_TEXT_COLOR),
    fontScaleLevel,
    sizeAdjust: options.sizeAdjust ?? "auto",
    fontFamily: "",
    fontWeight: "",
    borderStyle: "solid",
  };
}

export function makeLineEdgeObject(options: {
  uuid?: string;
  fromUuid: string;
  toUuid: string;
  text?: string;
  color?: RGBAColor;
}): Record<string, unknown> {
  return {
    _: "LineEdge",
    details: [],
    uuid: options.uuid ?? crypto.randomUUID(),
    text: options.text ?? "",
    color: color(options.color ?? DEFAULT_EDGE_COLOR),
    lineType: "solid",
    arrowType: "default",
    associationList: [{ $u: options.fromUuid }, { $u: options.toUuid }],
    sourceRectangleRate: vec(0.5, 0.5),
    targetRectangleRate: vec(0.5, 0.5),
  };
}

function pointToSegment(point: AssistantPoint, defaultPressure: number) {
  if (Array.isArray(point)) {
    return {
      _: "PenStrokeSegment",
      location: vec(point[0], point[1]),
      pressure: defaultPressure,
    };
  }
  return {
    _: "PenStrokeSegment",
    location: vec(point.x, point.y),
    pressure: typeof point.pressure === "number" ? point.pressure : defaultPressure,
  };
}

export function makePenStrokeObject(stroke: AssistantStrokeInput, uuid = crypto.randomUUID()): Record<string, unknown> {
  if (stroke.points.length < 2) {
    throw new Error("画笔笔画至少需要两个点");
  }
  const width = stroke.width ?? 4;
  const defaultPressure = Math.max(0.1, width / 5);
  const segments = stroke.points.map((point) => pointToSegment(point, defaultPressure));
  return {
    _: "PenStroke",
    details: [],
    uuid,
    segments,
    color: color(stroke.color ?? DEFAULT_PEN_COLOR),
  };
}

function sampleCircle(
  centerX: number,
  centerY: number,
  radiusX: number,
  radiusY: number,
  steps: number,
  startAngle = 0,
  endAngle = Math.PI * 2,
): [number, number][] {
  const points: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const angle = startAngle + (endAngle - startAngle) * t;
    points.push([centerX + Math.cos(angle) * radiusX, centerY + Math.sin(angle) * radiusY]);
  }
  return points;
}

export function buildEmojiStrokes(options: BuildEmojiOptions): AssistantStrokeInput[] {
  const preset = options.preset ?? "smiley";
  const [cx, cy] = options.center;
  const size = Math.max(48, options.size ?? 180);
  const radius = size * 0.42;
  const ink = options.color ?? DEFAULT_PEN_COLOR;
  const accent = options.accentColor ?? [220, 38, 38, 1];
  const outlineWidth = Math.max(3, size * 0.045);
  const strokeWidth = Math.max(3, size * 0.04);
  const strokes: AssistantStrokeInput[] = [];

  // 脸
  strokes.push({
    points: sampleCircle(cx, cy, radius, radius, 72),
    width: outlineWidth,
    color: ink,
  });

  // 眼睛
  const eyeRadius = size * 0.065;
  const eyeOffsetX = size * 0.16;
  const eyeOffsetY = size * 0.11;
  for (const side of [-1, 1]) {
    strokes.push({
      points: sampleCircle(cx + side * eyeOffsetX, cy - eyeOffsetY, eyeRadius, eyeRadius, 20),
      width: Math.max(3, size * 0.05),
      color: ink,
    });
  }

  // 嘴
  const mouthCenterY = cy + size * 0.1;
  if (preset === "tongue") {
    strokes.push({
      points: sampleCircle(cx, mouthCenterY, size * 0.22, size * 0.15, 36, 0.12 * Math.PI, 0.88 * Math.PI),
      width: strokeWidth,
      color: ink,
    });
    const tongueCenterY = cy + size * 0.3;
    strokes.push({
      points: sampleCircle(cx, tongueCenterY, size * 0.1, size * 0.15, 32),
      width: strokeWidth,
      color: accent,
    });
    strokes.push({
      points: [
        [cx, tongueCenterY - size * 0.12],
        [cx, tongueCenterY + size * 0.1],
      ],
      width: Math.max(2, size * 0.025),
      color: accent,
    });
  } else if (preset === "smile") {
    strokes.push({
      points: [
        [cx - size * 0.22, cy + size * 0.16],
        [cx, cy + size * 0.25],
        [cx + size * 0.22, cy + size * 0.16],
      ],
      width: strokeWidth,
      color: ink,
    });
  } else {
    strokes.push({
      points: sampleCircle(cx, mouthCenterY, size * 0.24, size * 0.2, 42, 0.1 * Math.PI, 0.9 * Math.PI),
      width: strokeWidth,
      color: ink,
    });
  }

  // 腮红点
  for (const side of [-1, 1]) {
    strokes.push({
      points: [
        [cx + side * size * 0.27, cy + size * 0.05],
        [cx + side * size * 0.285, cy + size * 0.065],
      ],
      width: Math.max(3, size * 0.035),
      color: [251, 113, 133, 1],
    });
  }

  return strokes;
}

export function appendPenStrokes(
  baseDoc: StageMapDoc,
  strokes: AssistantStrokeInput[],
): { nextDoc: StageMapDoc; strokes: Array<{ uuid: string; pointCount: number }> } {
  const nextDoc = cloneStageDoc(baseDoc);
  const created: Array<{ uuid: string; pointCount: number }> = [];
  for (const stroke of strokes) {
    const object = makePenStrokeObject(stroke);
    const uuid = object.uuid as string;
    nextDoc.objects[uuid] = object;
    nextDoc.order.push(uuid);
    created.push({ uuid, pointCount: stroke.points.length });
  }
  return { nextDoc, strokes: created };
}

function nextUniqueId(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let i = 2;
  while (used.has(`${base}-${i}`)) i++;
  const id = `${base}-${i}`;
  used.add(id);
  return id;
}

interface MindMapLayoutNode {
  id: string;
  text: string;
  depth: number;
  fontScaleLevel: number;
  color: RGBAColor;
  edgeText: string;
  children: MindMapLayoutNode[];
  width: number;
  height: number;
  x: number;
  y: number;
  centerY: number;
}

export function buildMindMap(baseDoc: StageMapDoc, spec: MindMapSpec): BuiltMindMapResult {
  const usedIds = new Set<string>();
  const levelColors = spec.levelColors ?? DEFAULT_LEVEL_COLORS;
  let autoIndex = 0;

  const prepare = (input: MindMapNodeInput, depth: number, path: string): MindMapLayoutNode => {
    const id = nextUniqueId(input.id?.trim() || (depth === 0 ? "root" : `${path}-${++autoIndex}`), usedIds);
    const fontScaleLevel = input.fontScaleLevel ?? (depth === 0 ? 1 : 0);
    const [width, height] = estimateTextNodeSize(input.text, fontScaleLevel);
    const node: MindMapLayoutNode = {
      id,
      text: input.text,
      depth,
      fontScaleLevel,
      color: input.color ?? levelColors[Math.min(depth, levelColors.length - 1)],
      edgeText: input.edgeText ?? "",
      children: [],
      width,
      height,
      x: 0,
      y: 0,
      centerY: 0,
    };
    node.children = (input.children ?? []).map((child) => prepare(child, depth + 1, id));
    return node;
  };

  const root = prepare(spec.root, 0, "node");
  const allNodes: MindMapLayoutNode[] = [];
  const maxWidthByDepth: number[] = [];
  const collect = (node: MindMapLayoutNode) => {
    allNodes.push(node);
    maxWidthByDepth[node.depth] = Math.max(maxWidthByDepth[node.depth] ?? 0, node.width);
    for (const child of node.children) collect(child);
  };
  collect(root);

  const columnGap = spec.columnGap ?? 110;
  const rowGap = spec.rowGap ?? 42;
  const maxHeight = Math.max(...allNodes.map((node) => node.height));
  const rowHeight = maxHeight + rowGap;
  const columnX: number[] = [];
  let cursorX = 0;
  for (let depth = 0; depth < maxWidthByDepth.length; depth++) {
    columnX[depth] = cursorX;
    cursorX += (maxWidthByDepth[depth] ?? 0) + columnGap;
  }

  let leafIndex = 0;
  const layoutY = (node: MindMapLayoutNode): number => {
    if (node.children.length === 0) {
      const centerY = leafIndex * rowHeight + maxHeight / 2;
      leafIndex++;
      node.centerY = centerY;
      return centerY;
    }
    const childCenters = node.children.map(layoutY);
    node.centerY = childCenters.reduce((sum, value) => sum + value, 0) / childCenters.length;
    return node.centerY;
  };
  layoutY(root);
  for (const node of allNodes) {
    node.x = columnX[node.depth];
    node.y = node.centerY - node.height / 2;
  }
  const minX = Math.min(...allNodes.map((node) => node.x));
  const minY = Math.min(...allNodes.map((node) => node.y));
  const maxX = Math.max(...allNodes.map((node) => node.x + node.width));
  const maxY = Math.max(...allNodes.map((node) => node.y + node.height));
  const anchor = spec.anchor ?? [0, 0];
  const shiftX = anchor[0] - minX;
  const shiftY = anchor[1] - minY;
  for (const node of allNodes) {
    node.x += shiftX;
    node.y += shiftY;
  }

  const nextDoc = cloneStageDoc(baseDoc);
  const nodeUuid = new Map<string, string>();
  const builtNodes: BuiltMindMapNode[] = [];
  for (const node of allNodes) {
    const uuid = crypto.randomUUID();
    nodeUuid.set(node.id, uuid);
    const object = makeTextNodeObject({
      uuid,
      text: node.text,
      location: [node.x, node.y],
      size: [node.width, node.height],
      color: node.color,
      fontScaleLevel: node.fontScaleLevel,
      sizeAdjust: "auto",
    });
    nextDoc.objects[uuid] = object;
    nextDoc.order.push(uuid);
    builtNodes.push({
      id: node.id,
      uuid,
      text: node.text,
      depth: node.depth,
      location: [Math.round(node.x * 100) / 100, Math.round(node.y * 100) / 100],
      size: [node.width, node.height],
    });
  }

  const edgeColor = spec.edgeColor ?? DEFAULT_EDGE_COLOR;
  const builtEdges: BuiltMindMapEdge[] = [];
  const addEdge = (fromId: string, toId: string, text: string) => {
    const fromUuid = nodeUuid.get(fromId);
    const toUuid = nodeUuid.get(toId);
    if (!fromUuid || !toUuid) {
      throw new Error(`思维导图边引用了不存在的节点：${fromId} -> ${toId}`);
    }
    const object = makeLineEdgeObject({ fromUuid, toUuid, text, color: edgeColor });
    const uuid = object.uuid as string;
    nextDoc.objects[uuid] = object;
    nextDoc.order.push(uuid);
    builtEdges.push({ uuid, from: fromId, to: toId, fromUuid, toUuid, text });
  };
  for (const node of allNodes) {
    for (const child of node.children) {
      addEdge(node.id, child.id, child.edgeText);
    }
  }
  for (const extra of spec.extraEdges ?? []) {
    addEdge(extra.from, extra.to, extra.text ?? "");
  }

  return {
    nextDoc,
    nodes: builtNodes,
    edges: builtEdges,
    bounds: {
      x: anchor[0],
      y: anchor[1],
      width: Math.round((maxX - minX) * 100) / 100,
      height: Math.round((maxY - minY) * 100) / 100,
    },
  };
}

export function computeStageBounds(
  doc: StageMapDoc,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visitShape = (shape: unknown) => {
    if (!shape || typeof shape !== "object") return;
    const value = shape as Record<string, any>;
    if (value.location && value.size && typeof value.location.x === "number" && typeof value.location.y === "number") {
      const x = value.location.x;
      const y = value.location.y;
      const w = value.size.x ?? 0;
      const h = value.size.y ?? 0;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, y + h);
    }
  };
  for (const object of Object.values(doc.objects)) {
    if (!object || typeof object !== "object") continue;
    const box = (object as Record<string, any>).collisionBox;
    if (box && Array.isArray(box.shapes)) {
      for (const shape of box.shapes) visitShape(shape);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

export function computeCornerAnchor(
  doc: StageMapDoc,
  width: number,
  height: number,
  corner: "top-left" | "top-right" | "bottom-left" | "bottom-right" = "top-left",
  margin = 220,
): [number, number] {
  const bounds = computeStageBounds(doc);
  if (!bounds) {
    const baseX = corner.includes("left") ? 0 : 1200 - width;
    const baseY = corner.includes("top") ? 0 : 800 - height;
    return [baseX, baseY];
  }
  const x = corner.includes("left") ? bounds.minX : bounds.maxX - width;
  const y = corner.includes("top") ? bounds.minY - height - margin : bounds.maxY + margin;
  return [Math.round(x), Math.round(y)];
}
