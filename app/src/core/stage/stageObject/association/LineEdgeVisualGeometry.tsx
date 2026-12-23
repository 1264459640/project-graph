import { Vector } from "@graphif/data-structures";
import { Line, SymmetryCurve } from "@graphif/shapes";
import { Settings } from "@/core/service/Settings";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { ConnectPoint } from "@/core/stage/stageObject/entity/ConnectPoint";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";

export interface LineEdgeVisualGeometry {
  segments: Line[];
  curve?: SymmetryCurve;
  width: number;
  lineType: string;
  arrowStart: Vector;
  arrowEnd: Vector;
  arrowDirection: Vector;
  sourceDirection: Vector;
}

function getVisibleEndpoints(edge: LineEdge) {
  const source = edge.source;
  const target = edge.target;
  return {
    source,
    target,
    sourceRate: edge.sourceRectangleRate,
    targetRate: edge.targetRectangleRate,
  };
}

function getBodyLine(
  source: ConnectableEntity,
  target: ConnectableEntity,
  sourceRate: Vector,
  targetRate: Vector,
): Line {
  const sourceRectangle = source.collisionBox.getRectangle();
  const targetRectangle = target.collisionBox.getRectangle();
  const sourceInner = sourceRectangle.getInnerLocationByRateVector(sourceRate);
  const targetInner = targetRectangle.getInnerLocationByRateVector(targetRate);
  const centerLine = new Line(sourceInner, targetInner);
  const isCenterRate = (rate: Vector) => rate.x === 0.5 && rate.y === 0.5;
  const start =
    source instanceof ConnectPoint
      ? source.geometryCenter
      : !isCenterRate(sourceRate)
        ? (Edge.getExactEdgePositionByRate(sourceRectangle, sourceRate) ??
          (source.clipConnectionToBoundary ? sourceRectangle.getLineIntersectionPoint(centerLine) : sourceInner))
        : sourceRectangle.getLineIntersectionPoint(centerLine);
  const end =
    target instanceof ConnectPoint
      ? target.geometryCenter
      : !isCenterRate(targetRate)
        ? (Edge.getExactEdgePositionByRate(targetRectangle, targetRate) ??
          (target.clipConnectionToBoundary ? targetRectangle.getLineIntersectionPoint(centerLine) : targetInner))
        : targetRectangle.getLineIntersectionPoint(centerLine);
  return new Line(start, end);
}

function getNormalDirection(entity: ConnectableEntity, rate: Vector, point: Vector, fallback: Vector): Vector {
  if (entity instanceof ConnectPoint) {
    const byRate = Edge.getNormalVectorByRate(rate);
    if (byRate) return byRate;
    const radial = point.subtract(entity.geometryCenter);
    return radial.magnitude() === 0 ? fallback : radial.normalize();
  }
  const byRate = Edge.getNormalVectorByRate(rate);
  if (byRate) return byRate;
  const rectangle = entity.collisionBox.getRectangle();
  const isExact =
    (entity instanceof ImageNode || entity.constructor.name === "ReferenceBlockNode") &&
    point.x !== rectangle.left &&
    point.x !== rectangle.right &&
    point.y !== rectangle.top &&
    point.y !== rectangle.bottom;
  return isExact ? fallback : rectangle.getNormalVectorAt(point);
}

function getEdgeWidth(
  effectiveEdge: LineEdge,
  source: ConnectableEntity,
  target: ConnectableEntity,
  style: Settings["lineStyle"],
): number {
  if (effectiveEdge.shiftingIndex !== 0 || style === "vertical") return 2;
  if (style === "bezier" && Settings.enableAutoEdgeWidth && source instanceof Section && target instanceof Section) {
    const sourceRectangle = source.collisionBox.getRectangle();
    const targetRectangle = target.collisionBox.getRectangle();
    return Math.min(
      Math.min(
        Math.max(sourceRectangle.width, sourceRectangle.height),
        Math.max(targetRectangle.width, targetRectangle.height),
      ) / 100,
      100,
    );
  }
  if (style === "straight" && source instanceof TextNode) return source.getBorderWidth();
  if (style === "bezier" && source instanceof TextNode) return source.getBorderWidth();
  return 2;
}

function getArrowMetrics(width: number, arrowType: string) {
  const size = 8 * width;
  const diamondSize = size * 1.2;
  return {
    size,
    endOffset:
      arrowType === "hollow-triangle" || arrowType === "filled-triangle"
        ? -size * 1.8
        : arrowType === "hollow-diamond" || arrowType === "filled-diamond"
          ? 0
          : -size / 2,
    startOffset: arrowType === "hollow-diamond" || arrowType === "filled-diamond" ? diamondSize * 2 : 0,
  };
}

function sampleCurve(curve: SymmetryCurve, segments = 48): Line[] {
  const result: Line[] = [];
  let previous = curve.bezier.getPointByT(0);
  for (let index = 1; index <= segments; index++) {
    const current = curve.bezier.getPointByT(index / segments);
    result.push(new Line(previous, current));
    previous = current;
  }
  return result;
}

