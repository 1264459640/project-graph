import { Settings } from "@/core/service/Settings";
import { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import type { Section } from "@/core/stage/stageObject/entity/Section";
import { Vector } from "@graphif/data-structures";
import { serializable } from "@graphif/serializer";
import { Circle, Rectangle } from "@graphif/shapes";
import type { Value } from "platejs";
import { DetailsManager } from "../tools/entityDetailsManager";

const activeCollisionChain = new Set<Entity>();
let activeCollisionDepth = 0;
const MAX_COLLISION_DEPTH = 64;

/**
 * 重叠矩形的兜底分离向量（拖拽路径扫描之外、或起始已经重叠时使用）
 */
function getOverlapSeparation(selfRectangle: Rectangle, otherRectangle: Rectangle): Vector {
  // Equal centers still need a nonzero direction; intersection size alone also cannot separate contained rectangles.
  const dx =
    otherRectangle.center.x >= selfRectangle.center.x
      ? selfRectangle.right - otherRectangle.left
      : selfRectangle.left - otherRectangle.right;
  const dy =
    otherRectangle.center.y >= selfRectangle.center.y
      ? selfRectangle.bottom - otherRectangle.top
      : selfRectangle.top - otherRectangle.bottom;
  return Math.abs(dx) < Math.abs(dy) ? new Vector(dx, 0) : new Vector(0, dy);
}

/**
 * 计算矩形从 beforeRectangle 沿 delta 扫掠时是否碰到 otherRectangle。
 * 返回最先接触的轴；仅边界相切不算碰撞。
 */
function getSweptCollisionAxis(beforeRectangle: Rectangle, delta: Vector, otherRectangle: Rectangle): "x" | "y" | null {
  const getAxisInterval = (
    bMin: number,
    bMax: number,
    oMin: number,
    oMax: number,
    velocity: number,
  ): [number, number] | null => {
    if (velocity === 0) {
      return bMin < oMax && bMax > oMin ? [-Infinity, Infinity] : null;
    }
    const enter = velocity > 0 ? (oMin - bMax) / velocity : (oMax - bMin) / velocity;
    const exit = velocity > 0 ? (oMax - bMin) / velocity : (oMin - bMax) / velocity;
    return [enter, exit];
  };

  const xInterval = getAxisInterval(
    beforeRectangle.left,
    beforeRectangle.right,
    otherRectangle.left,
    otherRectangle.right,
    delta.x,
  );
  if (!xInterval) return null;
  const yInterval = getAxisInterval(
    beforeRectangle.top,
    beforeRectangle.bottom,
    otherRectangle.top,
    otherRectangle.bottom,
    delta.y,
  );
  if (!yInterval) return null;

  const tEnter = Math.max(xInterval[0], yInterval[0]);
  const tExit = Math.min(xInterval[1], yInterval[1]);
  if (!(tEnter < tExit)) return null;
  if (tExit <= 0 || tEnter >= 1) return null;

  if (xInterval[0] === yInterval[0]) {
    return Math.abs(delta.x) >= Math.abs(delta.y) ? "x" : "y";
  }
  return xInterval[0] > yInterval[0] ? "x" : "y";
}

/**
 * 计算沿移动方向将挡路实体推到移动后矩形前方的位移。
 */
function getSweptPushDelta(
  beforeRectangle: Rectangle,
  afterRectangle: Rectangle,
  delta: Vector,
  otherRectangle: Rectangle,
): Vector | null {
  if (beforeRectangle.isCollideWith(otherRectangle)) {
    if (!afterRectangle.isCollideWith(otherRectangle)) return null;
    return getOverlapSeparation(afterRectangle, otherRectangle);
  }

  const axis = getSweptCollisionAxis(beforeRectangle, delta, otherRectangle);
  if (axis === null) return null;

  if (axis === "x") {
    if (delta.x > 0) {
      return new Vector(afterRectangle.right - otherRectangle.left, 0);
    }
    if (delta.x < 0) {
      return new Vector(afterRectangle.left - otherRectangle.right, 0);
    }
    return null;
  }

  if (delta.y > 0) {
    return new Vector(0, afterRectangle.bottom - otherRectangle.top);
  }
  if (delta.y < 0) {
    return new Vector(0, afterRectangle.top - otherRectangle.bottom);
  }
  return null;
}
/**
 * 一切独立存在、能被移动的东西，且放在框里能被连带移动的东西
 * 实体
 */
export abstract class Entity extends StageObject {
  /**
   * 将某个物体移动某个距离
   * @param delta
   */
  abstract move(delta: Vector): void;

  /**
   * 是否忽略自动对齐功能
   * 例如涂鸦就不吸附对齐
   */
  public isAlignExcluded = false;
  /**
   * 将某个物体移动到某个位置
   * 注意：看的是最小外接矩形的左上角位置，不是中心位置
   * @param location
   */
  abstract moveTo(location: Vector): void;

  /**
   * [
   *  { type: 'p', children: [{ text: 'Serialize just this paragraph.' }] },
   *  { type: 'h1', children: [{ text: 'And this heading.' }] }
   * ]
   */
  @serializable
  public details: Value = [];

  /**
   * 运行时直接父级 Section。
   * 不参与序列化，打开文件后由 `StageManager.updateReferences()` 重建。
   */
  public parentSection: Section | null = null;

  /**
   * 运行时层级深度。
   * 顶层实体和根 Section 都为 0，嵌套越深数值越大。
   */
  public sectionDepth: number = 0;

  /**
   * 运行时最近的锁定祖先 Section。
   * 沿父链读取当前状态，避免锁定切换后缓存过期。
   */
  public get nearestLockedAncestorSection(): Section | null {
    let current = this.parentSection;
    while (current) {
      if (current.locked) return current;
      current = current.parentSection;
    }
    return null;
  }

  /** 用于交互使用，比如鼠标悬浮显示details */
  public isMouseHover: boolean = false;

  public detailsButtonRectangle(): Rectangle {
    const thisRectangle = this.collisionBox.getRectangle();
    return new Rectangle(thisRectangle.rightTop.subtract(new Vector(10, 10)), new Vector(25, 25));
  }
  public isMouseInDetailsButton(mouseWorldLocation: Vector): boolean {
    return this.detailsButtonRectangle().isPointIn(mouseWorldLocation);
  }

  public referenceButtonCircle(): Circle {
    const thisRectangle = this.collisionBox.getRectangle();
    return new Circle(thisRectangle.leftTop.subtract(new Vector(25, 25)), 25);
  }
  public isMouseInReferenceButton(mouseWorldLocation: Vector): boolean {
    return this.referenceButtonCircle().isPointIn(mouseWorldLocation);
  }

  /**
   * 由于自身位置的移动，递归的更新所有父级Section的位置和大小。
   * 每次父框 adjustLocationAndSize 后，调用碰撞求解器推开与其重叠的同级分支。
   */
  protected updateFatherSectionByMove() {
    if (this.project.sectionMoveDepth > 0) return;
    let current = this.parentSection;
    while (current) {
      current.adjustLocationAndSize();
      // 父框增大后，检测并推移与其重叠的同级 Section 分支
      this.project.sectionCollisionSolver.solveOverlaps(current);
      current = current.parentSection;
    }
  }
  /**
   * 由于自身位置的更新，排开其他节点的位置
   * @param beforeRectangle 本次移动前的碰撞箱矩形；与 delta 一起传入时沿移动路径扫描碰撞
   * @param delta 本次移动的位移
   */
  protected updateOtherEntityLocationByMove(beforeRectangle?: Rectangle, delta?: Vector) {
    if (!Settings.isEnableEntityCollision || this.project.sectionMoveDepth > 0) {
      return;
    }
    if (delta && delta.isZero()) {
      return;
    }
    if (activeCollisionChain.has(this) || activeCollisionDepth >= MAX_COLLISION_DEPTH) {
      return;
    }
    activeCollisionDepth++;
    activeCollisionChain.add(this);
    try {
      const moveManager = this.project.entityMoveManager;
      for (const entity of this.project.stageManager.getEntities()) {
        if (entity === this) {
          continue;
        }
        if (activeCollisionChain.has(entity)) {
          continue;
        }
        // 同一次刚性移动批次内的实体互不碰撞，被推移的实体也不能推动批次内实体
        if (moveManager.isEntityInActiveMoveBatch(entity.uuid)) {
          continue;
        }
        this.collideWithOtherEntity(entity, beforeRectangle, delta);
      }
    } finally {
      activeCollisionChain.delete(this);
      activeCollisionDepth--;
    }
  }

  /**
   * 与其他实体碰撞，调整位置；能够递归传递
   * @param other 其他实体
   * @param beforeRectangle 本次移动前的碰撞箱矩形
   * @param delta 本次移动的位移
   */
  protected collideWithOtherEntity(other: Entity, beforeRectangle?: Rectangle, delta?: Vector) {
    if (!Settings.isEnableEntityCollision) {
      return;
    }
    const selfRectangle = this.collisionBox.getRectangle();
    const otherRectangle = other.collisionBox.getRectangle();

    if (beforeRectangle && delta && !delta.isZero()) {
      const moveDelta = getSweptPushDelta(beforeRectangle, selfRectangle, delta, otherRectangle);
      if (!moveDelta) {
        return;
      }
      other.move(moveDelta);
      return;
    }

    if (!selfRectangle.isCollideWith(otherRectangle)) {
      return;
    }
    other.move(getOverlapSeparation(selfRectangle, otherRectangle));
  }
  /**
   * 是不是因为所在的Section被折叠而隐藏了
   * 因为任何Entity都可以放入Section
   */
  abstract isHiddenBySectionCollapse: boolean;

  // 桥接模式，让详细信息的各种操作封装在外部类中
  public detailsManager = new DetailsManager(this);
}
