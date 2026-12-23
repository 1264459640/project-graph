import { ConnectionPulseEffect } from "@/core/service/feedbackService/effectEngine/concrete/ConnectionPulseEffect";
import { CircleFlameEffect } from "@/core/service/feedbackService/effectEngine/concrete/CircleFlameEffect";
import { LineCuttingEffect } from "@/core/service/feedbackService/effectEngine/concrete/LineCuttingEffect";
import { Effect } from "@/core/service/feedbackService/effectEngine/effectObject";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { Color, ProgressNumber, Vector } from "@graphif/data-structures";
import { CubicBezierCurve, Line, SymmetryCurve } from "@graphif/shapes";
// import { ConnectPoint } from "@/core/stage/stageObject/entity/ConnectPoint";
import { Project, service } from "@/core/Project";
import { EdgeRendererClass } from "@/core/render/canvas2d/entityRenderer/edge/EdgeRendererClass";
import { SvgUtils } from "@/core/render/svg/SvgUtils";
import { Settings } from "@/core/service/Settings";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { ConnectPoint } from "@/core/stage/stageObject/entity/ConnectPoint";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import {
  getLineEdgeVisualGeometry,
  type LineEdgeVisualGeometry,
} from "@/core/stage/stageObject/association/LineEdgeVisualGeometry";

/**
 * 贝塞尔曲线
 */
@service("symmetryCurveEdgeRenderer")
export class SymmetryCurveEdgeRenderer extends EdgeRendererClass {
  constructor(private readonly project: Project) {
    super();
  }

  private shouldRenderTargetArrow(edge: LineEdge): boolean {
    return !(Settings.hideArrowWhenPointingToConnectPoint && edge.target instanceof ConnectPoint);
  }

  getCuttingEffects(edge: LineEdge): Effect[] {
    const midLocation = edge.bodyLine.midPoint();
    return [
      new LineCuttingEffect(
        new ProgressNumber(0, 15),
        midLocation,
        edge.bodyLine.start,
        new Color(255, 0, 0, 1),
        new Color(255, 0, 0, 1),
        20,
      ),
      new LineCuttingEffect(
        new ProgressNumber(0, 15),
        midLocation,
        edge.bodyLine.end,
        new Color(255, 0, 0, 1),
        new Color(255, 0, 0, 1),
        20,
      ),
      new CircleFlameEffect(new ProgressNumber(0, 15), edge.bodyLine.midPoint(), 50, new Color(255, 0, 0, 1)),
    ];
  }
  getConnectedEffects(
    startNode: ConnectableEntity,
    toNode: ConnectableEntity,
    sourceRectangleRate?: Vector,
    targetRectangleRate?: Vector,
  ): Effect[] {
    const sourceRate = sourceRectangleRate ?? Vector.same(0.5);
    const targetRate = targetRectangleRate ?? Vector.same(0.5);

    const isCenterRate = (r: Vector): boolean => r.x === 0.5 && r.y === 0.5;

    const sourceRect = startNode.collisionBox.getRectangle();
    const targetRect = toNode.collisionBox.getRectangle();
    const sourceInner = sourceRect.getInnerLocationByRateVector(sourceRate);
    const targetInner = targetRect.getInnerLocationByRateVector(targetRate);
    const line = new Line(sourceInner, targetInner);

    let start: Vector;
    if (startNode instanceof ConnectPoint) {
      start = startNode.geometryCenter;
    } else if (!isCenterRate(sourceRate)) {
      start = Edge.getExactEdgePositionByRate(sourceRect, sourceRate) ?? sourceInner;
    } else {
      start = sourceRect.getLineIntersectionPoint(line);
    }

    let end: Vector;
    if (toNode instanceof ConnectPoint) {
      end = toNode.geometryCenter;
    } else if (!isCenterRate(targetRate)) {
      end = Edge.getExactEdgePositionByRate(targetRect, targetRate) ?? targetInner;
    } else {
      end = targetRect.getLineIntersectionPoint(line);
    }

    return [new ConnectionPulseEffect(start, end)];
  }

