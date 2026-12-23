import {
  computeGraphLayout,
  evaluateGraphLayout,
  type GraphLayoutEdge,
  type GraphLayoutNode,
  type GraphLayoutOptions,
  type GraphLayoutPoint,
} from "@/core/service/controlService/autoLayoutEngine/graphLayoutEngine";
import type { MermaidContainerModel, MermaidEdgeModel, MermaidGraphItem, MermaidGraphModel } from "./MermaidParser";

const SECTION_CONTENT_PADDING = 30;
const SECTION_TITLE_HEIGHT = 50;
const SECTION_CONTENT_OFFSET_X = SECTION_CONTENT_PADDING;
const SECTION_CONTENT_OFFSET_Y = SECTION_TITLE_HEIGHT + SECTION_CONTENT_PADDING;
const SECTION_MIN_SIZE = 100;
const SECTION_TITLE_PADDING = 28;
const BASE_NODE_GAP = 80;
const MIN_HORIZONTAL_LAYER_GAP = 160;
const MIN_VERTICAL_LAYER_GAP = 140;

export type MermaidLayoutSize = {
  width: number;
  height: number;
};

export type MermaidLayoutRect = MermaidLayoutSize & {
  x: number;
  y: number;
};

export type MermaidLayoutInput = {
  model: MermaidGraphModel;
  nodeSizes: ReadonlyMap<string, MermaidLayoutSize>;
  containerTitleSizes: ReadonlyMap<string, MermaidLayoutSize>;
  edgeLabelSizes: ReadonlyMap<number, MermaidLayoutSize>;
};

export type MermaidLayoutResult = {
  rects: Record<string, MermaidLayoutRect>;
};

type LevelLayout = {
  width: number;
  height: number;
  positions: Record<string, GraphLayoutPoint>;
  rects: Map<string, MermaidLayoutRect>;
};

function offsetRects(
  target: Map<string, MermaidLayoutRect>,
  source: ReadonlyMap<string, MermaidLayoutRect>,
  offset: GraphLayoutPoint,
): void {
  for (const [id, rect] of source) {
    target.set(id, {
      x: offset.x + rect.x,
      y: offset.y + rect.y,
      width: rect.width,
      height: rect.height,
    });
  }
}

function directChildOf(
  endpointId: string,
  parentId: string | null,
  itemById: ReadonlyMap<string, MermaidGraphItem>,
): string | undefined {
  let current = itemById.get(endpointId);
  if (!current || current.id === parentId) return undefined;
  while (current.parentId !== parentId) {
    if (current.parentId === null) return undefined;
    current = itemById.get(current.parentId);
    if (!current) return undefined;
  }
  return current.id;
}

