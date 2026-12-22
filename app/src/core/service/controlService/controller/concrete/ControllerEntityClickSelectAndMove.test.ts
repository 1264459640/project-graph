import { describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";
import type { Project } from "@/core/Project";

vi.mock("@/core/service/Settings", () => ({
  Settings: {
    viewerMode: false,
    mouseLeftMode: "selectAndMove",
    reverseTreeMoveMode: false,
    enableDragAutoAlign: false,
    enableDragAlignToGrid: false,
    enableDragNodeShakeDetachFromEdge: false,
  },
}));
vi.mock("@/utils/platform", () => ({ isMac: false }));
vi.mock("@/core/stage/stageObject/abstract/StageEntity", () => ({ Entity: class {} }));
vi.mock("@/core/stage/stageObject/entity/Section", () => ({ Section: class {} }));
vi.mock("@/core/service/dataManageService/connectNodeSmartTools", () => ({
  ConnectNodeSmartTools: { removeNodeFromTree: vi.fn() },
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectangleNoteEffect", () => ({
  RectangleNoteEffect: { fromShiftClickSelect: vi.fn() },
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectangleRenderEffect", () => ({
  RectangleRenderEffect: { fromShiftClickSelect: vi.fn() },
}));

import { ControllerEntityClickSelectAndMoveClass } from "./ControllerEntityClickSelectAndMove";

function createMouseEvent(viewX: number, viewY: number, button = 0): MouseEvent {
  return { button, clientX: viewX, clientY: viewY } as MouseEvent;
}

function setup(initialScale = 1) {
  const camera = {
    location: Vector.getZero(),
    shakeLocation: Vector.getZero(),
    currentScale: initialScale,
    isPreGrabbingWhenSpace: false,
  };
  const pressingKeySet = new Set<string>();
  const moveSelectedEntities = vi.fn();
  const moveEntitiesWithChildren = vi.fn();
  const clickedEntity = { isSelected: false };
  const project = {
    controller: {
      camera,
      pressingKeySet,
      rectangleSelect: { isUsing: false },
      cutting: { isUsing: false },
    },
    renderer: {
      transformView2World: (point: Vector) => point.multiply(1 / camera.currentScale).add(camera.location),
    },
    stageManager: {
      getStageObjects: () => [clickedEntity],
      getSelectedEntities: () => [clickedEntity],
      isHaveEntitySelected: () => true,
    },
    controllerUtils: {
      isClickedResizeRect: () => false,
      getClickedStageObject: () => clickedEntity,
    },
    entityMoveManager: { moveSelectedEntities, moveEntitiesWithChildren },
    autoAlign: { preAlignAllSelected: vi.fn() },
  } as unknown as Project;
  const controller = new ControllerEntityClickSelectAndMoveClass(project);
  return { controller, camera, pressingKeySet, moveSelectedEntities };
}

describe("controller drag delta in view space", () => {
  it("does not move nodes when only camera zoom changes, and scales screen movement correctly", () => {
    const { controller, camera, moveSelectedEntities } = setup(1);
    controller.mousedown(createMouseEvent(100, 100));

    camera.currentScale = 2;
    controller.mousemove(createMouseEvent(100, 100));
    expect(moveSelectedEntities).not.toHaveBeenCalled();

    controller.mousemove(createMouseEvent(110, 100));
    expect(moveSelectedEntities).toHaveBeenLastCalledWith(new Vector(5, 0));

    camera.currentScale = 0.5;
    controller.mousemove(createMouseEvent(110, 100));
    expect(moveSelectedEntities).toHaveBeenCalledTimes(1);

    controller.mousemove(createMouseEvent(120, 100));
    expect(moveSelectedEntities).toHaveBeenLastCalledWith(new Vector(20, 0));
  });

  it("locks shift axis based on screen pixels rather than world units", () => {
    const { controller, pressingKeySet, moveSelectedEntities } = setup(0.25);
    controller.mousedown(createMouseEvent(100, 100));
    pressingKeySet.add("shift");

    controller.mousemove(createMouseEvent(102, 102));
    expect(moveSelectedEntities).toHaveBeenLastCalledWith(new Vector(8, 8));

    controller.mousemove(createMouseEvent(104, 103));
    expect(moveSelectedEntities).toHaveBeenLastCalledWith(new Vector(8, 0));
  });
});
