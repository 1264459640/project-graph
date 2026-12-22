// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import type { Project } from "@/core/Project";

vi.mock("@/core/service/Settings", () => ({
  Settings: { isEnableEntityCollision: true, isEnableSectionCollision: true },
}));
vi.mock("@/core/Project", () => ({
  Project: class Project {},
  service: () => (target: unknown) => target,
}));
vi.mock("@/core/stage/stageObject/tools/entityDetailsManager", () => ({ DetailsManager: class {} }));
vi.mock("@/core/stage/stageObject/entity/Section", () => ({ Section: class Section {} }));
vi.mock("@/utils/treeValidation", () => ({ showTreeValidationErrors: vi.fn() }));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/EntityAlignEffect", () => ({
  EntityAlignEffect: { fromEntity: vi.fn() },
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/EntityJumpMoveEffect", () => ({
  EntityJumpMoveEffect: class {},
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectanglePushInEffect", () => ({
  RectanglePushInEffect: { sectionGoInGoOut: vi.fn() },
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectangleRenderEffect", () => ({
  RectangleRenderEffect: { fromShiftClickSelect: vi.fn(), fromPreAlign: vi.fn() },
}));
vi.mock("@/core/service/feedbackService/SoundService", () => ({
  SoundService: { play: { alignAndAttach: vi.fn(), entityJumpSoundFile: vi.fn() } },
}));

import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { EntityMoveManager } from "./StageEntityMoveManager";
import { AutoAlign } from "./StageAutoAlignManager";

class TestEntity extends ConnectableEntity {
  uuid: string;
  public collisionBox: Entity["collisionBox"];
  isHiddenBySectionCollapse = false;
  moveCount = 0;
  public rect: Rectangle;
  public isAlignExcluded = false;

  constructor(
    protected readonly project: Project,
    uuid: string,
    rectangle: Rectangle,
  ) {
    super();
    this.uuid = uuid;
    this.rect = rectangle;
    this.collisionBox = { getRectangle: () => this.rect } as unknown as Entity["collisionBox"];
  }

  get geometryCenter(): Vector {
    return this.rect.center;
  }

  move(delta: Vector): void {
    this.moveCount++;
    const beforeRectangle = this.rect.clone();
    this.rect = new Rectangle(this.rect.location.add(delta), this.rect.size.clone());
    this.updateOtherEntityLocationByMove(beforeRectangle, delta);
  }

  moveTo(location: Vector): void {
    this.rect = new Rectangle(location.clone(), this.rect.size.clone());
  }
}

function setup(entities: Entity[] = []) {
  const project = {
    sectionMoveDepth: 0,
    stageManager: {
      getEntities: () => entities,
      getSelectedEntities: () => entities.filter((entity) => entity.isSelected),
    },
    graphMethods: { getSuccessorSet: () => [] as Entity[] },
  } as unknown as Project;
  const moveManager = new EntityMoveManager(project);
  (project as unknown as { entityMoveManager: EntityMoveManager }).entityMoveManager = moveManager;
  return { project, moveManager, entities };
}

function selectAll(entities: Entity[]) {
  for (const entity of entities) {
    entity.isSelected = true;
  }
}

