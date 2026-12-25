import { Project, service } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import { EntityJumpMoveEffect } from "@/core/service/feedbackService/effectEngine/concrete/EntityJumpMoveEffect";
import { RectanglePushInEffect } from "@/core/service/feedbackService/effectEngine/concrete/RectanglePushInEffect";
import { SoundService } from "@/core/service/feedbackService/SoundService";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { Vector } from "@graphif/data-structures";

/**
 * 管理节点的位置移动
 * 不仅仅有鼠标拖动的移动，还有对齐造成的移动
 * 还要处理节点移动后，对Section大小造成的影响
 * 以后还可能有自动布局的功能
 */
@service("entityMoveManager")
export class EntityMoveManager {
  constructor(private readonly project: Project) {}

  /**
   * 当前正在进行的刚性移动批次。
   * 批次内所有实体共享同一位移，彼此之间不参与碰撞；被推移的批次外实体也不能反向推动批次内实体。
   */
  private activeMoveBatchUuids: Set<string> | null = null;

  public isEntityInActiveMoveBatch(uuid: string): boolean {
    return this.activeMoveBatchUuids?.has(uuid) ?? false;
  }

  // ─────── 持续移动物理引擎（复用 Camera 同款物理模型）───────
  /** 方向命令向量，由快捷键 press/release 写入，值域 [-1,1]×[-1,1] */
  public moveAccelerateCommander: Vector = Vector.getZero();
  /** 当前速度 */
  private moveSpeed: Vector = Vector.getZero();
  /** 速度指数摩擦力指数（与 Camera 保持一致） */
  private readonly frictionExponent = 1.5;

  private previewBatch: Map<string, Entity> | null = null;

  private withMovePreviewBatch(action: () => void) {
    if (this.previewBatch) {
      action();
      return;
    }
    const batch = new Map<string, Entity>();
    this.previewBatch = batch;
    try {
      action();
    } finally {
      this.previewBatch = null;
      if (batch.size > 0) {
        this.project.collaboration?.broadcastMovePreview([...batch.values()]);
      }
    }
  }

  private markMovePreview(entity: Entity) {
    this.previewBatch?.set(String(entity.uuid), entity);
  }

  /**
   * 每帧物理 tick：把速度转化为实体位移
   * 注意：移动过程中不记录历史（避免历史爆炸），松开按键速度归零后再记录一次
   */
  tick() {
    if (this.moveAccelerateCommander.isZero() && this.moveSpeed.isZero()) {
      return;
    }

    // 摩擦力（与 Camera.tick 完全相同的公式）
    let friction = Vector.getZero();
    if (!this.moveSpeed.isZero()) {
      const speedSize = this.moveSpeed.magnitude();
      friction = this.moveSpeed
        .normalize()
        .multiply(-1)
        .multiply(Settings.moveFriction * speedSize ** this.frictionExponent)
        .limitX(-300, 300)
        .limitY(-300, 300);
    }

    // 动力（与相机移动相同的缩放感知公式：视野越宏观，移动速度越快）
    const power = this.moveAccelerateCommander
      .multiply(Settings.moveAmplitude * (1 / this.project.camera.currentScale) ** 2)
      .limitX(-300, 300)
      .limitY(-300, 300);

    this.moveSpeed = this.moveSpeed.add(power).add(friction);

    // 速度足够小时归零，防止无限微小漂移
    if (this.moveSpeed.magnitude() < 0.01) {
      this.moveSpeed = Vector.getZero();
      // 速度真正停止时记录一次历史
      if (this.moveAccelerateCommander.isZero()) {
        this.project.historyManager.recordStep();
      }
      return;
    }

    // 用整帧位移驱动实体（不触发历史记录）
    this.moveEntitiesWithChildren(this.moveSpeed, true);
  }

  /**
   * 持续移动：某方向键按下
   */
  public continuousMoveKeyPress(direction: Vector) {
    this.moveAccelerateCommander = this.moveAccelerateCommander.add(direction).limitX(-1, 1).limitY(-1, 1);
  }

  /**
   * 持续移动：某方向键松开（速度会自然衰减至停止后记录历史）
   */
  public continuousMoveKeyRelease(direction: Vector) {
    this.moveAccelerateCommander = this.moveAccelerateCommander.subtract(direction).limitX(-1, 1).limitY(-1, 1);
  }

  /**
   * 立刻刹车：清除命令向量和速度（进入编辑模式等场景使用）
   */
  public stopImmediately() {
    this.moveAccelerateCommander = Vector.getZero();
    this.moveSpeed = Vector.getZero();
  }
  // ─────────────────────────────────────────────────────────────

