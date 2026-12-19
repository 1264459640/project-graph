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
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    compressImageToBlackAndWhite: false,
    compressImageToWebp: false,
    maxPastedImageSize: 1024,
    resizePastedImages: false,
    webpQuality: 0.8,
  },
}));
vi.mock("@/core/service/dataManageService/imageUtils", () => ({ applyBlackAndWhite: vi.fn() }));

import { clearAttachmentBitmapCache } from "@/core/service/dataManageService/attachmentBitmapCache";
import { ImageNode } from "./ImageNode";

describe("ImageNode cleanup", () => {
  beforeEach(() => {
    clearAttachmentBitmapCache();
    vi.restoreAllMocks();
  });

  it("shares cached bitmap across nodes and releases ownership on disposal", async () => {
    let resolveBitmap: ((bitmap: ImageBitmap) => void) | undefined;
    const bitmap = { close: vi.fn(), width: 20, height: 10 } as unknown as ImageBitmap;
    const createBitmap = vi.fn(
      () =>
        new Promise<ImageBitmap>((resolve) => {
          resolveBitmap = resolve;
        }),
    );
    vi.stubGlobal("createImageBitmap", createBitmap);
    const blob = new Blob(["image"]);
    const project = {
      addAttachment: vi.fn(),
      attachments: new Map([["image", blob]]),
    };
    const first = new ImageNode(project as never, { attachmentId: "image" });
    const second = new ImageNode(project as never, { attachmentId: "image" });
    expect(createBitmap).toHaveBeenCalledOnce();
    resolveBitmap?.(bitmap);
    await vi.waitFor(() => expect(first.state).toBe("success"));
    await vi.waitFor(() => expect(second.state).toBe("success"));
    expect(first.bitmap).toBe(bitmap);
    expect(second.bitmap).toBe(bitmap);
    expect(bitmap.close).not.toHaveBeenCalled();

    await first.dispose();
    expect(bitmap.close).not.toHaveBeenCalled();
    await second.dispose();
    expect(bitmap.close).not.toHaveBeenCalled();
    clearAttachmentBitmapCache();
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it("releases an in-flight bitmap lease when disposal has started", async () => {
    let resolveBitmap: ((bitmap: ImageBitmap) => void) | undefined;
    const bitmap = { close: vi.fn(), width: 20, height: 10 } as unknown as ImageBitmap;
    const createBitmap = vi.fn(
      () =>
        new Promise<ImageBitmap>((resolve) => {
          resolveBitmap = resolve;
        }),
    );
    vi.stubGlobal("createImageBitmap", createBitmap);
    const project = {
      addAttachment: vi.fn(),
      attachments: new Map([["image", new Blob(["image"])]]),
    };
    const node = new ImageNode(project as never, { attachmentId: "image" });
    const disposal = node.dispose();
    resolveBitmap?.(bitmap);
    await disposal;

    expect(node.bitmap).toBeUndefined();
    clearAttachmentBitmapCache();
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it("reports bitmap loading failure to the DOM and preserves it for cleanup", async () => {
    const failure = new Error("bitmap decode failed");
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => Promise.reject(failure)),
    );
    const project = {
      addAttachment: vi.fn(),
      attachments: new Map([["image", new Blob(["image"])]]),
    };
    const onError = vi.fn((event: ErrorEvent) => event.preventDefault());
    window.addEventListener("error", onError);
    const node = new ImageNode(project as never, { attachmentId: "image" });

    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(onError.mock.calls[0][0].error).toBe(failure);
    await expect(node.dispose()).rejects.toEqual(
      expect.objectContaining({ errors: [failure], message: "ImageNode cleanup failed" }),
    );

    window.removeEventListener("error", onError);
  });
});