describe("rigid move batch", () => {
  it("moves overlapping selected entities by the same delta without self collision", () => {
    const { project, moveManager, entities } = setup();
    const first = new TestEntity(project, "a", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const second = new TestEntity(project, "b", new Rectangle(new Vector(50, 0), new Vector(100, 100)));
    const third = new TestEntity(project, "c", new Rectangle(new Vector(100, 0), new Vector(100, 100)));
    entities.push(first, second, third);
    selectAll(entities);

    moveManager.moveSelectedEntities(new Vector(200, 50), false);

    expect(first.rect.location).toEqual(new Vector(200, 50));
    expect(second.rect.location).toEqual(new Vector(250, 50));
    expect(third.rect.location).toEqual(new Vector(300, 50));
    expect([first.moveCount, second.moveCount, third.moveCount]).toEqual([1, 1, 1]);
  });

  it("deduplicates parent and child when tree moving selected nodes", () => {
    const { project, moveManager, entities } = setup();
    const parent = new TestEntity(project, "parent", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const child = new TestEntity(project, "child", new Rectangle(new Vector(0, 120), new Vector(100, 100)));
    entities.push(parent, child);
    selectAll(entities);
    const successors = new Map<string, Entity[]>([
      ["parent", [parent, child]],
      ["child", [child]],
    ]);
    (
      project as unknown as { graphMethods: { getSuccessorSet: (node: Entity) => Entity[] } }
    ).graphMethods.getSuccessorSet = (node: Entity) => successors.get(node.uuid) ?? [node];

    moveManager.moveEntitiesWithChildren(new Vector(40, 0), false);

    expect(parent.rect.location).toEqual(new Vector(40, 0));
    expect(child.rect.location).toEqual(new Vector(40, 120));
    expect([parent.moveCount, child.moveCount]).toEqual([1, 1]);
    expect(child.rect.top - parent.rect.bottom).toBe(20);
  });

  it("pushes a blocking entity ahead and never lets it push the moving batch back", () => {
    const { project, moveManager, entities } = setup();
    const mover = new TestEntity(project, "mover", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const blocker = new TestEntity(project, "blocker", new Rectangle(new Vector(150, 0), new Vector(100, 100)));
    const otherSelected = new TestEntity(project, "other", new Rectangle(new Vector(500, 0), new Vector(100, 100)));
    entities.push(mover, blocker, otherSelected);
    mover.isSelected = true;
    otherSelected.isSelected = true;

    moveManager.moveSelectedEntities(new Vector(300, 0), false);

    expect(mover.rect.location).toEqual(new Vector(300, 0));
    expect(otherSelected.rect.location).toEqual(new Vector(800, 0));
    expect(otherSelected.moveCount).toBe(1);
    expect(blocker.rect.location).toEqual(new Vector(400, 0));
  });

  it("wraps single entity movement in a rigid batch", () => {
    const { project, moveManager, entities } = setup();
    const mover = new TestEntity(project, "mover", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const blocker = new TestEntity(project, "blocker", new Rectangle(new Vector(150, 0), new Vector(100, 100)));
    entities.push(mover, blocker);

    moveManager.moveEntityUtils(mover, new Vector(180, 0), false);

    expect(mover.rect.location).toEqual(new Vector(180, 0));
    expect(blocker.rect.location).toEqual(new Vector(280, 0));
  });

  it("keeps section children in the same rigid batch", () => {
    const { project, moveManager, entities } = setup();
    const child = new TestEntity(project, "child", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const sectionRect = new Rectangle(new Vector(-20, -20), new Vector(200, 140));
    const section = Object.assign(Object.create(Section.prototype) as Section, {
      uuid: "section",
      parentSection: null,
      nearestLockedAncestorSection: null,
      isSelected: true,
      children: [child],
      collisionBox: { getRectangle: () => sectionRect },
      move(delta: Vector) {
        sectionRect.location = sectionRect.location.add(delta);
        if (!child.isSelected) child.move(delta);
      },
    });
    entities.push(section, child);
    child.parentSection = section;
    selectAll([section]);

    moveManager.moveSelectedEntities(new Vector(200, 0), false);

    expect(sectionRect.location).toEqual(new Vector(180, -20));
    expect(child.rect.location).toEqual(new Vector(200, 0));
    expect(child.moveCount).toBe(1);
  });
});

describe("auto align rigid movement", () => {
  it("snaps multi-selected nodes to grid without separating them", () => {
    const { project, entities } = setup();
    const first = new TestEntity(project, "a", new Rectangle(new Vector(10, 0), new Vector(100, 100)));
    const second = new TestEntity(project, "b", new Rectangle(new Vector(30, 0), new Vector(100, 100)));
    entities.push(first, second);
    selectAll(entities);
    const autoAlign = new AutoAlign(project);

    autoAlign.alignAllSelectedToGrid();

    expect(first.rect.location).toEqual(new Vector(0, 0));
    expect(second.rect.location).toEqual(new Vector(20, 0));
    expect([first.moveCount, second.moveCount]).toEqual([1, 1]);
  });
});