  /**
   * 检查实体是否可以移动（考虑锁定状态）
   * @param entity 要检查的实体
   * @returns 如果实体可以移动返回 true，否则返回 false
   */
  private canMoveEntity(entity: Entity): boolean {
    if (entity.nearestLockedAncestorSection !== null) return false;
    return (this.project.collaboration?.getLockForObject(String(entity.uuid)) ?? null) === null;
  }

  /**
   * 让某一个实体移动一小段距离
   * @param entity
   * @param delta
   * @param isAutoAdjustSection 移动的时候是否触发分组框的弹性调整
   */
  moveEntityUtils(entity: Entity, delta: Vector, isAutoAdjustSection: boolean = true) {
    // 检查实体是否可以被移动（锁定状态检查）
    if (!this.canMoveEntity(entity)) {
      return;
    }
    if (delta.isZero()) {
      return;
    }
    if (this.activeMoveBatchUuids) {
      // 已在批次中（例如批次循环内的单实体移动），保持当前批次不变
      this.moveEntityInBatch(entity, delta, isAutoAdjustSection);
      return;
    }
    this.moveEntities([entity], delta, isAutoAdjustSection);
  }

  private moveEntityInBatch(entity: Entity, delta: Vector, isAutoAdjustSection: boolean) {
    entity.move(delta);
    this.markMovePreview(entity);
    if (isAutoAdjustSection) {
      let current = entity.parentSection;
      while (current) {
        current.adjustLocationAndSize();
        this.markMovePreview(current);
        current = current.parentSection;
      }
    }
  }

  /**
   * 计算一批实体刚性移动时的显式移动目标和完整批次集合。
   * Section 会自身递归移动未被选中的子元素，因此这些后代只加入批次集合，不再作为显式目标重复移动。
   */
  private collectMovePlan(roots: Entity[]): { targets: Entity[]; batch: Entity[] } {
    const rootSet = new Set<Entity>();
    const orderedRoots: Entity[] = [];
    for (const root of roots) {
      if (rootSet.has(root)) continue;
      rootSet.add(root);
      orderedRoots.push(root);
    }

    const batchSet = new Set<Entity>(orderedRoots);
    const implicitlyMoved = new Set<Entity>();
    const traversedSections = new Set<Section>();

    const traverseSection = (section: Section) => {
      if (traversedSections.has(section)) return;
      traversedSections.add(section);
      for (const child of section.children) {
        batchSet.add(child);
        if (child.isSelected) {
          // 选中的子节点会作为移动目标单独移动，Section.move 会跳过它
          continue;
        }
        if (implicitlyMoved.has(child)) continue;
        implicitlyMoved.add(child);
        if (child instanceof Section) {
          traverseSection(child);
        }
      }
    };

    for (const root of orderedRoots) {
      if (root instanceof Section) {
        traverseSection(root);
      }
    }

    const targets = orderedRoots.filter((root) => !implicitlyMoved.has(root));
    return { targets, batch: Array.from(batchSet) };
  }

