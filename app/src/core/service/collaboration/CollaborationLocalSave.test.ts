// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { URI } from "vscode-uri";

const collabApi = vi.hoisted(() => ({
  createCollabEditRequest: vi.fn(),
  createCollabRoom: vi.fn(),
  downloadCollabAttachment: vi.fn(),
  getCollabUploadProgress: vi.fn(),
  joinCollabRoom: vi.fn(),
  listCollabAttachments: vi.fn(),
  reconcileCollabRoom: vi.fn(),
  resolveCollabConflicts: vi.fn(),
  resolveCollabEditRequest: vi.fn(),
  setCollabMemberRole: vi.fn(),
  updateCollabRoom: vi.fn(),
  uploadCollabAttachment: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => true), isTauri: vi.fn(() => false) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    aiApiBaseUrl: "",
    aiApiKey: "",
    aiModel: "",
    isEnableEntityCollision: false,
    isEnableSectionCollision: false,
    maxPastedImageSize: 0,
    compressImageToBlackAndWhite: false,
    compressImageToWebp: false,
    resizePastedImages: false,
    webpQuality: 0.8,
  },
}));
vi.mock("@/core/service/dataManageService/imageUtils", () => ({
  applyBlackAndWhite: vi.fn(),
  blobToCompressedDataUrl: async () => "",
  prepareImageBlobForImport: async () => ({ blob: new Blob(), width: 1, height: 1 }),
}));
vi.mock("@/core/service/dataManageService/imageNodeFactory", () => ({
  calculateImageDisplaySize: () => ({ width: 1, height: 1, scale: 1 }),
  createImageNodeFromBlob: async () => ({ node: {}, width: 1, height: 1 }),
}));
vi.mock("@/core/service/dataManageService/aiEngine/imageNodeFinder", () => ({
  findFirstImageInChildren: () => undefined,
}));
vi.mock("@/core/service/dataManageService/aiEngine/OpenverseImageSearch", () => ({
  findDownloadableOpenverseImage: vi.fn(),
}));
vi.mock("@/core/service/dataManageService/aiEngine/AIProjectReferenceStore", () => ({
  AIProjectReferenceStore: { load: vi.fn(async () => null), save: vi.fn(async () => undefined) },
}));
vi.mock("@/core/stage/ProjectUpgrader", () => ({ ProjectUpgrader: class ProjectUpgrader {} }));
vi.mock("@/core/service/UserState", () => ({
  UserState: {
    getSession: vi.fn(async () => ({
      token: "test-token",
      user: { id: "user-1", name: "测试用户", email: "test@example.com" },
    })),
    getServerConfig: vi.fn(async () => ({ apiBaseUrl: "http://127.0.0.1:3100", collabBaseUrl: "" })),
  },
}));
vi.mock("./CollabApi", () => collabApi);
vi.mock("./CollabCheckpointStore", () => ({
  CollabCheckpointStore: {
    load: vi.fn(async () => null),
    save: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  },
}));
vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
  },
}));

import { Decoder } from "@msgpack/msgpack";
import { deserialize, serialize } from "@graphif/serializer";
import { URI as Uri } from "vscode-uri";
import { Project } from "@/core/Project";
import { parseProjectFile } from "@/core/ProjectFile";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { SvgNode } from "@/core/stage/stageObject/entity/SvgNode";
import { CollaborationService } from "./CollaborationService";
import type { JoinRoomResponse } from "./CollabProtocol";
import { stageArrayToMap } from "./stageMap";

class FakeImage {
  onload: (() => void) | null = null;
  naturalWidth = 20;
  naturalHeight = 10;
  src = "";
}

class CapturingFileSystemProvider {
  constructor(private readonly project: { writes?: Uint8Array[] }) {}
  async read() {
    return new Uint8Array();
  }
  async readDir() {
    return [];
  }
  async write(_uri: URI, content: Uint8Array) {
    (this.project.writes ??= []).push(content);
  }
  async remove() {}
  async exists() {
    return true;
  }
  async mkdir() {}
  async rename() {}
}