  public renderNormalState(edge: LineEdge): void {
    const geometry = getLineEdgeVisualGeometry(edge);
    this.renderArrowCurve(
      geometry.curve!,
      edge.color.equals(Color.Transparent) ? this.project.stageStyleManager.currentStyle.StageObjectBorder : edge.color,
      geometry.width,
      edge,
      geometry,
    );
    this.renderText(geometry.curve!, edge);
  }

  public renderShiftingState(edge: LineEdge): void {
    const geometry = getLineEdgeVisualGeometry(edge);
    this.renderArrowCurve(
      geometry.curve!,
      edge.color.equals(Color.Transparent) ? this.project.stageStyleManager.currentStyle.StageObjectBorder : edge.color,
      geometry.width,
      edge,
      geometry,
    );
    this.renderText(geometry.curve!, edge);
  }

  public renderCycleState(edge: LineEdge): void {
    // 自环
    const edgeColor = edge.color.equals(Color.Transparent)
      ? this.project.stageStyleManager.currentStyle.StageObjectBorder
      : edge.color;
    this.project.shapeRenderer.renderArc(
      this.project.renderer.transformWorld2View(edge.target.collisionBox.getRectangle().location),
      (edge.target.collisionBox.getRectangle().size.y / 2) * this.project.camera.currentScale,
      Math.PI / 2,
      0,
      edgeColor,
      2 * this.project.camera.currentScale,
    );
    // 画箭头
    {
      const size = 15;
      const direction = new Vector(1, 0).rotateDegrees(15);
      const endPoint = edge.target.collisionBox.getRectangle().leftCenter;
      const edgeWidth = edge.source instanceof TextNode ? edge.source.getBorderWidth() : 2;
      this.project.edgeRenderer.renderArrowByType(
        endPoint,
        endPoint,
        direction,
        size,
        edgeColor,
        edge.arrowType || "default",
        edgeWidth,
      );
    }
    // 画文字
    if (edge.text.trim() === "") {
      return;
    }
    // 画文本底色
    this.project.shapeRenderer.renderRect(
      this.project.renderer.transformWorld2View(edge.textRectangle),
      this.project.stageStyleManager.currentStyle.Background.toNewAlpha(Settings.windowBackgroundAlpha),
      Color.Transparent,
      1,
    );
    this.project.textRenderer.renderMultiLineTextFromCenter(
      edge.text,
      this.project.renderer.transformWorld2View(
        edge.target.collisionBox.getRectangle().location.add(new Vector(0, -50)),
      ),
      edge.textFontSize * this.project.camera.currentScale,
      Infinity,
      edgeColor,
    );
  }
  public getNormalStageSvg(edge: LineEdge): React.ReactNode {
    let textNode: React.ReactNode = <></>;
    const edgeColor = edge.color.equals(Color.Transparent)
      ? this.project.stageStyleManager.currentStyle.StageObjectBorder
      : edge.color;

    const start = edge.bodyLine.start;
    const end = edge.bodyLine.end;

    // 计算连线方向
    const lineDirection = end.subtract(start).normalize();

    let startDirection: Vector;
    let endDirection: Vector;

    if (edge.source instanceof ConnectPoint) {
      startDirection = Vector.getZero();
    } else {
      const fromRate = Edge.getNormalVectorByRate(edge.sourceRectangleRate);
      if (fromRate !== null) {
        startDirection = fromRate;
      } else {
        const sourceRect = edge.source.collisionBox.getRectangle();
        const isSourceExactPosition =
          (edge.source instanceof ImageNode || edge.source.constructor.name === "ReferenceBlockNode") &&
          start.x !== sourceRect.left &&
          start.x !== sourceRect.right &&
          start.y !== sourceRect.top &&
          start.y !== sourceRect.bottom;
        startDirection = isSourceExactPosition ? lineDirection : sourceRect.getNormalVectorAt(start);
      }
    }

    if (edge.target instanceof ConnectPoint) {
      endDirection = Vector.getZero();
    } else {
      const toRate = Edge.getNormalVectorByRate(edge.targetRectangleRate);
      if (toRate !== null) {
        endDirection = toRate;
      } else {
        const targetRect = edge.target.collisionBox.getRectangle();
        const isTargetExactPosition =
          (edge.target instanceof ImageNode || edge.target.constructor.name === "ReferenceBlockNode") &&
          end.x !== targetRect.left &&
          end.x !== targetRect.right &&
          end.y !== targetRect.top &&
          end.y !== targetRect.bottom;
        endDirection = isTargetExactPosition ? lineDirection.multiply(-1) : targetRect.getNormalVectorAt(end);
      }
    }

    let svgEdgeWidth = 2;
    if (Settings.enableAutoEdgeWidth && edge.target instanceof Section && edge.source instanceof Section) {
      const rect1 = edge.source.collisionBox.getRectangle();
      const rect2 = edge.target.collisionBox.getRectangle();
      svgEdgeWidth = Math.min(
        Math.min(Math.max(rect1.width, rect1.height), Math.max(rect2.width, rect2.height)) / 100,
        100,
      );
    } else if (edge.source instanceof TextNode) {
      svgEdgeWidth = edge.source.getBorderWidth();
    }

    const curve = new SymmetryCurve(start, startDirection, end, endDirection);

    const bezier = curve.bezier;

    // 箭头大小与线宽对应（和 renderArrowCurve 保持一致）
    const arrowSize = 8 * svgEdgeWidth;
    // curve.endDirection 是从节点指向曲线的方向（外侧方向）
    const curveEndDirection = curve.endDirection.normalize();
    // 箭头尖端精确落在节点边缘
    const arrowTip = end.clone();
    // 曲线终点应该在箭头尾部
    // 箭头尾部距离箭头尖端是 arrowSize/2，方向是外侧方向
    const adjustedEnd = arrowTip.add(curveEndDirection.multiply(arrowSize / 2));

    const adjustedBezier = new CubicBezierCurve(bezier.start, bezier.ctrlPt1, bezier.ctrlPt2, adjustedEnd);
    const lineBody = SvgUtils.bezierCurve(adjustedBezier, edgeColor, 2);

    if (edge.text.trim() !== "") {
      const midPoint = bezier.getPointByT(0.5);
      textNode = SvgUtils.textFromCenterWithStroke(
        edge.text,
        midPoint,
        edge.textFontSize,
        edgeColor,
        this.project.stageStyleManager.currentStyle.Background,
      );
    }

    // 加箭头（箭头尖端在 arrowTip，方向指向节点）
    const arrowHead = this.shouldRenderTargetArrow(edge)
      ? this.project.edgeRenderer.generateArrowHeadSvg(arrowTip, curveEndDirection.multiply(-1), arrowSize, edgeColor)
      : null;
    return (
      <>
        {lineBody}
        {textNode}
        {arrowHead}
      </>
    );
  }
  public getCycleStageSvg(): React.ReactNode {
    return <></>;
  }
  public getShiftingStageSvg(): React.ReactNode {
    return <></>;
  }
  public renderVirtualEdge(startNode: ConnectableEntity, mouseLocation: Vector, sourceRectangleRate?: Vector): void {
    const rect = startNode.collisionBox.getRectangle();
    const rate = sourceRectangleRate ?? Vector.same(0.5);

    const isCenterRate = (r: Vector): boolean => r.x === 0.5 && r.y === 0.5;

    const startInner = rect.getInnerLocationByRateVector(rate);
    const isStartExactPosition = !isCenterRate(rate);

    const start = isStartExactPosition
      ? (Edge.getExactEdgePositionByRate(rect, rate) ?? startInner)
      : rect.getLineIntersectionPoint(new Line(startInner, mouseLocation));
    const end = mouseLocation;
    const direction = end.subtract(start);
    const endDirection = new Vector(
      Math.abs(direction.x) >= Math.abs(direction.y) ? direction.x : 0,
      Math.abs(direction.x) >= Math.abs(direction.y) ? 0 : direction.y,
    )
      .normalize()
      .multiply(-1);
    const startDirection =
      Edge.getNormalVectorByRate(rate) ??
      (isStartExactPosition ? direction.normalize() : rect.getNormalVectorAt(start));
    this.renderArrowCurve(
      new SymmetryCurve(start, startDirection, end, endDirection),
      this.project.stageStyleManager.currentStyle.StageObjectBorder,
    );
  }

