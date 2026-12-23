import { Vector } from "@graphif/data-structures";
import { Line, Rectangle, Shape } from "@graphif/shapes";

function distancePointToSegment(point: Vector, line: Line): number {
  const direction = line.end.subtract(line.start);
  const lengthSquared = direction.dot(direction);
  if (lengthSquared === 0) return point.distance(line.start);
  const t = Math.max(0, Math.min(1, point.subtract(line.start).dot(direction) / lengthSquared));
  return point.distance(line.start.add(direction.multiply(t)));
}

function segmentDistance(first: Line, second: Line): number {
  if (first.isIntersecting(second)) return 0;
  return Math.min(
    distancePointToSegment(first.start, second),
    distancePointToSegment(first.end, second),
    distancePointToSegment(second.start, first),
    distancePointToSegment(second.end, first),
  );
}

export class HitStroke extends Shape {
  constructor(
    public segments: Line[],
    public radius: number,
    public mouseTolerance: number = Line.pointHitTolerance,
  ) {
    super();
  }

  isPointIn(point: Vector): boolean {
    return this.segments.some((segment) => segment.isPointNearLine(point, this.radius + this.mouseTolerance));
  }

  isCollideWithRectangle(rectangle: Rectangle): boolean {
    const edges = rectangle.getBoundingLines();
    return this.segments.some(
      (segment) =>
        segment.isCollideWithRectangle(rectangle) ||
        edges.some((edge) => segmentDistance(segment, edge) <= this.radius),
    );
  }

  isCollideWithLine(line: Line): boolean {
    return this.segments.some((segment) => segmentDistance(segment, line) <= this.radius);
  }

  getRectangle(): Rectangle {
    if (this.segments.length === 0) {
      return new Rectangle(Vector.getZero(), Vector.getZero());
    }
    const bounds = Rectangle.getBoundingRectangle(
      this.segments.map((segment) => segment.getRectangle()),
      this.radius,
    );
    return bounds;
  }
}
