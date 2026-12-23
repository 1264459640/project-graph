import type { Project } from "@/core/Project";
import { Renderer } from "@/core/render/canvas2d/renderer";
import { Settings } from "@/core/service/Settings";
import type { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { getMultiLineTextSize, getTextSize } from "@/utils/font";
import { Vector } from "@graphif/data-structures";
import { Line, Rectangle, SymmetryCurve } from "@graphif/shapes";
import { BaseImporter } from "./BaseImporter";
import { layoutMermaidGraph, type MermaidLayoutSize } from "./MermaidLayout";
import { parseMermaidFlowchart, type MermaidEdgeModel, type MermaidGraphModel } from "./MermaidParser";

const EDGE_RATE_STEPS = [0.05, 0.25, 0.5, 0.75, 0.95] as const;
const LABEL_CLEARANCE = 8;
const NODE_CLEARANCE = 4;
const EDGE_LABEL_SEARCH_PASSES = 4;

type EdgeLabelGeometry = {
  center: Vector;
  line: Line;
  curve?: SymmetryCurve;
};

type EdgeLabelCandidate = {
  sourceRate: Vector;
  targetRate: Vector;
  rect: Rectangle;
  geometry: EdgeLabelGeometry;
};

type NodeObstacle = {
  uuid: string;
  rect: Rectangle;
};

type ImportUuidPrefix = {
  first: string;
  second: string;
  fourth: string;
  tail: string;
};

function getEndpointGroupKey(edge: MermaidEdgeModel): string {
  return edge.source < edge.target ? `${edge.source}\u0000${edge.target}` : `${edge.target}\u0000${edge.source}`;
}

function getOrderedRateKey(sourceRate: Vector, targetRate: Vector): string {
  return `${sourceRate.x.toFixed(4)},${sourceRate.y.toFixed(4)}|${targetRate.x.toFixed(4)},${targetRate.y.toFixed(4)}`;
}

function getEndpointRateOptions(clipToBoundary: boolean): readonly number[] {
  return clipToBoundary ? EDGE_RATE_STEPS : [0.5];
}

function createFallbackUuidPrefix(): ImportUuidPrefix {
  const timestamp = Date.now().toString(16).padStart(12, "0");
  const random = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, "0");
  return {
    first: timestamp.slice(-8),
    second: random.slice(0, 3),
    fourth: random.slice(3, 6),
    tail: random.slice(6, 10),
  };
}

function createImportUuidPrefix(): ImportUuidPrefix {
  if (typeof crypto === "undefined" || typeof crypto.randomUUID !== "function") {
    return createFallbackUuidPrefix();
  }
  const random = crypto.randomUUID().replace(/-/g, "");
  return {
    first: random.slice(0, 8),
    second: random.slice(8, 11),
    fourth: random.slice(11, 14),
    tail: random.slice(14, 18),
  };
}

function createOrderedUuid(prefix: ImportUuidPrefix, kind: "entity" | "edge", order: number): string {
  const kindDigit = kind === "entity" ? "1" : "2";
  const orderHex = (order + 1).toString(16).padStart(8, "0").slice(-8);
  return `${prefix.first}-${kindDigit}${prefix.second}-4000-8${prefix.fourth}-${orderHex}${prefix.tail}`;
}

function getOverlapArea(first: Rectangle, second: Rectangle, clearance: number): number {
  const expandedFirst = clearance > 0 ? first.expandFromCenter(clearance / 2) : first;
  const expandedSecond = clearance > 0 ? second.expandFromCenter(clearance / 2) : second;
  const overlap = expandedFirst.getOverlapSize(expandedSecond);
  return overlap.x * overlap.y;
}

function isPointStrictlyInside(rect: Rectangle, point: Vector): boolean {
  return point.x > rect.left && point.x < rect.right && point.y > rect.top && point.y < rect.bottom;
}

function doesBodyLineCrossEndpoint(edge: LineEdge, line: Line): boolean {
  const delta = line.end.subtract(line.start);
  if (delta.magnitude() <= 2) return true;
  const direction = delta.normalize();
  const afterStart = line.start.add(direction.multiply(1));
  const beforeEnd = line.end.subtract(direction.multiply(1));
  return (
    isPointStrictlyInside(edge.source.collisionBox.getRectangle(), afterStart) ||
    isPointStrictlyInside(edge.target.collisionBox.getRectangle(), beforeEnd)
  );
}