  public renderVirtualConfirmedEdge(
    startNode: ConnectableEntity,
    endNode: ConnectableEntity,
    sourceRectangleRate?: Vector,
    targetRectangleRate?: Vector,
  ): void {
    const startRect = startNode.collisionBox.getRectangle();
    const endRect = endNode.collisionBox.getRectangle();
    const sourceRate = sourceRectangleRate ?? Vector.same(0.5);
    const targetRate = targetRectangleRate ?? Vector.same(0.5);

    const isCenterRate = (r: Vector): boolean => r.x === 0.5 && r.y === 0.5;

    const startInner = startRect.getInnerLocationByRateVector(sourceRate);
    const endInner = endRect.getInnerLocationByRateVector(targetRate);
    const line = new Line(startInner, endInner);

    const isStartExactPosition = !isCenterRate(sourceRate);
    const isEndExactPosition = !isCenterRate(targetRate);

    const start = isStartExactPosition
      ? (Edge.getExactEdgePositionByRate(startRect, sourceRate) ?? startInner)
      : startRect.getLineIntersectionPoint(line);
    const end = isEndExactPosition
      ? (Edge.getExactEdgePositionByRate(endRect, targetRate) ?? endInner)
      : endRect.getLineIntersectionPoint(line);

    const lineDirection = end.subtract(start).normalize();
    const startDirection =
      Edge.getNormalVectorByRate(sourceRate) ??
      (isStartExactPosition ? lineDirection : startRect.getNormalVectorAt(start));
    const endDirection =
      Edge.getNormalVectorByRate(targetRate) ??
      (isEndExactPosition ? lineDirection.multiply(-1) : endRect.getNormalVectorAt(end));

    this.renderArrowCurve(
      new SymmetryCurve(start, startDirection, end, endDirection),
      this.project.stageStyleManager.currentStyle.StageObjectBorder,
    );
  }