  /**
   * 批次内实体按运动方向从前往后排序，保证推挤顺序稳定。
   */
  private sortByMoveDirection(entities: Entity[], delta: Vector): Entity[] {
    const scores = new Map<Entity, number>();
    for (const entity of entities) {
      const center = entity.collisionBox.getRectangle().center;
      scores.set(entity, center.x * delta.x + center.y * delta.y);
    }
    return [...entities].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));
  }

  private executeMoveTargets(targets: Entity[], batch: Entity[], delta: Vector, isAutoAdjustSection: boolean) {
    if (delta.isZero()) return;
    const movableTargets = targets.filter((entity) => this.canMoveEntity(entity));
    if (movableTargets.length === 0) return;

    const sortedTargets = this.sortByMoveDirection(movableTargets, delta);
    const previousBatchUuids = this.activeMoveBatchUuids;
    const combinedBatchUuids = new Set(previousBatchUuids ?? []);
    for (const entity of batch) {
      combinedBatchUuids.add(entity.uuid);
    }
    this.activeMoveBatchUuids = combinedBatchUuids;
    try {
      for (const entity of sortedTargets) {
        this.moveEntityInBatch(entity, delta, isAutoAdjustSection);
      }
    } finally {
      this.activeMoveBatchUuids = previousBatchUuids;
    }
  }

  /**
   * 将给定实体作为一个刚性整体移动
   */
  moveEntities(entities: Entity[], delta: Vector, isAutoAdjustSection: boolean = true) {
    if (delta.isZero()) return;
    const { targets, batch } = this.collectMovePlan(entities);
    this.executeMoveTargets(targets, batch, delta, isAutoAdjustSection);
  }

  /**
   * 跳跃式移动传入的实体
   * 会破坏嵌套关系
   * @param entity
   * @param delta
   */
  jumpMoveEntityUtils(entity: Entity, delta: Vector) {
    // 检查实体是否可以被移动（锁定状态检查）
    if (!this.canMoveEntity(entity)) {
      return;
    }

    const beforeMoveRect = entity.collisionBox.getRectangle().clone();
    console.log("JUMP MOVE");
    // 将自己移动前加特效
    this.project.effects.addEffect(new EntityJumpMoveEffect(15, beforeMoveRect, delta));

    // 即将跳入的sections区域
    const targetSection = this.project.sectionMethods.getInnermostSectionByLocation(beforeMoveRect.center.add(delta));

    // 检查目标位置是否在锁定的 section 内（包括祖先section的锁定状态）
    if (
      targetSection &&
      (targetSection.locked || this.project.sectionMethods.isObjectBeLockedBySection(targetSection))
    ) {
      return;
    }
    // 改变层级
    if (targetSection === null) {
      // 代表想要走出当前section
      if (entity.parentSection) {
        this.project.stageManager.goOutSection([entity], entity.parentSection);
      }
    } else {
      this.project.sectionInOutManager.goInSection([entity], targetSection);
      this.project.effects.addEffect(
        new RectanglePushInEffect(entity.collisionBox.getRectangle(), targetSection.collisionBox.getRectangle()),
      );
      SoundService.play.entityJumpSoundFile();
    }

    // 让自己移动
    // entity.move(delta);
    this.moveEntityUtils(entity, delta, false);
  }

  /**
   * 将某个实体移动到目标位置
   * @param entity
   * @param location
   */
  moveEntityToUtils(entity: Entity, location: Vector) {
    // 检查实体是否可以被移动（锁定状态检查）
    if (!this.canMoveEntity(entity)) {
      return;
    }
    entity.moveTo(location);
    let current = entity.parentSection;
    while (current) {
      current.adjustLocationAndSize();
      current = current.parentSection;
    }
  }

  /**
   * 移动所有选中的实体一小段距离
   * @param delta
   * @param isAutoAdjustSection
   */
  moveSelectedEntities(delta: Vector, isAutoAdjustSection: boolean = true) {
    if (delta.isZero()) return;
    const selectedEntities = this.project.stageManager.getEntities().filter((node) => node.isSelected);
    this.withMovePreviewBatch(() => {
      this.moveEntities(selectedEntities, delta, isAutoAdjustSection);
    });
  }

  /**
   * 跳跃式移动所有选中的可连接实体
   * 会破坏框的嵌套关系
   * @param delta
   */
  jumpMoveSelectedConnectableEntities(delta: Vector) {
    this.withMovePreviewBatch(() => {
      for (const node of this.project.stageManager.getConnectableEntity()) {
        if (node.isSelected) {
          this.jumpMoveEntityUtils(node, delta);
        }
      }
    });
  }

  /**
   * 树型移动 所有选中的实体
   * @param delta
   * @param skipDashed 是否跳过虚线边（树形格式化时传 true，避免带动虚线连接的节点）
   */
  moveEntitiesWithChildren(delta: Vector, skipDashed = true) {
    if (delta.isZero()) return;
    const roots: Entity[] = [];
    for (const node of this.project.stageManager.getEntities()) {
      if (!node.isSelected) continue;
      roots.push(node);
      if (node instanceof ConnectableEntity) {
        for (const successor of this.project.graphMethods.getSuccessorSet(node, true, skipDashed)) {
          roots.push(successor);
        }
      }
    }
    this.withMovePreviewBatch(() => {
      this.moveEntities(roots, delta);
    });
  }
  /**
   * 树形移动传入的可连接实体
   * @param node
   * @param delta
   * @param skipDashed 是否跳过虚线边（树形格式化时传 true，避免带动虚线连接的节点）
   */
  moveWithChildren(node: ConnectableEntity, delta: Vector, skipDashed = false) {
    if (delta.isZero()) return;
    const successorSet = this.project.graphMethods.getSuccessorSet(node, true, skipDashed);
    this.moveEntities([...successorSet], delta);
  }

  // 按住shift键移动
}
