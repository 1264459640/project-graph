// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/core/Project", () => ({ Project: class Project {} }));
vi.mock("@/core/stage/stageObject/abstract/ConnectableEntity", () => ({
  ConnectableEntity: class ConnectableEntity {
    details = [];
    parentSection = null;
    updateFatherSectionByMove() {}
  },
}));

import { Vector } from "@graphif/data-structures";
import { SvgNode } from "./SvgNode";

class FakeImage {
  onload: (() => void) | null = null;
  naturalWidth = 120;
  naturalHeight = 80;
  src = "";
}

describe("SvgNode attachment loading", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal("Image", FakeImage);
  });

  it("loads an attachment that arrives after the node was created and updates its size", () => {
    let seq = 0;
    const createObjectURL = vi.fn(() => `blob:svg-${++seq}`);
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL } as unknown as typeof URL);
    const attachments = new Map<string, Blob>();
    const loop = vi.fn();
    const project = { attachments, loop };
    const node = new SvgNode(project as never, { attachmentId: "svg-1", scale: 2 });
    expect(createObjectURL).not.toHaveBeenCalled();

    attachments.set("svg-1", new Blob(["<svg/>"], { type: "image/svg+xml" }));
    node.ensureLoaded();
    expect(node.image.src).toBe("blob:svg-1");
    expect(createObjectURL).toHaveBeenCalledOnce();

    node.ensureLoaded();
    expect(createObjectURL).toHaveBeenCalledOnce();

    node.image.onload?.(new Event("load"));
    expect(node.originalSize).toEqual(new Vector(120, 80));
    expect(node.collisionBox.getRectangle().size).toEqual(new Vector(240, 160));
    expect(loop).toHaveBeenCalledOnce();

    node.dispose();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:svg-1");
    node.ensureLoaded();
    expect(createObjectURL).toHaveBeenCalledOnce();
  });
});
