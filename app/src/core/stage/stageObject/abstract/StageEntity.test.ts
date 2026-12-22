import { describe, expect, it, vi } from "vitest";
import type { Project } from "@/core/Project";

vi.mock("@/core/service/Settings", () => ({ Settings: { isEnableEntityCollision: true } }));
vi.mock("@/core/stage/stageObject/tools/entityDetailsManager", () => ({ DetailsManager: class {} }));

import { Entity } from "./StageEntity";
import type { Section } from "../entity/Section";
import { Rectangle } from "@graphif/shapes";
import { Vector } from "@graphif/data-structures";

describe("entity collision separation", () => {
  it.each([
    [new Rectangle(new Vector(0, 0), new Vector(100, 100)), new Rectangle(new Vector(0, 0), new Vector(100, 100))],
    [new Rectangle(new Vector(0, 0), new Vector(100, 100)), new Rectangle(new Vector(40, 40), new Vector(20, 20))],
    [new Rectangle(new Vector(0, 0), new Vector(100, 100)), new Rectangle(new Vector(80, 10), new Vector(100, 100))],
  ])("separates overlapping rectangles without recursive zero movement", (first, second) => {
    type Collider = { collideWithOtherEntity(other: Collider): void; move(delta: Vector): void };
    const entities: Collider[] = [];
    let moves = 0;
    for (const rectangle of [first, second]) {
      const entity = Object.assign(Object.create(Entity.prototype), {
        collisionBox: { getRectangle: () => rectangle },
        move(delta: Vector) {
          expect(++moves).toBeLessThan(4);
          rectangle.location = rectangle.location.add(delta);
          for (const other of entities) if (other !== entity) entity.collideWithOtherEntity(other);
        },
      }) as Collider;
      entities.push(entity);
    }
    entities[0].collideWithOtherEntity(entities[1]);
    expect(first.isCollideWith(second)).toBe(false);
    expect(moves).toBe(1);
  });
});

class SweepTestEntity extends Entity {
  public collisionBox: Entity["collisionBox"];
  public isHiddenBySectionCollapse = false;
  public rect: Rectangle;
  public moveCount = 0;

