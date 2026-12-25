import { describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";
import type { Project } from "@/core/Project";

vi.mock("@/core/service/Settings", () => ({ Settings: { doubleClickEmptySpaceAction: "createTextNode" } }));
vi.mock("@/core/stage/stageObject/entity/Section", () => ({ Section: class {} }));

import { ControllerEntityCreateClass } from "./ControllerEntityCreate";

function makeProject(addTextNodeByLocation: ReturnType<typeof vi.fn>, ensureLocalEditAllowed?: () => boolean) {
  return {
    controller: { camera: {}, pressingKeySet: new Set() },
    rectangleSelect: { shutDown: vi.fn() },
    renderer: { transformView2World: (point: Vector) => point },
    stageManager: {
      findEntityByLocation: () => null,
      isEntityOnLocation: () => false,
      isAssociationOnLocation: () => false,
    },
    sectionMethods: { getSectionsByInnerLocation: () => [] },
    controllerUtils: { addTextNodeByLocation },
    collaboration: ensureLocalEditAllowed ? { ensureLocalEditAllowed } : undefined,
  } as unknown as Project;
}

describe("double-click creation", () => {
  it("requests immediate editing for a new text node", () => {
    const addTextNodeByLocation = vi.fn();
    const project = makeProject(addTextNodeByLocation);
    new ControllerEntityCreateClass(project).mouseDoubleClick({ button: 0, clientX: 80, clientY: 60 } as MouseEvent);
    expect(addTextNodeByLocation).toHaveBeenCalledWith(new Vector(80, 60), true, true);
  });

  it("blocks creation for a read-only collaborator", () => {
    const addTextNodeByLocation = vi.fn();
    const ensureLocalEditAllowed = vi.fn(() => false);
    const project = makeProject(addTextNodeByLocation, ensureLocalEditAllowed);
    new ControllerEntityCreateClass(project).mouseDoubleClick({ button: 0, clientX: 80, clientY: 60 } as MouseEvent);
    expect(ensureLocalEditAllowed).toHaveBeenCalled();
    expect(addTextNodeByLocation).not.toHaveBeenCalled();
  });

  it("allows creation for an editor", () => {
    const addTextNodeByLocation = vi.fn();
    const project = makeProject(addTextNodeByLocation, () => true);
    new ControllerEntityCreateClass(project).mouseDoubleClick({ button: 0, clientX: 80, clientY: 60 } as MouseEvent);
    expect(addTextNodeByLocation).toHaveBeenCalledOnce();
  });
});