function getShiftedBezier(edge: LineEdge): SymmetryCurve {
  const sourceRect = edge.source.collisionBox.getRectangle();
  const targetRect = edge.target.collisionBox.getRectangle();
  const shiftingMidPoint = edge.shiftingMidPoint;
  const startLine = new Line(sourceRect.center, shiftingMidPoint);
  const endLine = new Line(shiftingMidPoint, targetRect.center);
  let startPoint = sourceRect.getLineIntersectionPoint(startLine);
  if (startPoint.equals(sourceRect.center)) {
    startPoint = sourceRect.getLineIntersectionPoint(endLine);
  }
  let endPoint = targetRect.getLineIntersectionPoint(endLine);
  if (endPoint.equals(targetRect.center)) {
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

function getNormalBezier(edge: LineEdge, line: Line): SymmetryCurve {
  const sourceRect = edge.source.collisionBox.getRectangle();
  const targetRect = edge.target.collisionBox.getRectangle();
  const startDirection =
    Edge.getNormalVectorByRate(edge.sourceRectangleRate) ?? sourceRect.getNormalVectorAt(line.start);
  const endDirection = Edge.getNormalVectorByRate(edge.targetRectangleRate) ?? targetRect.getNormalVectorAt(line.end);
  return new SymmetryCurve(line.start, startDirection, line.end, endDirection);
}

function getEdgeLabelGeometry(edge: LineEdge): EdgeLabelGeometry {
  const line = new Line(edge.bodyLine.start.clone(), edge.bodyLine.end.clone());
  if (edge.shiftingIndex !== 0) {
    if (Settings.lineStyle === "bezier") {
      const curve = getShiftedBezier(edge);
      return { center: curve.bezier.getPointByT(0.5), line, curve };
    }
    return { center: edge.shiftingMidPoint, line };
  }
  if (Settings.lineStyle === "bezier") {
    const curve = getNormalBezier(edge, line);
    return { center: curve.bezier.getPointByT(0.5), line, curve };
  }
  return { center: line.midPoint(), line };
}

function createLabelRect(center: Vector, labelSize: Vector): Rectangle {
  return new Rectangle(center.subtract(labelSize.divide(2)), labelSize.clone());
}

function buildEdgeLabelCandidates(edge: LineEdge, labelSize: Vector, naturalCenter: Vector): EdgeLabelCandidate[] {
  const currentSourceRate = edge.sourceRectangleRate.clone();
  const currentTargetRate = edge.targetRectangleRate.clone();
  const sourceOptions = getEndpointRateOptions(edge.source.clipConnectionToBoundary);
  const targetOptions = getEndpointRateOptions(edge.target.clipConnectionToBoundary);
  const candidates: EdgeLabelCandidate[] = [];
  const seenCenters = new Set<string>();
  for (const sourceX of sourceOptions) {
    for (const sourceY of sourceOptions) {
      for (const targetX of targetOptions) {
        for (const targetY of targetOptions) {
          const sourceRate = new Vector(sourceX, sourceY);
          const targetRate = new Vector(targetX, targetY);
          edge.sourceRectangleRate = sourceRate;
          edge.targetRectangleRate = targetRate;
          const line = edge.bodyLine;
          if (doesBodyLineCrossEndpoint(edge, line)) continue;
          const geometry = getEdgeLabelGeometry(edge);
          const rect = createLabelRect(geometry.center, labelSize);
          const centerKey = `${Math.round(rect.center.x * 2)}:${Math.round(rect.center.y * 2)}`;
          if (seenCenters.has(centerKey)) continue;
          seenCenters.add(centerKey);
          candidates.push({ sourceRate, targetRate, rect, geometry });
        }
      }
    }
  }
  edge.sourceRectangleRate = currentSourceRate;
  edge.targetRectangleRate = currentTargetRate;
  return candidates.sort((left, right) => {
    const movement =
      left.rect.center.subtract(naturalCenter).magnitude() - right.rect.center.subtract(naturalCenter).magnitude();
    if (Math.abs(movement) > 1e-6) return movement;
    return getOrderedRateKey(left.sourceRate, left.targetRate).localeCompare(
      getOrderedRateKey(right.sourceRate, right.targetRate),
    );
  });
}

function getEdgeLabelScore(
  rect: Rectangle,
  geometry: EdgeLabelGeometry,
  otherLabelRects: Rectangle[],
  nodeObstacles: NodeObstacle[],
  sourceUuid: string,
  targetUuid: string,
  naturalCenter: Vector,
): number {
  let score = rect.center.subtract(naturalCenter).magnitude();
  for (const otherRect of otherLabelRects) {
    score += getOverlapArea(rect, otherRect, LABEL_CLEARANCE) * 10000;
  }
  for (const node of nodeObstacles) {
    score += getOverlapArea(rect, node.rect, NODE_CLEARANCE) * 200000;
    const crossesNode =
      node.uuid !== sourceUuid &&
      node.uuid !== targetUuid &&
      (geometry.curve?.isCollideWithRectangle(node.rect) ?? node.rect.isCollideWithLine(geometry.line));
    if (crossesNode) score += 1000000;
  }
  return score;
}

function getEndpointGroupIndexes(model: MermaidGraphModel): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const edge of model.edges) {
    const key = getEndpointGroupKey(edge);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(edge.order);
  }
  return groups;
}

