import { describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import type { Project } from "@/core/Project";

vi.mock("@/core/service/Settings", () => ({
  Settings: { isEnableSectionCollision: true, isEnableEntityCollision: true },
}));
vi.mock("@/core/Project", () => ({
  Project: class Project {},
  service: () => (target: unknown) => target,
}));
vi.mock("@/core/stage/stageObject/abstract/StageEntity", () => ({ Entity: class {} }));
vi.mock("@/core/stage/stageObject/entity/Section", () => ({ Section: class Section {} }));

import { Section } from "@/core/stage/stageObject/entity/Section";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { SectionCollisionSolver } from "./SectionCollisionSolver";

function createSection(uuid: string, x: number, y: number, width = 100, height = 100): Section {
  const rectangle = new Rectangle(new Vector(x, y), new Vector(width, height));
  return Object.assign(Object.create(Section.prototype) as Section, {
    uuid,
    locked: false,
    parentSection: null,
    children: [],
    collisionBox: new CollisionBox([rectangle]),
    adjustLocationAndSize: vi.fn(),
  });
}

function setup(activeBatchUuids: string[] = []) {
  const roots: Section[] = [];
  const batch = new Set(activeBatchUuids);
  const project = {
    stageManager: { getRootSections: () => roots },
    entityMoveManager: { isEntityInActiveMoveBatch: (uuid: string) => batch.has(uuid) },
  } as unknown as Project;
  return { project, roots, solver: new SectionCollisionSolver(project) };
}

describe("section collision solver rigid batch", () => {
  it("does not push sibling sections that belong to the same move batch", () => {
    const { project, roots, solver } = setup(["batch-sibling"]);
    const parent = createSection("parent", -50, -50, 300, 300);
    const grown = createSection("grown", 0, 0);
    const sibling = createSection("batch-sibling", 50, 0);
    parent.children = [grown, sibling];
    grown.parentSection = parent;
    sibling.parentSection = parent;
    roots.push(parent);
    const originalLocation = sibling.collisionBox.getRectangle().location.clone();

    solver.solveOverlaps(grown);

    expect(sibling.collisionBox.getRectangle().location).toEqual(originalLocation);
    expect(grown.collisionBox.getRectangle().isCollideWith(sibling.collisionBox.getRectangle())).toBe(true);
    expect(project).toBeTruthy();
  });

  it("still pushes sibling sections outside the move batch", () => {
    const { roots, solver } = setup([]);
    const parent = createSection("parent", -50, -50, 300, 300);
    const grown = createSection("grown", 0, 0);
    const sibling = createSection("sibling", 50, 0);
    parent.children = [grown, sibling];
    grown.parentSection = parent;
    sibling.parentSection = parent;
    roots.push(parent);

    solver.solveOverlaps(grown);

    expect(sibling.collisionBox.getRectangle().location).toEqual(new Vector(100, 0));
    expect(grown.collisionBox.getRectangle().isCollideWith(sibling.collisionBox.getRectangle())).toBe(false);
  });
});