function assignShiftIndexes(layoutEdges: Array<{ edge: MermaidEdgeModel; layoutEdge: GraphLayoutEdge }>): void {
  const groups = new Map<string, Array<{ edge: MermaidEdgeModel; layoutEdge: GraphLayoutEdge }>>();
  for (const entry of layoutEdges) {
    const first = entry.layoutEdge.source < entry.layoutEdge.target ? entry.layoutEdge.source : entry.layoutEdge.target;
    const second =
      entry.layoutEdge.source < entry.layoutEdge.target ? entry.layoutEdge.target : entry.layoutEdge.source;
    const key = `${first}\u0000${second}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(entry);
  }
  for (const group of groups.values()) {
    group.sort((left, right) => left.edge.order - right.edge.order);
    const count = group.length;
    group.forEach((entry, index) => {
      if (count === 1) {
        entry.layoutEdge.shiftIndex = 0;
      } else if (count % 2 === 0) {
        const half = count / 2;
        entry.layoutEdge.shiftIndex = index < half ? index - half : index - half + 1;
      } else {
        entry.layoutEdge.shiftIndex = index - Math.floor(count / 2);
      }
      entry.layoutEdge.canonicalReversed = entry.layoutEdge.source > entry.layoutEdge.target;
    });
  }
}

function getLayoutOptions(
  model: MermaidGraphModel,
  layoutEdges: GraphLayoutEdge[],
  nodeGap: number,
  layerGap: number,
): GraphLayoutOptions {
  const horizontal = model.direction === "LR" || model.direction === "RL";
  const labelExtent = layoutEdges.reduce((maximum, edge) => {
    const extent = horizontal ? (edge.labelWidth ?? 0) : (edge.labelHeight ?? 0);
    return Math.max(maximum, extent);
  }, 0);
  const minimumLayerGap = horizontal ? MIN_HORIZONTAL_LAYER_GAP : MIN_VERTICAL_LAYER_GAP;
  return {
    direction: horizontal ? "horizontal" : "vertical",
    labelMode: "straight",
    nodeGap,
    layerGap: Math.max(layerGap, minimumLayerGap, labelExtent + 64),
  };
}

function mirrorPositions(
  model: MermaidGraphModel,
  nodes: GraphLayoutNode[],
  positions: Record<string, GraphLayoutPoint>,
): Record<string, GraphLayoutPoint> {
  if (model.direction !== "RL" && model.direction !== "BT") {
    return positions;
  }
  const mirrorX = model.direction === "RL";
  const extent = nodes.reduce((maximum, node) => {
    const position = positions[node.id];
    if (!position) return maximum;
    return Math.max(maximum, mirrorX ? position.x + node.width : position.y + node.height);
  }, 0);
  const mirrored: Record<string, GraphLayoutPoint> = {};
  for (const node of nodes) {
    const position = positions[node.id];
    if (!position) continue;
    mirrored[node.id] = mirrorX
      ? { x: extent - position.x - node.width, y: position.y }
      : { x: position.x, y: extent - position.y - node.height };
  }
  return mirrored;
}

function layoutLevel(
  model: MermaidGraphModel,
  parentId: string | null,
  children: MermaidGraphItem[],
  childSizes: ReadonlyMap<string, MermaidLayoutSize>,
  itemById: ReadonlyMap<string, MermaidGraphItem>,
  edgeLabelSizes: ReadonlyMap<number, MermaidLayoutSize>,
): { positions: Record<string, GraphLayoutPoint>; width: number; height: number } {
  if (children.length === 0) {
    return { positions: {}, width: 0, height: 0 };
  }
  const nodes: GraphLayoutNode[] = children.map((child) => {
    const size = childSizes.get(child.id);
    if (!size) {
      throw new Error(`Mermaid 布局缺少节点尺寸: ${child.id}`);
    }
    return { id: child.id, width: size.width, height: size.height };
  });
  if (children.length === 1) {
    return {
      positions: { [children[0].id]: { x: 0, y: 0 } },
      width: nodes[0].width,
      height: nodes[0].height,
    };
  }

  const levelEdges: Array<{ edge: MermaidEdgeModel; layoutEdge: GraphLayoutEdge }> = [];
  for (const edge of model.edges) {
    const source = directChildOf(edge.source, parentId, itemById);
    const target = directChildOf(edge.target, parentId, itemById);
    if (!source || !target || source === target) continue;
    const labelSize = edgeLabelSizes.get(edge.order);
    if (edge.label && !labelSize) {
      throw new Error(`Mermaid 布局缺少连线标签尺寸: ${edge.label}`);
    }
    levelEdges.push({
      edge,
      layoutEdge: {
        id: `edge-${edge.order}`,
        source,
        target,
        labelWidth: edge.label ? labelSize?.width : undefined,
        labelHeight: edge.label ? labelSize?.height : undefined,
      },
    });
  }
  assignShiftIndexes(levelEdges);

  let nodeGap = BASE_NODE_GAP;
  let layerGap = 0;
  const layoutEdges = levelEdges.map((entry) => entry.layoutEdge);
  const runLayout = (currentNodeGap: number, currentLayerGap: number) => {
    const options = getLayoutOptions(model, layoutEdges, currentNodeGap, currentLayerGap);
    const result = computeGraphLayout(nodes, layoutEdges, { ...options, strategy: "layered" });
    return { options, result };
  };
  let { options, result } = runLayout(nodeGap, layerGap);

  for (let attempt = 0; attempt < 3; attempt++) {
    const metrics = evaluateGraphLayout(nodes, layoutEdges, result.positions, options);
    if (metrics.nodeOverlapCount === 0 && metrics.labelLabelOverlapCount === 0 && metrics.labelNodeOverlapCount === 0) {
      break;
    }
    nodeGap *= 1.5;
    layerGap = Math.max(layerGap * 1.5, MIN_HORIZONTAL_LAYER_GAP);
    ({ options, result } = runLayout(nodeGap, layerGap));
  }

  const positions = mirrorPositions(model, nodes, result.positions);
  const width = Math.max(...nodes.map((node) => (positions[node.id]?.x ?? 0) + node.width));
  const height = Math.max(...nodes.map((node) => (positions[node.id]?.y ?? 0) + node.height));
  return { positions, width, height };
}

export function layoutMermaidGraph(input: MermaidLayoutInput): MermaidLayoutResult {
  const { model, nodeSizes, containerTitleSizes, edgeLabelSizes } = input;
  const itemById = new Map(model.items.map((item) => [item.id, item]));
  const childrenByParent = new Map<string | null, MermaidGraphItem[]>();
  for (const item of model.items) {
    if (!childrenByParent.has(item.parentId)) childrenByParent.set(item.parentId, []);
    childrenByParent.get(item.parentId)!.push(item);
  }

  const containerLayouts = new Map<string, LevelLayout>();
  const layoutContainer = (container: MermaidContainerModel): LevelLayout => {
    const cached = containerLayouts.get(container.id);
    if (cached) return cached;
    const children = childrenByParent.get(container.id) ?? [];
    const childSizes = new Map<string, MermaidLayoutSize>();
    for (const child of children) {
      if (child.kind === "node") {
        const size = nodeSizes.get(child.id);
        if (!size) throw new Error(`Mermaid 布局缺少节点尺寸: ${child.id}`);
        childSizes.set(child.id, size);
      } else {
        const childLayout = layoutContainer(child);
        childSizes.set(child.id, { width: childLayout.width, height: childLayout.height });
      }
    }

    const level = layoutLevel(model, container.id, children, childSizes, itemById, edgeLabelSizes);
    const rects = new Map<string, MermaidLayoutRect>();
    let width: number;
    let height: number;
    if (children.length === 0) {
      const titleSize = containerTitleSizes.get(container.id);
      if (!titleSize) throw new Error(`Mermaid 布局缺少分组标题尺寸: ${container.id}`);
      width = Math.max(SECTION_MIN_SIZE, titleSize.width + SECTION_TITLE_PADDING);
      height = SECTION_MIN_SIZE;
    } else {
      const titleSize = containerTitleSizes.get(container.id);
      if (!titleSize) throw new Error(`Mermaid 布局缺少分组标题尺寸: ${container.id}`);
      width = Math.max(level.width + SECTION_CONTENT_PADDING * 2, titleSize.width + SECTION_TITLE_PADDING);
      height = level.height + SECTION_CONTENT_PADDING * 2 + SECTION_TITLE_HEIGHT;
      for (const child of children) {
        const position = level.positions[child.id];
        const size = childSizes.get(child.id);
        if (!position || !size) throw new Error(`Mermaid 布局缺少子项位置: ${child.id}`);
        const childX = SECTION_CONTENT_OFFSET_X + position.x;
        const childY = SECTION_CONTENT_OFFSET_Y + position.y;
        rects.set(child.id, { x: childX, y: childY, width: size.width, height: size.height });
        if (child.kind === "container") {
          const childLayout = containerLayouts.get(child.id);
          if (!childLayout) throw new Error(`Mermaid 布局缺少嵌套分组: ${child.id}`);
          offsetRects(rects, childLayout.rects, { x: childX, y: childY });
        }
      }
    }
    const layout: LevelLayout = { width, height, positions: level.positions, rects };
    containerLayouts.set(container.id, layout);
    return layout;
  };

  const rootChildren = childrenByParent.get(null) ?? [];
  const rootSizes = new Map<string, MermaidLayoutSize>();
  for (const child of rootChildren) {
    if (child.kind === "node") {
      const size = nodeSizes.get(child.id);
      if (!size) throw new Error(`Mermaid 布局缺少节点尺寸: ${child.id}`);
      rootSizes.set(child.id, size);
    } else {
      const childLayout = layoutContainer(child);
      rootSizes.set(child.id, { width: childLayout.width, height: childLayout.height });
    }
  }
  const rootLevel = layoutLevel(model, null, rootChildren, rootSizes, itemById, edgeLabelSizes);
  const offsetRecordRects = (
    target: Record<string, MermaidLayoutRect>,
    source: ReadonlyMap<string, MermaidLayoutRect>,
    offset: GraphLayoutPoint,
  ) => {
    for (const [id, rect] of source) {
      target[id] = { x: offset.x + rect.x, y: offset.y + rect.y, width: rect.width, height: rect.height };
    }
  };
  const rects: Record<string, MermaidLayoutRect> = {};
  for (const child of rootChildren) {
    const position = rootLevel.positions[child.id];
    const size = rootSizes.get(child.id);
    if (!position || !size) throw new Error(`Mermaid 布局缺少顶层位置: ${child.id}`);
    rects[child.id] = { x: position.x, y: position.y, width: size.width, height: size.height };
    if (child.kind === "container") {
      const childLayout = containerLayouts.get(child.id);
      if (!childLayout) throw new Error(`Mermaid 布局缺少顶层分组: ${child.id}`);
      offsetRecordRects(rects, childLayout.rects, position);
    }
  }
  return { rects };
}