function resolveEdgeLabelOverlaps(
  model: MermaidGraphModel,
  entityMap: ReadonlyMap<string, TextNode | Section>,
  edgeObjects: LineEdge[],
): void {
  const groups = getEndpointGroupIndexes(model);
  const nodeObstacles = [...entityMap.values()]
    .filter((entity): entity is TextNode => entity instanceof TextNode)
    .map((node) => ({ uuid: node.uuid, rect: node.rectangle }));
  const labelGeometries = edgeObjects.map((edge) => getEdgeLabelGeometry(edge));
  const labelRects = labelGeometries.map((geometry, index) =>
    createLabelRect(geometry.center, edgeObjects[index].textRectangle.size),
  );
  const labeledIndexes = model.edges.map((edge, index) => (edge.label ? index : -1)).filter((index) => index >= 0);
  const movableIndexes = labeledIndexes.filter((index) => {
    const edgeModel = model.edges[index];
    const edge = edgeObjects[index];
    if (edgeModel.source === edgeModel.target) return false;
    if (groups.get(getEndpointGroupKey(edgeModel))!.length > 1) return false;
    const sourceOptions = getEndpointRateOptions(edge.source.clipConnectionToBoundary);
    const targetOptions = getEndpointRateOptions(edge.target.clipConnectionToBoundary);
    if (sourceOptions.length === 1 && targetOptions.length === 1) return false;
    const otherRects = labeledIndexes.filter((other) => other !== index).map((other) => labelRects[other]);
    return (
      otherRects.some((other) => getOverlapArea(labelRects[index], other, LABEL_CLEARANCE) > 0) ||
      nodeObstacles.some((node) => getOverlapArea(labelRects[index], node.rect, NODE_CLEARANCE) > 0)
    );
  });
  if (movableIndexes.length === 0) return;

  const candidates = new Map<number, EdgeLabelCandidate[]>();
  for (const index of movableIndexes) {
    const edge = edgeObjects[index];
    candidates.set(
      index,
      buildEdgeLabelCandidates(edge, labelRects[index].size.clone(), labelGeometries[index].center),
    );
  }

  for (let pass = 0; pass < EDGE_LABEL_SEARCH_PASSES; pass++) {
    let changed = false;
    for (const index of movableIndexes) {
      const edge = edgeObjects[index];
      const otherLabelRects = labeledIndexes.filter((other) => other !== index).map((other) => labelRects[other]);
      const naturalCenter = labelGeometries[index].center;
      let bestScore = getEdgeLabelScore(
        labelRects[index],
        getEdgeLabelGeometry(edge),
        otherLabelRects,
        nodeObstacles,
        edge.source.uuid,
        edge.target.uuid,
        naturalCenter,
      );
      let bestCandidate: EdgeLabelCandidate | undefined;
      for (const candidate of candidates.get(index)!) {
        const score = getEdgeLabelScore(
          candidate.rect,
          candidate.geometry,
          otherLabelRects,
          nodeObstacles,
          edge.source.uuid,
          edge.target.uuid,
          naturalCenter,
        );
        if (score + 1e-6 < bestScore) {
          bestScore = score;
          bestCandidate = candidate;
        }
      }
      if (!bestCandidate) continue;
      edge.sourceRectangleRate = bestCandidate.sourceRate.clone();
      edge.targetRectangleRate = bestCandidate.targetRate.clone();
      labelRects[index] = bestCandidate.rect;
      changed = true;
    }
    if (!changed) break;
  }
}