  constructor(
    protected readonly project: Project,
    public uuid: string,
    rectangle: Rectangle,
  ) {
    super();
    this.rect = rectangle;
    this.collisionBox = { getRectangle: () => this.rect } as unknown as Entity["collisionBox"];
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

  collide(other: Entity, beforeRectangle?: Rectangle, delta?: Vector) {
    this.collideWithOtherEntity(other, beforeRectangle, delta);
  }
}

function setupProject(entities: Entity[], batchUuids: Set<string> = new Set()) {
  const project = {
    sectionMoveDepth: 0,
    stageManager: { getEntities: () => entities },
    entityMoveManager: { isEntityInActiveMoveBatch: (uuid: string) => batchUuids.has(uuid) },
  } as unknown as Project;
  return project;
}

describe("swept collision", () => {
  it.each([
    {
      name: "right",
      mover: new Rectangle(new Vector(0, 0), new Vector(100, 100)),
      delta: new Vector(300, 0),
      obstacle: new Rectangle(new Vector(150, 0), new Vector(100, 100)),
      expectedObstacle: new Vector(400, 0),
    },
    {
      name: "left",
      mover: new Rectangle(new Vector(300, 0), new Vector(100, 100)),
      delta: new Vector(-300, 0),
      obstacle: new Rectangle(new Vector(50, 0), new Vector(100, 100)),
      expectedObstacle: new Vector(-100, 0),
    },
    {
      name: "down",
      mover: new Rectangle(new Vector(0, 0), new Vector(100, 100)),
      delta: new Vector(0, 300),
      obstacle: new Rectangle(new Vector(0, 150), new Vector(100, 100)),
      expectedObstacle: new Vector(0, 400),
    },
    {
      name: "up",
      mover: new Rectangle(new Vector(0, 300), new Vector(100, 100)),
      delta: new Vector(0, -300),
      obstacle: new Rectangle(new Vector(0, 50), new Vector(100, 100)),
      expectedObstacle: new Vector(0, -100),
    },
  ])(
    "pushes obstacle forward without teleporting through in $name direction",
    ({ mover, delta, obstacle, expectedObstacle }) => {
      const entities: Entity[] = [];
      const project = setupProject(entities);
      const moving = new SweepTestEntity(project, "mover", mover);
      const blocked = new SweepTestEntity(project, "blocked", obstacle);
      entities.push(moving, blocked);

      moving.move(delta);

      expect(moving.rect.location).toEqual(new Vector(mover.location.x + delta.x, mover.location.y + delta.y));
      expect(blocked.rect.location).toEqual(expectedObstacle);
      expect(moving.rect.isCollideWith(blocked.rect)).toBe(false);
    },
  );

  it("pushes in travel direction even after passing the old center", () => {
    const entities: Entity[] = [];
    const project = setupProject(entities);
    const moving = new SweepTestEntity(project, "mover", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const blocked = new SweepTestEntity(project, "blocked", new Rectangle(new Vector(150, 0), new Vector(100, 100)));
    entities.push(moving, blocked);

    moving.move(new Vector(180, 0));

    expect(moving.rect.left).toBe(180);
    expect(blocked.rect.left).toBe(280);
  });

  it("supports diagonal movement by pushing along the earliest contact axis", () => {
    const entities: Entity[] = [];
    const project = setupProject(entities);
    const moving = new SweepTestEntity(project, "mover", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const blocked = new SweepTestEntity(project, "blocked", new Rectangle(new Vector(150, 40), new Vector(100, 100)));
    entities.push(moving, blocked);

    moving.move(new Vector(300, 20));

    expect(moving.rect.location).toEqual(new Vector(300, 20));
    expect(blocked.rect.location).toEqual(new Vector(400, 40));
  });

  it("propagates a chain in order and terminates", () => {
    const entities: Entity[] = [];
    const project = setupProject(entities);
    const first = new SweepTestEntity(project, "a", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const second = new SweepTestEntity(project, "b", new Rectangle(new Vector(150, 0), new Vector(100, 100)));
    const third = new SweepTestEntity(project, "c", new Rectangle(new Vector(300, 0), new Vector(100, 100)));
    entities.push(first, second, third);

    first.move(new Vector(400, 0));

    expect([first.rect.left, second.rect.left, third.rect.left]).toEqual([400, 500, 600]);
    expect(first.rect.isCollideWith(second.rect)).toBe(false);
    expect(second.rect.isCollideWith(third.rect)).toBe(false);
    expect([first.moveCount, second.moveCount, third.moveCount]).toEqual([1, 1, 1]);
  });

  it("skips entities in the same rigid move batch", () => {
    const entities: Entity[] = [];
    const project = setupProject(entities, new Set(["mover", "selected"]));
    const moving = new SweepTestEntity(project, "mover", new Rectangle(new Vector(0, 0), new Vector(100, 100)));
    const selected = new SweepTestEntity(project, "selected", new Rectangle(new Vector(150, 0), new Vector(100, 100)));
    entities.push(moving, selected);

    moving.move(new Vector(300, 0));

    expect(selected.rect.location).toEqual(new Vector(150, 0));
    expect(selected.moveCount).toBe(0);
  });
});

describe("section locking", () => {
  it("uses current lock states through nested parents without rebuilding the stage", () => {
    const outer = Object.assign(Object.create(Entity.prototype), { parentSection: null, locked: false }) as Section;
    const inner = Object.assign(Object.create(Entity.prototype), { parentSection: outer, locked: false }) as Section;
    const child = Object.assign(Object.create(Entity.prototype), { parentSection: inner }) as Entity;
    expect(child.nearestLockedAncestorSection).toBeNull();
    outer.locked = true;
    expect(child.nearestLockedAncestorSection).toBe(outer);
    inner.locked = true;
    expect(child.nearestLockedAncestorSection).toBe(inner);
    inner.locked = false;
    expect(child.nearestLockedAncestorSection).toBe(outer);
    outer.locked = false;
    expect(child.nearestLockedAncestorSection).toBeNull();
    child.parentSection = null;
    inner.locked = true;
    expect(child.nearestLockedAncestorSection).toBeNull();
  });
});