function getVerticalPath(edge: LineEdge, source: ConnectableEntity, target: ConnectableEntity, bodyLine: Line): Line[] {
  const sourceRectangle = source.collisionBox.getRectangle();
  const targetRectangle = target.collisionBox.getRectangle();
  const startCenter = sourceRectangle.center;
  const endCenter = targetRectangle.center;
  const startToEnd = endCenter.subtract(startCenter);
  let verticalDirection: Vector;
  if (startCenter.x < endCenter.x) {
    verticalDirection =
      Math.abs(startToEnd.y) > Math.abs(startToEnd.x)
        ? new Vector(0, startCenter.y < endCenter.y ? 1 : -1)
        : new Vector(1, 0);
  } else {
    verticalDirection =
      Math.abs(startToEnd.y) > Math.abs(startToEnd.x)
        ? new Vector(0, startCenter.y < endCenter.y ? 1 : -1)
        : new Vector(-1, 0);
  }
  if (edge.text.trim() !== "") {
    const midPoint = bodyLine.midPoint();
    const textRectangle = edge.textRectangle;
    return [
      new Line(bodyLine.start, textRectangle.getLineIntersectionPoint(new Line(bodyLine.start, midPoint))),
      new Line(bodyLine.end, textRectangle.getLineIntersectionPoint(new Line(bodyLine.end, midPoint))),
    ];
  }
  if (verticalDirection.x === 0) {
    const rate = 1 - Math.exp(-Math.pow(endCenter.x - startCenter.x, 2) / 10000);
    const distance = (rate * targetRectangle.width) / 2;
    const h = (targetRectangle.width / 2) * (1 - rate);
    const p1 = new Vector(
      endCenter.x + distance * (startCenter.x > endCenter.x ? 1 : -1),
      verticalDirection.y > 0 ? targetRectangle.top : targetRectangle.bottom,
    );
    const p2 = p1.add(new Vector(0, (100 + h) * (verticalDirection.y > 0 ? -1 : 1)));
    const p4 = new Vector(startCenter.x, verticalDirection.y > 0 ? sourceRectangle.bottom : sourceRectangle.top);
    const p3 = new Vector(p4.x, p2.y);
    return [new Line(p1, p2), new Line(p2, p3), new Line(p3, p4)];
  }
  const rate = 1 - Math.exp(-Math.pow(endCenter.y - startCenter.y, 2) / 10000);
  const distance = (rate * targetRectangle.height) / 2;
  const h = (targetRectangle.height / 2) * (1 - rate);
  const p1 = new Vector(
    verticalDirection.x > 0 ? targetRectangle.left : targetRectangle.right,
    endCenter.y + distance * (startCenter.y > endCenter.y ? 1 : -1),
  );
  const p2 = p1.add(new Vector((100 + h) * (verticalDirection.x > 0 ? -1 : 1), 0));
  const p4 = new Vector(verticalDirection.x > 0 ? sourceRectangle.right : sourceRectangle.left, startCenter.y);
  const p3 = new Vector(p2.x, p4.y);
  return [new Line(p1, p2), new Line(p2, p3), new Line(p3, p4)];
}