describe("collaboration local save attachment roundtrip", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.stubGlobal("Image", FakeImage);
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:test-attachment"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
  });

  it("keeps downloaded attachments and local nodes when saving during join and leaving immediately", async () => {
    const imageId = "image-1";
    const svgId = "svg-1";
    const imageBlob = new Blob(["image-bytes"], { type: "image/png" });
    const svgBlob = new Blob(['<svg fill="#000000"></svg>'], { type: "image/svg+xml" });

    const project = new Project(Uri.file("/workspace/collab-canvas.prg")) as Project & { writes: Uint8Array[] };
    (project as unknown as { writes: Uint8Array[] }).writes = [];
    project.registerFileSystemProvider("file", CapturingFileSystemProvider);
    const noopElement = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    Object.assign(project, {
      canvas: { element: noopElement },
      stageManager: {
        getSelectedStageObjectsRaw: () => [],
        updateReferences: vi.fn(),
      },
      loop: vi.fn(),
    });

    project.addAttachment(imageBlob, imageId);
    project.addAttachment(svgBlob, svgId);
    const imageNode = new ImageNode(project, { uuid: "11111111-1111-4111-8111-111111111111", attachmentId: imageId });
    const svgNode = new SvgNode(project, { uuid: "22222222-2222-4222-8222-222222222222", attachmentId: svgId });
    const serverStage = stageArrayToMap(serialize([imageNode, svgNode]) as unknown[]);

    project.stage = [];
    project.attachments.clear();

    const pendingDownloads = new Map<string, (blob: Blob) => void>();
    collabApi.listCollabAttachments.mockResolvedValue([
      { attachmentId: imageId, contentType: imageBlob.type },
      { attachmentId: svgId, contentType: svgBlob.type },
    ]);
    collabApi.downloadCollabAttachment.mockImplementation(
      (_token: string, _roomId: string, attachmentId: string) =>
        new Promise<Blob>((resolve) => {
          pendingDownloads.set(attachmentId, resolve);
        }),
    );
    collabApi.uploadCollabAttachment.mockResolvedValue(undefined);

    const service = new CollaborationService(project);
    Object.assign(project, { collaboration: service });
    vi.spyOn(
      CollaborationService.prototype as unknown as {
        connectWs: (token: string, roomId: string) => Promise<void>;
      },
      "connectWs",
    ).mockResolvedValue();

    const joined = {
      roomId: "room-1",
      roomCode: "room-1",
      inviteCode: "invite-1",
      version: 1,
      stage: serverStage,
      tags: [],
      references: { sections: {}, files: [] },
      members: [{ userId: "user-1", role: "owner", name: "测试用户", email: "test@example.com" }],
      title: "协作画布",
      description: "",
      listed: false,
      inviteRequired: false,
      requiresPassword: false,
      defaultRole: "viewer",
      editPolicy: "open",
      editRequests: [],
      ownerId: "user-1",
      createdAt: 1,
      updatedAt: 1,
      you: { userId: "user-1", role: "owner", name: "测试用户", email: "test@example.com" },
    } as unknown as JoinRoomResponse;

    const joinPromise = service.joinPreparedRoom(joined);
    await vi.waitFor(() => expect(pendingDownloads.size).toBe(2));

    (service as unknown as { scheduleLocalSave: () => void }).scheduleLocalSave();
    await new Promise((resolve) => setTimeout(resolve, 1600));
    expect((project as unknown as { writes: Uint8Array[] }).writes).toHaveLength(0);

    pendingDownloads.get(imageId)!(imageBlob);
    pendingDownloads.get(svgId)!(svgBlob);
    await joinPromise;
    project.addAttachment(new Blob(["late-bytes"], { type: "text/plain" }), "late-1");
    await service.leave();

    const writes = (project as unknown as { writes: Uint8Array[] }).writes;
    expect(writes.length).toBeGreaterThan(0);
    const attachments = new Map<string, Blob>();
    const parsed = await parseProjectFile(writes.at(-1)!, new Decoder(), attachments);

    expect([...attachments.keys()].sort()).toEqual([imageId, "late-1", svgId]);
    expect(await attachments.get(imageId)!.text()).toBe("image-bytes");
    expect(await attachments.get(svgId)!.text()).toBe('<svg fill="#000000"></svg>');
    expect(await attachments.get("late-1")!.text()).toBe("late-bytes");
    expect(parsed.serializedStageObjects).toHaveLength(2);

    const restored = deserialize(structuredClone(parsed.serializedStageObjects), project) as Array<{
      constructor: unknown;
      attachmentId?: string;
    }>;
    expect(restored.map((object) => object.constructor)).toEqual([ImageNode, SvgNode]);
    expect(restored.map((object) => object.attachmentId)).toEqual([imageId, svgId]);
  });

  it("waits for pending attachment downloads before saving local content", async () => {
    const project = new Project(Uri.file("/workspace/collab-canvas.prg")) as Project & { writes: Uint8Array[] };
    (project as unknown as { writes: Uint8Array[] }).writes = [];
    project.registerFileSystemProvider("file", CapturingFileSystemProvider);
    const noopElement = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    Object.assign(project, {
      canvas: { element: noopElement },
      stageManager: {
        getSelectedStageObjectsRaw: () => [],
        updateReferences: vi.fn(),
      },
      loop: vi.fn(),
    });

    const service = new CollaborationService(project);
    Object.assign(project, { collaboration: service });
    Object.assign(service, { roomId: "room-1", sessionToken: "test-token", deferLocalSaveForAttachments: true });

    let resolveDownload!: (blob: Blob) => void;
    collabApi.downloadCollabAttachment.mockImplementationOnce(
      () =>
        new Promise<Blob>((resolve) => {
          resolveDownload = resolve;
        }),
    );

    const downloadPromise = (
      service as unknown as { downloadAttachments: (ids: Iterable<string>) => Promise<void> }
    ).downloadAttachments(["race-image"]);
    await vi.waitFor(() => expect(resolveDownload).toBeDefined());

    const savePromise = project.save({ includeThumbnail: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((project as unknown as { writes: Uint8Array[] }).writes).toHaveLength(0);

    resolveDownload(new Blob(["late-image"], { type: "image/png" }));
    await downloadPromise;
    await savePromise;

    const writes = (project as unknown as { writes: Uint8Array[] }).writes;
    expect(writes).toHaveLength(1);
    const attachments = new Map<string, Blob>();
    await parseProjectFile(writes[0]!, new Decoder(), attachments);
    expect([...attachments.keys()]).toEqual(["race-image"]);
    expect(await attachments.get("race-image")!.text()).toBe("late-image");
  });

  it("saves downloaded attachments before reconnecting a bound room finishes", async () => {
    const imageId = "reconnect-image";
    const imageBlob = new Blob(["reconnect-bytes"], { type: "image/png" });
    const project = new Project(Uri.file("/workspace/collab-canvas.prg")) as Project & { writes: Uint8Array[] };
    (project as unknown as { writes: Uint8Array[] }).writes = [];
    project.registerFileSystemProvider("file", CapturingFileSystemProvider);
    const noopElement = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    Object.assign(project, {
      canvas: { element: noopElement },
      stageManager: {
        getSelectedStageObjectsRaw: () => [],
        updateReferences: vi.fn(),
      },
      loop: vi.fn(),
    });
    project.metadata = {
      version: "2.7.0",
      collab: { roomId: "room-1", roomCode: "room-1", boundAt: 1 },
    };

    const service = new CollaborationService(project);
    Object.assign(project, { collaboration: service });
    vi.spyOn(
      CollaborationService.prototype as unknown as {
        connectWs: (token: string, roomId: string) => Promise<void>;
      },
      "connectWs",
    ).mockResolvedValue();

    const imageNode = new ImageNode(project, {
      uuid: "33333333-3333-4333-8333-333333333333",
      attachmentId: imageId,
    });
    project.stage = [];
    project.attachments.clear();
    const serverStage = stageArrayToMap(serialize([imageNode]) as unknown[]);

    const joined = {
      roomId: "room-1",
      roomCode: "room-1",
      inviteCode: "invite-1",
      version: 1,
      stage: serverStage,
      tags: [],
      references: { sections: {}, files: [] },
      members: [{ userId: "user-1", role: "owner", name: "测试用户", email: "test@example.com" }],
      title: "协作画布",
      description: "",
      listed: false,
      inviteRequired: false,
      requiresPassword: false,
      defaultRole: "viewer",
      editPolicy: "open",
      editRequests: [],
      ownerId: "user-1",
      createdAt: 1,
      updatedAt: 1,
      you: { userId: "user-1", role: "owner", name: "测试用户", email: "test@example.com" },
    } as unknown as JoinRoomResponse;
    collabApi.joinCollabRoom.mockResolvedValue(joined);
    collabApi.listCollabAttachments.mockResolvedValue([{ attachmentId: imageId, contentType: imageBlob.type }]);
    collabApi.downloadCollabAttachment.mockResolvedValue(imageBlob);
    collabApi.uploadCollabAttachment.mockResolvedValue(undefined);

    await service.reconnectBoundRoom();

    const writes = (project as unknown as { writes: Uint8Array[] }).writes;
    expect(writes).toHaveLength(1);
    const attachments = new Map<string, Blob>();
    await parseProjectFile(writes[0]!, new Decoder(), attachments);
    expect([...attachments.keys()]).toEqual([imageId]);
    expect(await attachments.get(imageId)!.text()).toBe("reconnect-bytes");
  });
});