  /**
   * 渲染curve及箭头,curve.end即箭头头部
   * @param curve
   */
  private renderArrowCurve(
    curve: SymmetryCurve,
    color: Color,
    width = 2,
    edge?: LineEdge,
    geometry?: LineEdgeVisualGeometry,
  ): void {
    if (edge?.isSelected) {
      color = this.project.stageStyleManager.currentStyle.CollideBoxSelected;
    }
    // 绘制曲线本体
    curve.endDirection = curve.endDirection.normalize();
    curve.startDirection = curve.startDirection.normalize();
    const end = geometry?.arrowEnd.clone() ?? curve.end.clone();
    const start = geometry?.arrowStart.clone() ?? curve.start.clone();
    const startDirection = geometry?.sourceDirection.clone() ?? curve.startDirection.clone();
    const size = 8 * width;
    if (!geometry) {
      const arrowType = edge?.arrowType || "default";
      const endOffset =
        arrowType === "hollow-triangle" || arrowType === "filled-triangle"
          ? -size * 1.8
          : arrowType === "hollow-diamond" || arrowType === "filled-diamond"
            ? 0
            : -size / 2;
      const startOffset = arrowType === "hollow-diamond" || arrowType === "filled-diamond" ? size * 1.2 * 2 : 0;
      curve.end = curve.end.subtract(curve.endDirection.multiply(endOffset));
      curve.start = curve.start.add(curve.startDirection.multiply(startOffset));
    }
    // 绘制碰撞箱
    // const segment = 40;
    // let lastPoint = curve.start;
    // for (let i = 1; i <= segment; i++) {
    //   const line = new Line(lastPoint, curve.bezier.getPointByT(i / segment));
    //   CurveRenderer.renderSolidLine(
    //     Renderer.transformWorld2View(line.start),
    //     Renderer.transformWorld2View(line.end),
    //     new Color(0, 104, 0),
    //     10 * Camera.currentScale
    //   )
    //   lastPoint = line.end;
    // }
    // 根据 lineType 选择渲染方式
    const lineType = edge?.lineType || "solid";
    const warning = edge && this.project.controller.cutting.warningAssociations.includes(edge);
    if (edge && (warning || this.project.mouseInteraction.hoverEdges.some((hovered) => hovered.uuid === edge.uuid))) {
      // 高亮复用已按箭头类型裁剪的曲线，不能用独立计算的碰撞箱代替。
      this.project.worldRenderUtils.renderSymmetryCurve(
        curve,
        (warning
          ? this.project.stageStyleManager.currentStyle.effects.warningShadow
          : this.project.stageStyleManager.currentStyle.CollideBoxPreSelected
        ).toNewAlpha(0.35),
        width * this.project.camera.currentScale + 4,
      );
    }
    if (lineType === "dashed") {
      this.project.worldRenderUtils.renderDashedSymmetryCurve(
        curve,
        color,
        width,
        10 * this.project.camera.currentScale,
      );
    } else if (lineType === "double") {
      this.project.worldRenderUtils.renderDoubleSymmetryCurve(
        curve,
        color,
        width,
        5 * this.project.camera.currentScale,
      );
    } else {
      this.project.worldRenderUtils.renderSymmetryCurve(curve, color, width * this.project.camera.currentScale);
    }
    // 画箭头
    if (!edge || this.shouldRenderTargetArrow(edge)) {
      this.project.edgeRenderer.renderArrowByType(
        end,
        start, // source 节点边缘坐标，菱形从此处往外绘制
        curve.endDirection.multiply(-1),
        size,
        color,
        edge?.arrowType || "default",
        width,
        startDirection, // source 端离开节点的方向，供菱形使用
      );
    }

    if (Settings.showDebug) {
      const controlPoint1 = curve.bezier.ctrlPt1;
      const controlPoint2 = curve.bezier.ctrlPt2;
      this.project.shapeRenderer.renderCircle(
        this.project.renderer.transformWorld2View(controlPoint1),
        2 * this.project.camera.currentScale,
        Color.Transparent,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
        1 * this.project.camera.currentScale,
      );
      this.project.shapeRenderer.renderCircle(
        this.project.renderer.transformWorld2View(controlPoint2),
        2 * this.project.camera.currentScale,
        Color.Transparent,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
        1 * this.project.camera.currentScale,
      );
      this.project.curveRenderer.renderDashedLine(
        this.project.renderer.transformWorld2View(curve.start),
        this.project.renderer.transformWorld2View(controlPoint1),
        this.project.stageStyleManager.currentStyle.StageObjectBorder.toNewAlpha(0.2),
        1 * this.project.camera.currentScale,
        10 * this.project.camera.currentScale,
      );
      this.project.curveRenderer.renderDashedLine(
        this.project.renderer.transformWorld2View(curve.end),
        this.project.renderer.transformWorld2View(controlPoint2),
        this.project.stageStyleManager.currentStyle.StageObjectBorder.toNewAlpha(0.2),
        1 * this.project.camera.currentScale,
        10 * this.project.camera.currentScale,
      );
    }
  }
  // /**
  //  * 仅仅绘制曲线
  //  * @param curve
  //  */
  // private renderCurveOnly(curve: SymmetryCurve): void {
  //   // 绘制曲线本体
  //   curve.endDirection = curve.endDirection.normalize();
  //   const end = curve.end.clone();
  //   const size = 15; // 箭头大小
  //   curve.end = curve.end.subtract(curve.endDirection.multiply(size / -2));
  //   WorldRenderUtils.renderSymmetryCurve(curve, new Color(204, 204, 204), 2);
  // }

  private renderText(curve: SymmetryCurve, edge: LineEdge): void {
    if (edge.text.trim() === "") {
      return;
    }
    this.project.textRenderer.renderMultiLineTextFromCenterWithStroke(
      edge.text,
      this.project.renderer.transformWorld2View(curve.bezier.getPointByT(0.5)),
      edge.textFontSize * this.project.camera.currentScale,
      edge.color.equals(Color.Transparent) ? this.project.stageStyleManager.currentStyle.StageObjectBorder : edge.color,
      this.project.stageStyleManager.currentStyle.Background,
    );
  }
}