export function getLineEdgeVisualGeometry(
  edge: LineEdge,
  style: Settings["lineStyle"] = Settings.lineStyle,
): LineEdgeVisualGeometry {
  const effectiveEdge = getEffectiveEdge(edge);
  const { source, target, sourceRate, targetRate } = getVisibleEndpoints(effectiveEdge);
  const width = getEdgeWidth(effectiveEdge, source, target, style);
  const lineType = style === "vertical" ? "solid" : effectiveEdge.lineType || "solid";
  const arrowType = effectiveEdge.arrowType || "default";
  const bodyLine = getBodyLine(source, target, sourceRate, targetRate);

  if (style === "vertical" && effectiveEdge.shiftingIndex === 0) {
    const segments = getVerticalPath(effectiveEdge, source, target, bodyLine);
    const hasText = effectiveEdge.text.trim() !== "";
    const arrowDirection = hasText
      ? target.collisionBox.getRectangle().center.subtract(source.collisionBox.getRectangle().center).normalize()
      : segments[0].start.subtract(segments[0].end).normalize();
    return {
      segments,
      width,
      lineType,
      arrowStart: bodyLine.start,
      arrowEnd: hasText ? bodyLine.end : segments[0].start,
      arrowDirection,
      sourceDirection: arrowDirection.multiply(-1),
    };
  }

  const baseStart = bodyLine.start;
  const baseEnd = bodyLine.end;
  const lineDirection = baseEnd.subtract(baseStart).normalize();
  if (style === "straight" || (style === "vertical" && effectiveEdge.shiftingIndex !== 0)) {
    let start = baseStart;
    let end: Vector;
    const arrowStart = baseStart;
    let arrowEnd = baseEnd;
    let arrowDirection = lineDirection;
    let sourceDirection = lineDirection;
    let segments: Line[];
    if (effectiveEdge.shiftingIndex !== 0) {
      const shiftingMidPoint = effectiveEdge.shiftingMidPoint;
      const sourceRectangle = source.collisionBox.getRectangle();
      const targetRectangle = target.collisionBox.getRectangle();
      const useCenterRates = style === "vertical";
      const startLine = new Line(
        useCenterRates ? sourceRectangle.center : sourceRectangle.getInnerLocationByRateVector(sourceRate),
        shiftingMidPoint,
      );
      const endLine = new Line(
        shiftingMidPoint,
        useCenterRates ? targetRectangle.center : targetRectangle.getInnerLocationByRateVector(targetRate),
      );
      start = sourceRectangle.getLineIntersectionPoint(startLine);
      arrowEnd = targetRectangle.getLineIntersectionPoint(endLine);
      arrowDirection = targetRectangle.center.subtract(shiftingMidPoint).normalize();
      sourceDirection = shiftingMidPoint.subtract(start).normalize();
      const endOffset =
        style === "straight" && (arrowType === "hollow-triangle" || arrowType === "filled-triangle")
          ? Math.abs(getArrowMetrics(width, arrowType).endOffset)
          : 0;
      end = arrowEnd.subtract(arrowDirection.multiply(endOffset));
      segments = [new Line(start, shiftingMidPoint), new Line(shiftingMidPoint, end)];
    } else {
      const endOffset =
        arrowType === "hollow-triangle" || arrowType === "filled-triangle"
          ? Math.abs(getArrowMetrics(width, arrowType).endOffset)
          : 0;
      end = baseEnd.subtract(lineDirection.multiply(endOffset));
      segments = [new Line(start, end)];
    }
    return {
      segments,
      width,
      lineType,
      arrowStart,
      arrowEnd,
      arrowDirection,
      sourceDirection,
    };
  }

  let curve: SymmetryCurve;
  if (effectiveEdge.shiftingIndex !== 0) {
    const shiftingMidPoint = effectiveEdge.shiftingMidPoint;
    const sourceRectangle = source.collisionBox.getRectangle();
    const targetRectangle = target.collisionBox.getRectangle();
    const startLine = new Line(sourceRectangle.center, shiftingMidPoint);
    const endLine = new Line(shiftingMidPoint, targetRectangle.center);
    let startPoint = sourceRectangle.getLineIntersectionPoint(startLine);
    if (startPoint.equals(sourceRectangle.center)) startPoint = sourceRectangle.getLineIntersectionPoint(endLine);
    let endPoint = targetRectangle.getLineIntersectionPoint(endLine);
    if (endPoint.equals(targetRectangle.center)) endPoint = targetRectangle.getLineIntersectionPoint(startLine);
    curve = new SymmetryCurve(
      startPoint,
      startLine.direction(),
      endPoint,
      endLine.direction().multiply(-1),
      Math.abs(endPoint.subtract(startPoint).magnitude()) / 2,
    );
  } else {
    const startDirection = getNormalDirection(source, sourceRate, baseStart, lineDirection);
    const endDirection = getNormalDirection(target, targetRate, baseEnd, lineDirection.multiply(-1));
    curve = new SymmetryCurve(baseStart, startDirection, baseEnd, endDirection);
  }
  const normalizedStartDirection = curve.startDirection.normalize();
  const normalizedEndDirection = curve.endDirection.normalize();
  curve.startDirection = normalizedStartDirection;
  curve.endDirection = normalizedEndDirection;
  const arrowStart = curve.start.clone();
  const arrowEnd = curve.end.clone();
  const sourceDirection = curve.startDirection.clone();
  const arrowDirection = curve.endDirection.multiply(-1);
  const metrics = getArrowMetrics(width, arrowType);
  curve.end = curve.end.subtract(curve.endDirection.multiply(metrics.endOffset));
  curve.start = curve.start.add(curve.startDirection.multiply(metrics.startOffset));
  return {
    segments: sampleCurve(curve),
    curve,
    width,
    lineType,
    arrowStart,
    arrowEnd,
    arrowDirection,
    sourceDirection,
  };
}

function getEffectiveEdge(edge: LineEdge): LineEdge {
  if (!edge.source?.isHiddenBySectionCollapse && !edge.target?.isHiddenBySectionCollapse) return edge;
  const renderer = (edge as unknown as { project?: { edgeRenderer?: { getEdgeView(value: LineEdge): LineEdge } } })
    .project?.edgeRenderer;
  return renderer ? renderer.getEdgeView(edge) : edge;
}

export function getLineEdgeStrokeRadius(width: number, lineType: string): number {
  return width / 2 + (lineType === "double" ? 2.5 : 0);
}

export function getLineEdgeHitRadius(width: number, lineType: string): number {
  return getLineEdgeStrokeRadius(width, lineType) + Line.pointHitTolerance;
}