export class MermaidImporter extends BaseImporter {
  constructor(project: Project) {
    super(project);
  }

  public import(text: string, diffLocation: Vector = Vector.getZero()): void {
    const model = parseMermaidFlowchart(text);
    if (model.items.length === 0 && model.edges.length === 0) {
      return;
    }

    const entityMap = new Map<string, TextNode | Section>();
    const nodeSizes = new Map<string, MermaidLayoutSize>();
    const containerTitleSizes = new Map<string, MermaidLayoutSize>();
    const uuidPrefix = createImportUuidPrefix();

    for (const item of model.items) {
      if (item.kind === "node") {
        const node = new TextNode(this.project, {
          uuid: createOrderedUuid(uuidPrefix, "entity", item.order),
          text: item.label,
          collisionBox: new CollisionBox([new Rectangle(Vector.getZero(), Vector.getZero())]),
        });
        entityMap.set(item.id, node);
        nodeSizes.set(item.id, { width: node.rectangle.size.x, height: node.rectangle.size.y });
      } else {
        const titleSize = getTextSize(item.label, Renderer.FONT_SIZE);
        containerTitleSizes.set(item.id, { width: titleSize.x, height: titleSize.y });
      }
    }

    const edgeLabelSizes = new Map<number, MermaidLayoutSize>();
    for (const edge of model.edges) {
      if (!edge.label) continue;
      const size = getMultiLineTextSize(edge.label, Renderer.FONT_SIZE, 1.2);
      edgeLabelSizes.set(edge.order, { width: size.x, height: size.y });
    }

    const layout = layoutMermaidGraph({ model, nodeSizes, containerTitleSizes, edgeLabelSizes });

    for (const item of model.items) {
      const rect = layout.rects[item.id];
      if (!rect) {
        throw new Error(`Mermaid 布局缺少对象位置: ${item.id}`);
      }
      const location = diffLocation.add(new Vector(rect.x, rect.y));
      const size = new Vector(rect.width, rect.height);
      if (item.kind === "node") {
        entityMap.get(item.id)!.moveTo(location);
      } else {
        entityMap.set(
          item.id,
          new Section(this.project, {
            uuid: createOrderedUuid(uuidPrefix, "entity", item.order),
            text: item.label,
            collisionBox: new CollisionBox([new Rectangle(location, size)]),
            children: [],
            borderStyle: Settings.sectionInitBorderStyle,
          }),
        );
      }
    }
    const addedObjects: StageObject[] = [];
    try {
      for (const item of model.items) {
        const entity = entityMap.get(item.id)!;
        this.project.stageManager.add(entity, true);
        addedObjects.push(entity);
      }
      for (const item of model.items) {
        if (!item.parentId) continue;
        const parent = entityMap.get(item.parentId);
        const child = entityMap.get(item.id);
        if (!(parent instanceof Section) || !child) {
          throw new Error(`Mermaid 分组归属无效: ${item.id}`);
        }
        this.project.sectionInOutManager.attachEntityToSection(child, parent);
      }
      this.project.stageManager.updateReferences();

      const edgeObjects = model.edges.map(
        (edge) =>
          new LineEdge(this.project, {
            associationList: [entityMap.get(edge.source)!, entityMap.get(edge.target)!],
            uuid: createOrderedUuid(uuidPrefix, "edge", edge.order),
            text: edge.label,
            lineType: edge.lineType,
            arrowType: Settings.defaultEdgeArrowType,
          }),
      );
      for (const edge of edgeObjects) {
        this.project.stageManager.add(edge, true);
        addedObjects.push(edge);
      }

      this.project.stageManager.updateReferences();
      resolveEdgeLabelOverlaps(model, entityMap, edgeObjects);
      this.project.historyManager.recordStep();
    } catch (error) {
      for (const entity of entityMap.values()) {
        if (entity instanceof Section) {
          entity.children = [];
        }
        entity.parentSection = null;
      }
      for (const object of addedObjects.reverse()) {
        this.project.stageManager.delete(object);
      }
      this.project.stageManager.updateReferences();
      throw error;
    }
  }
}
