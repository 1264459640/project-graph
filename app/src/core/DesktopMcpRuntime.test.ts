// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type BridgeListener = (event: { payload: any }) => Promise<void> | void;

const mocks = vi.hoisted(() => {
  let nextProjectId = 1;
  let nextObjectId = 1;
  const state: { listener?: BridgeListener } = {};
  const toast: any = vi.fn();
  toast.error = vi.fn();
  toast.success = vi.fn();
  toast.warning = vi.fn();
  toast.info = vi.fn();
  toast.promise = vi.fn();

  const ProjectState = {
    Saved: 0,
    Stashed: 1,
    Unsaved: 2,
  } as const;

  class Project {
    id = `project-${nextProjectId++}`;
    layout = "docked";
    zIndex = 0;
    closing = false;
    projectState: number = ProjectState.Unsaved;
    stage: any[] = [];
    running = false;

    constructor(public uri: any) {}

    get title() {
      if (!this.uri) return "";
      if (this.uri.scheme === "draft") return `临时草稿 (${this.uri.path})`;
      if (this.uri.scheme === "file") return String(this.uri.path).split("/").pop() ?? "";
      return this.uri.toString();
    }

    async save() {
      this.projectState = ProjectState.Saved;
    }

    async dispose() {
      this.closing = true;
    }

    loop() {
      this.running = true;
    }

    pause() {
      this.running = false;
    }

    get isRunning() {
      return this.running;
    }
  }

  class StageObject {
    uuid = `stage-object-${nextObjectId++}`;
    isSelected = false;
    parentSection: any = null;
  }

  class Entity extends StageObject {}

  class Association extends StageObject {
    associationList: any[] = [];
  }

  class ConnectableEntity extends Entity {}

  class TextNode extends ConnectableEntity {
    text = "";
    sizeAdjust = "auto";

    rename(text: string) {
      this.text = text;
    }
  }

  class Section extends ConnectableEntity {
    text = "section";
    children: any[] = [];

    rename(text: string) {
      this.text = text;
    }
  }

  class ImageNode extends ConnectableEntity {
    attachmentId = "";
    isBackground = false;
  }

  class Edge extends Association {
    text = "";

    get source() {
      return this.associationList[0];
    }

    set source(value) {
      this.associationList[0] = value;
    }

    get target() {
      return this.associationList[1];
    }

    set target(value) {
      this.associationList[1] = value;
    }
  }

  class LineEdge extends Edge {
    sourceRectangleRate: any;
    targetRectangleRate: any;
  }

  class MultiTargetUndirectedEdge extends Association {
    static createFromSomeEntity = vi.fn();
  }

  class CollisionBox {}

  return {
    state,
    toast,
    ProjectState,
    Project,
    StageObject,
    Entity,
    Association,
    ConnectableEntity,
    TextNode,
    Section,
    ImageNode,
    Edge,
    LineEdge,
    MultiTargetUndirectedEdge,
    CollisionBox,
    isTauri: vi.fn(() => false),
    invoke: vi.fn(async (command: string, payload?: any): Promise<any> => {
      void command;
      void payload;
      return true;
    }),
    listen: vi.fn(async (event: string, listener: BridgeListener) => {
      void event;
      state.listener = listener;
      return vi.fn();
    }),
    generateFromActiveProject: vi.fn(),
    loadReferences: vi.fn(async (project: any) => {
      void project;
      return null;
    }),
    saveReferences: vi.fn(async (project: any, snapshot: any) => {
      void project;
      void snapshot;
    }),
    onOpenFile: vi.fn(),
    dialogButtons: vi.fn(),
    settings: {
      lineStyle: "bezier",
      defaultEdgeLineType: "solid",
      defaultEdgeArrowType: "default",
      aiDesktopMcpEnabled: true,
    },
    parseAIRequestHeaders: vi.fn(() => ({})),
    resolveHttpRequestBody: vi.fn(async (body: any) => body),
    findFirstImageInChildren: vi.fn(() => undefined),
    findDownloadableOpenverseImage: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: mocks.isTauri,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));
vi.mock("sonner", () => ({
  toast: mocks.toast,
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: { buttons: mocks.dialogButtons },
}));
vi.mock("@/core/Project", () => ({
  Project: mocks.Project,
  ProjectState: mocks.ProjectState,
}));
vi.mock("@/core/Tab", () => ({
  Tab: class Tab {},
  ComponentTab: class ComponentTab {},
  isResourceTab: (tab: any) => "uri" in tab,
}));
vi.mock("@/core/service/GlobalMenu", () => ({
  onOpenFile: mocks.onOpenFile,
}));
vi.mock("@/core/service/Settings", () => ({
  Settings: mocks.settings,
}));
vi.mock("@/core/service/dataGenerateService/generateScreenshot", () => ({
  GenerateScreenshot: {
    generateFromActiveProject: mocks.generateFromActiveProject,
  },
}));
vi.mock("@/core/service/dataManageService/aiEngine/AIProjectReferenceStore", () => ({
  AIProjectReferenceStore: {
    load: mocks.loadReferences,
    save: mocks.saveReferences,
  },
}));
vi.mock("@/core/service/dataManageService/aiEngine/imageNodeFinder", () => ({
  findFirstImageInChildren: mocks.findFirstImageInChildren,
}));
vi.mock("@/core/service/dataManageService/aiEngine/OpenverseImageSearch", () => ({
  findDownloadableOpenverseImage: mocks.findDownloadableOpenverseImage,
}));
vi.mock("@/core/service/dataManageService/aiEngine/AIRequestHeaders", () => ({
  parseAIRequestHeaders: mocks.parseAIRequestHeaders,
}));
vi.mock("@/core/service/dataManageService/aiEngine/AIHttpBody", () => ({
  resolveHttpRequestBody: mocks.resolveHttpRequestBody,
}));
vi.mock("@/core/stage/stageObject/abstract/Association", () => ({
  Association: mocks.Association,
}));
vi.mock("@/core/stage/stageObject/abstract/ConnectableEntity", () => ({
  ConnectableEntity: mocks.ConnectableEntity,
}));
vi.mock("@/core/stage/stageObject/abstract/StageEntity", () => ({
  Entity: mocks.Entity,
}));
vi.mock("@/core/stage/stageObject/association/Edge", () => ({
  Edge: mocks.Edge,
}));
vi.mock("@/core/stage/stageObject/association/LineEdge", () => ({
  LineEdge: mocks.LineEdge,
}));
vi.mock("@/core/stage/stageObject/association/MutiTargetUndirectedEdge", () => ({
  MultiTargetUndirectedEdge: mocks.MultiTargetUndirectedEdge,
}));
vi.mock("@/core/stage/stageObject/entity/TextNode", () => ({
  TextNode: mocks.TextNode,
}));
vi.mock("@/core/stage/stageObject/entity/Section", () => ({
  Section: mocks.Section,
}));
vi.mock("@/core/stage/stageObject/entity/ImageNode", () => ({
  ImageNode: mocks.ImageNode,
}));
vi.mock("@/core/stage/stageObject/collisionBox/collisionBox", () => ({
  CollisionBox: mocks.CollisionBox,
}));

import { AIObjectReferenceRegistry } from "@/core/service/dataManageService/aiEngine/AIObjectReferenceRegistry";
import { activeResourceTabAtom, activeTabAtom, store, tabsAtom } from "@/state";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { URI } from "vscode-uri";
import {
  desktopMcpRuntimeTestApi,
  ensureDesktopMcpRuntimeListener,
  getDesktopMcpStatus,
  getDesktopMcpStatusErrorKey,
} from "./DesktopMcpRuntime";
import { TabWorkspace } from "./TabWorkspace";

type Snapshot = {
  stage: any[];
  boxes: Map<any, Rectangle>;
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function createBox(x: number, y: number, width: number, height: number) {
  let rectangle = new Rectangle(new Vector(x, y), new Vector(width, height));
  return {
    getRectangle: () => rectangle,
    updateShapeList: (shapes: Rectangle[]) => {
      rectangle = shapes[0]!;
    },
  };
}

function pngBytes(width = 320, height = 240) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function pngBlob(width = 320, height = 240) {
  return new Blob([pngBytes(width, height)], { type: "image/png" });
}

function captureSnapshot(project: any): Snapshot {
  const boxes = new Map<any, Rectangle>();
  for (const object of project.stage) {
    if (object.collisionBox?.getRectangle) {
      boxes.set(object, object.collisionBox.getRectangle().clone());
    }
  }
  return { stage: [...project.stage], boxes };
}

function createFixture(uri: string, initialStage: any[] = []) {
  const project: any = new mocks.Project(URI.parse(uri));
  project.stage = [...initialStage];
  const initialSnapshot = captureSnapshot(project);
  const historyEntries: Snapshot[] = [];
  let historyIndex = -1;
  const restoreSnapshot = (snapshot: Snapshot) => {
    project.stage = [...snapshot.stage];
    for (const [object, rectangle] of snapshot.boxes) {
      object.collisionBox.updateShapeList([rectangle.clone()]);
    }
  };
  const historyManager = {
    recordStep: vi.fn(() => {
      historyEntries.splice(historyIndex + 1);
      historyEntries.push(captureSnapshot(project));
      historyIndex = historyEntries.length - 1;
      project.projectState = mocks.ProjectState.Unsaved;
    }),
    undo: vi.fn(() => {
      if (historyIndex < 0) return;
      historyIndex--;
      restoreSnapshot(historyIndex >= 0 ? historyEntries[historyIndex]! : initialSnapshot);
    }),
    redo: vi.fn(() => {
      if (historyIndex >= historyEntries.length - 1) return;
      historyIndex++;
      restoreSnapshot(historyEntries[historyIndex]!);
    }),
  };

  const stageManager = {
    get: (uuid: string) => project.stage.find((object: any) => object.uuid === uuid),
    getEntities: () => project.stage.filter((object: any) => object instanceof mocks.Entity),
    getAssociations: () => project.stage.filter((object: any) => object instanceof mocks.Association),
    getSelectedStageObjects: () => project.stage.filter((object: any) => object.isSelected),
    getSelectedEntities: () => stageManager.getEntities().filter((object: any) => object.isSelected),
    getSelectedAssociations: () => stageManager.getAssociations().filter((object: any) => object.isSelected),
    selectAll: () => {
      for (const object of project.stage) object.isSelected = true;
    },
    clearSelectAll: () => {
      for (const object of project.stage) object.isSelected = false;
    },
    getBoundingRectangle: () => {
      const rectangles = project.stage
        .filter((object: any) => object.collisionBox?.getRectangle)
        .map((object: any) => object.collisionBox.getRectangle());
      if (rectangles.length === 0) {
        return new Rectangle(new Vector(0, 0), new Vector(0, 0));
      }
      return Rectangle.getBoundingRectangle(rectangles);
    },
    add: (object: any) => {
      project.stage.push(object);
    },
    delete: (object: any) => {
      const index = project.stage.indexOf(object);
      if (index >= 0) project.stage.splice(index, 1);
    },
    deleteEntities: (entities: any[]) => {
      const deleted = new Set(entities);
      project.stage = project.stage.filter(
        (object: any) =>
          !deleted.has(object) &&
          !(object instanceof mocks.Association && object.associationList.some((entry: any) => deleted.has(entry))),
      );
      historyManager.recordStep();
    },
    isEntityExists: (uuid: string) => stageManager.getEntities().some((entity: any) => entity.uuid === uuid),
    getConnectableEntityByUUID: (uuid: string) => {
      const object = stageManager.get(uuid);
      return object instanceof mocks.ConnectableEntity ? object : undefined;
    },
  };
  project.stageManager = stageManager;

  const references = new AIObjectReferenceRegistry(project);
  project.aiEngine = {
    prepareProjectReferences: vi.fn(async () => references),
  };
  project.historyManager = historyManager;

  const camera: any = {
    location: new Vector(100, 200),
    currentScale: 1,
    targetScale: 1,
  };
  camera.reset = vi.fn(() => {
    camera.location = new Vector(0, 0);
    camera.currentScale = 1;
    camera.targetScale = 1;
  });
  camera.resetByRectangle = vi.fn((rectangle: Rectangle) => {
    camera.location = rectangle.center.clone();
    camera.currentScale = 0.5;
    camera.targetScale = 0.5;
  });
  project.camera = camera;
  project.renderer = {
    w: 1200,
    h: 800,
    getCoverWorldRectangle: vi.fn(() => new Rectangle(new Vector(-50, -60), new Vector(1200, 800))),
  };
  project.sectionMethods = {
    isObjectBeLockedBySection: vi.fn((object: any) => Boolean(object.lockedBySection)),
    shallowerNotSectionEntities: vi.fn((entities: any[]) =>
      entities.filter((entity) => !(entity instanceof mocks.Section)),
    ),
  };
  project.entityMoveManager = {
    moveEntityUtils: vi.fn((entity: any, delta: Vector) => {
      const rectangle = entity.collisionBox.getRectangle();
      entity.collisionBox.updateShapeList([
        new Rectangle(rectangle.location.clone().add(delta), rectangle.size.clone()),
      ]);
    }),
  };
  const deleteEdge = vi.fn((edge: any) => {
    const index = project.stage.indexOf(edge);
    if (index < 0) return false;
    project.stage.splice(index, 1);
    return true;
  });
  project.deleteManager = {
    deleteEdge,
    deleteMultiTargetUndirectedEdge: deleteEdge,
  };
  project.nodeConnector = {
    reverseEdges: vi.fn((edges: any[]) => {
      for (const edge of edges) {
        edge.associationList.reverse();
        const sourceRate = edge.sourceRectangleRate;
        edge.sourceRectangleRate = edge.targetRectangleRate;
        edge.targetRectangleRate = sourceRate;
      }
    }),
  };
  project.sectionPackManager = {
    packEntityToSection: vi.fn(async (entities: any[]) => {
      const section: any = new mocks.Section();
      section.uuid = `section-${project.id}-${project.stage.length}`;
      section.text = "automatic";
      section.children = [...entities];
      project.stage.push(section);
      return section;
    }),
  };
  project.stageExport = {
    getTabStringByTextNode: vi.fn((node: any) => `indent:${node.text}`),
    getMarkdownStringByTextNode: vi.fn((node: any) => `markdown:${node.text}`),
  };
  project.stageExportSvg = {
    dumpStageToSVGString: vi.fn(() => '<svg data-scope="all"></svg>'),
    dumpSelectedToSVGString: vi.fn(() => '<svg data-scope="selection"></svg>'),
  };
  project.graphMethods = {
    validateTreeStructure: vi.fn(() => ({ isValid: true, issues: [] })),
  };

  return {
    project,
    references,
    historyManager,
    stageManager,
    camera,
    entityMoveManager: project.entityMoveManager,
    deleteEdge,
  };
}

let fixtureId = 1;

function makeNode(text: string, x: number, y: number, options: Record<string, any> = {}) {
  const node: any = new mocks.TextNode();
  node.uuid = options.uuid ?? `node-${fixtureId++}`;
  node.text = text;
  node.collisionBox = createBox(x, y, options.width ?? 100, options.height ?? 50);
  node.isSelected = options.selected ?? false;
  node.parentSection = null;
  node.lockedBySection = false;
  node.rename = vi.fn((nextText: string) => {
    node.text = nextText;
  });
  return node;
}

function makeEdge(kind: "line" | "multi", associationList: any[]) {
  const edge: any = kind === "line" ? new mocks.LineEdge() : new mocks.MultiTargetUndirectedEdge();
  edge.uuid = `edge-${fixtureId++}`;
  edge.associationList = associationList;
  edge.lockedBySection = false;
  if (kind === "line") {
    edge.sourceRectangleRate = new Vector(0.1, 0.2);
    edge.targetRectangleRate = new Vector(0.8, 0.9);
  }
  return edge;
}

function activate(projects: any[], active: any = projects[0]) {
  store.set(tabsAtom, projects);
  store.set(activeTabAtom, active);
  store.set(activeResourceTabAtom, active);
}

async function callTool(name: string, input: Record<string, any> = {}, signal?: AbortSignal) {
  return desktopMcpRuntimeTestApi.executeToolCall(name, input, signal) as Promise<any>;
}

function findBridgeResponse(requestId: string) {
  const call = [...mocks.invoke.mock.calls]
    .reverse()
    .find(([command, payload]) => command === "respond_desktop_mcp_request" && payload?.requestId === requestId);
  if (!call) throw new Error(`Missing bridge response for ${requestId}`);
  return call[1].response;
}

beforeEach(() => {
  fixtureId = 1;
  store.set(tabsAtom, []);
  store.set(activeTabAtom, undefined);
  store.set(activeResourceTabAtom, undefined);
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(true);
  mocks.isTauri.mockReturnValue(false);
  mocks.listen.mockClear();
  mocks.generateFromActiveProject.mockReset();
  mocks.loadReferences.mockReset();
  mocks.loadReferences.mockResolvedValue(null);
  mocks.saveReferences.mockReset();
  mocks.saveReferences.mockResolvedValue(undefined);
  mocks.onOpenFile.mockReset();
  mocks.dialogButtons.mockReset();
  mocks.toast.mockClear();
  mocks.toast.error.mockClear();
  mocks.toast.success.mockClear();
  mocks.toast.warning.mockClear();
  mocks.toast.promise.mockClear();
  vi.spyOn(TabWorkspace, "close").mockImplementation(async (id) => {
    const tab = store.get(tabsAtom).find((candidate) => candidate.id === id) as any;
    if (!tab) return;
    tab.closing = true;
    const remaining = store.get(tabsAtom).filter((candidate) => candidate !== tab);
    store.set(tabsAtom, remaining);
    if (store.get(activeTabAtom) === tab) {
      store.set(activeTabAtom, remaining[0]);
      store.set(activeResourceTabAtom, remaining[0] as any);
    }
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DesktopMcpRuntime", () => {
  it("maps structured desktop MCP status errors to localized message keys", () => {
    expect(getDesktopMcpStatusErrorKey(undefined)).toBeUndefined();
    expect(getDesktopMcpStatusErrorKey({ running: false, url: "", error: null })).toBeUndefined();
    expect(
      getDesktopMcpStatusErrorKey({
        running: false,
        url: "",
        error: "address already in use",
        errorCode: "PORT_CONFLICT",
      }),
    ).toBe("errors.portConflict");
    expect(
      getDesktopMcpStatusErrorKey({
        running: false,
        url: "",
        error: "exited unexpectedly",
        errorCode: "SERVER_STOPPED",
      }),
    ).toBe("errors.serverStopped");
    expect(
      getDesktopMcpStatusErrorKey({
        running: false,
        url: "",
        error: "status is unavailable",
        errorCode: "STATUS_UNAVAILABLE",
      }),
    ).toBe("errors.statusUnavailable");
    expect(
      getDesktopMcpStatusErrorKey({
        running: false,
        url: "",
        error: "unknown backend failure",
      }),
    ).toBe("errors.unknown");
  });

  it("discovers no active project without creating one and rejects project-scoped tools", async () => {
    await expect(callTool("get_current_project")).resolves.toEqual({
      structured: { project: null },
    });
    await expect(callTool("list_open_projects")).resolves.toEqual({
      structured: { projects: [], activeProjectId: null },
    });
    await expect(callTool("get_viewport")).rejects.toMatchObject({ code: "NO_ACTIVE_PROJECT" });
    await expect(callTool("get_selected_refs")).rejects.toMatchObject({
      code: "NO_ACTIVE_PROJECT",
    });
    expect(store.get(tabsAtom)).toHaveLength(0);
  });

  it("lists and explicitly switches between file and draft projects by stable id", async () => {
    const file = createFixture("file:///D:/projects/alpha.prg").project;
    file.projectState = mocks.ProjectState.Saved;
    const draft = createFixture("draft:workspace-draft").project;
    activate([file, draft], file);

    const listed = await callTool("list_open_projects");
    expect(listed.structured).toEqual({
      activeProjectId: file.id,
      projects: [
        expect.objectContaining({
          id: file.id,
          kind: "file",
          projectState: "saved",
          isDirty: false,
          isActive: true,
          title: "alpha.prg",
        }),
        expect.objectContaining({
          id: draft.id,
          kind: "draft",
          projectState: "unsaved",
          isDirty: true,
          isActive: false,
          title: "临时草稿 (workspace-draft)",
        }),
      ],
    });

    const switched = await callTool("switch_project", { projectId: draft.id });
    expect(switched.structured.project).toMatchObject({
      id: draft.id,
      kind: "draft",
      isActive: true,
    });
    expect(store.get(activeTabAtom)).toBe(draft);
    expect(store.get(activeResourceTabAtom)).toBe(draft);
    await expect(callTool("get_current_project")).resolves.toMatchObject({
      structured: { project: { id: draft.id, title: "临时草稿 (workspace-draft)" } },
    });
    await expect(callTool("switch_project", { projectId: "missing-project" })).rejects.toMatchObject({
      code: "PROJECT_NOT_FOUND",
    });
  });

  it("reads and updates the active viewport through native camera operations", async () => {
    const node = makeNode("root", 10, 20);
    const fixture = createFixture("draft:viewport", [node]);
    activate([fixture.project]);
    const nodeRef = fixture.references.getOrCreateRef(node);
    fixture.references.restoreSnapshot({
      entries: [{ ref: nodeRef, uuid: node.uuid }],
      nextNodeRef: 2,
      nextEdgeRef: 1,
    });

    const viewport = await callTool("get_viewport");
    expect(viewport.structured).toEqual({
      projectId: fixture.project.id,
      viewport: {
        camera: { location: { x: 100, y: 200 }, scale: 1 },
        world: {
          left: -50,
          top: -60,
          right: 1150,
          bottom: 740,
          width: 1200,
          height: 800,
          center: { x: 550, y: 340 },
        },
        renderer: { width: 1200, height: 800 },
      },
    });

    await callTool("focus_objects", { refs: [nodeRef] });
    expect(fixture.camera.resetByRectangle).toHaveBeenCalledTimes(1);
    expect(fixture.camera.resetByRectangle.mock.calls[0]![0]).toMatchObject({
      left: 10,
      top: 20,
      width: 100,
      height: 50,
    });

    await callTool("zoom_to_fit");
    expect(fixture.camera.resetByRectangle).toHaveBeenCalledTimes(2);
    await callTool("reset_view");
    expect(fixture.camera.reset).toHaveBeenCalledTimes(1);

    fixture.project.stage = [];
    await callTool("zoom_to_fit");
    expect(fixture.camera.reset).toHaveBeenCalledTimes(2);
  });

  it("validates and applies node moves, section packing, and undirected edge creation", async () => {
    const first = makeNode("first", 10, 20);
    const second = makeNode("second", 200, 40);
    const fixture = createFixture("draft:editing", [first, second]);
    activate([fixture.project]);
    const firstRef = fixture.references.getOrCreateRef(first);
    const secondRef = fixture.references.getOrCreateRef(second);

    const moved = await callTool("move_nodes", {
      moves: [{ ref: firstRef, dx: 5, dy: -3 }],
    });
    expect(moved.structured).toEqual({
      projectId: fixture.project.id,
      moved: [{ ref: firstRef, x: 15, y: 17 }],
      movedCount: 1,
    });
    expect(fixture.historyManager.recordStep).toHaveBeenCalledTimes(1);

    second.lockedBySection = true;
    await expect(
      callTool("move_nodes", {
        moves: [
          { ref: firstRef, dx: 50, dy: 0 },
          { ref: secondRef, dx: 50, dy: 0 },
        ],
      }),
    ).rejects.toMatchObject({ code: "OBJECT_LOCKED" });
    expect(first.collisionBox.getRectangle().location.x).toBe(15);
    second.lockedBySection = false;

    const packed = await callTool("create_section", {
      refs: [firstRef, secondRef],
      title: "Grouped",
    });
    expect(packed.structured).toMatchObject({
      projectId: fixture.project.id,
      title: "Grouped",
      childRefs: [firstRef, secondRef],
    });
    expect(packed.structured.sectionRef).toMatch(/^n[1-9]\d*$/);
    expect(fixture.project.stage).toContainEqual(
      expect.objectContaining({ text: "Grouped", children: [first, second] }),
    );

    const createdEdge = makeEdge("multi", [first, second]);
    vi.spyOn(mocks.MultiTargetUndirectedEdge, "createFromSomeEntity").mockReturnValue(createdEdge);
    const created = await callTool("create_undirected_edge", {
      refs: [firstRef, secondRef],
    });
    expect(created.structured).toMatchObject({
      projectId: fixture.project.id,
      edgeRef: "e1",
      nodeRefs: [firstRef, secondRef],
    });
    expect(fixture.project.stage).toContain(createdEdge);
    expect(mocks.saveReferences).toHaveBeenCalled();
  });

  it("rejects locked targets for every custom mutation before changing state", async () => {
    const first = makeNode("first", 10, 20);
    const second = makeNode("second", 200, 40);
    const line = makeEdge("line", [first, second]);
    second.lockedBySection = true;
    line.lockedBySection = true;
    const fixture = createFixture("draft:locked-custom", [first, second, line]);
    activate([fixture.project]);
    const firstRef = fixture.references.getOrCreateRef(first);
    const secondRef = fixture.references.getOrCreateRef(second);
    const lineRef = fixture.references.getOrCreateRef(line);
    mocks.MultiTargetUndirectedEdge.createFromSomeEntity.mockClear();

    await expect(callTool("create_section", { refs: [firstRef, secondRef], title: "Grouped" })).rejects.toMatchObject({
      code: "OBJECT_LOCKED",
    });
    await expect(callTool("create_undirected_edge", { refs: [firstRef, secondRef] })).rejects.toMatchObject({
      code: "OBJECT_LOCKED",
    });
    await expect(callTool("reverse_edges", { refs: [lineRef] })).rejects.toMatchObject({
      code: "OBJECT_LOCKED",
    });
    await expect(callTool("layout_graph", { refs: [firstRef, secondRef] })).rejects.toMatchObject({
      code: "OBJECT_LOCKED",
    });
    await expect(callTool("toggle_checkmark", { ref: secondRef })).rejects.toMatchObject({
      code: "OBJECT_LOCKED",
    });

    expect(fixture.project.sectionPackManager.packEntityToSection).not.toHaveBeenCalled();
    expect(mocks.MultiTargetUndirectedEdge.createFromSomeEntity).not.toHaveBeenCalled();
    expect(fixture.project.nodeConnector.reverseEdges).not.toHaveBeenCalled();
    expect(second.rename).not.toHaveBeenCalled();
    expect(second.text).toBe("second");
    expect(line.source).toBe(first);
    expect(line.target).toBe(second);
    expect(fixture.historyManager.recordStep).not.toHaveBeenCalled();
  });

  it("rejects locked targets for every mutating built-in tool exposed through MCP", async () => {
    const locked = makeNode("locked", 0, 0, { selected: true });
    const other = makeNode("other", 200, 0);
    const line = makeEdge("line", [locked, other]);
    const image: any = new mocks.ImageNode();
    image.uuid = "locked-image";
    image.collisionBox = createBox(400, 0, 100, 100);
    image.lockedBySection = true;
    locked.lockedBySection = true;
    line.lockedBySection = true;
    const fixture = createFixture("draft:locked-builtins", [locked, other, line, image]);
    activate([fixture.project]);
    const lockedRef = fixture.references.getOrCreateRef(locked);
    const otherRef = fixture.references.getOrCreateRef(other);
    const lineRef = fixture.references.getOrCreateRef(line);
    const imageRef = fixture.references.getOrCreateRef(image);

    const calls: Array<[string, Record<string, any>]> = [
      ["delete_node", { ref: lockedRef }],
      ["delete_node", { ref: otherRef }],
      ["delete_nodes", { refs: [otherRef, lockedRef] }],
      ["delete_selected_nodes", {}],
      ["delete_all_nodes", {}],
      ["edit_text_node", { ref: lockedRef, data: { text: "changed" } }],
      ["edit_image_node", { ref: imageRef, data: { isBackground: true } }],
      ["auto_layout_dag", { refs: [otherRef, lockedRef] }],
      ["batch_change_color", { refs: [otherRef, lockedRef], color: [1, 2, 3, 1] }],
      ["change_edge_text", { edgeRef: lineRef, text: "changed" }],
      ["create_edges", { edges: [{ sourceRef: otherRef, targetRef: lockedRef, text: "new edge" }] }],
      ["expand_node_tree_from_node", { ref: lockedRef, text: "child" }],
      ["breadth_expand_node", { ref: lockedRef, texts: ["child"] }],
      ["depth_expand_node", { ref: lockedRef, texts: ["child"] }],
      ["sort_selected_nodes_by_y", { current_order: ["locked"], desired_order: ["locked"] }],
      ["sort_selected_nodes_by_x", { current_order: ["locked"], desired_order: ["locked"] }],
    ];

    for (const [name, input] of calls) {
      await expect(callTool(name, input)).rejects.toMatchObject({ code: "OBJECT_LOCKED" });
    }

    expect(fixture.project.stage).toEqual([locked, other, line, image]);
    expect(locked.text).toBe("locked");
    expect(line.text).toBe("");
    expect(fixture.historyManager.recordStep).not.toHaveBeenCalled();
  });

  it("rejects deleting an unlocked Section when its collapsed child is locked", async () => {
    const outer: any = new mocks.Section();
    outer.uuid = "outer-section";
    outer.collisionBox = createBox(0, 0, 300, 200);
    outer.isCollapsed = true;
    outer.lockedBySection = false;
    const inner: any = new mocks.Section();
    inner.uuid = "inner-section";
    inner.collisionBox = createBox(20, 20, 100, 80);
    inner.lockedBySection = true;
    inner.parentSection = outer;
    outer.children = [inner];
    const fixture = createFixture("draft:locked-section-child", [outer, inner]);
    activate([fixture.project]);
    const outerRef = fixture.references.getOrCreateRef(outer);
    const deleteEntities = vi.spyOn(fixture.project.stageManager, "deleteEntities");

    await expect(callTool("delete_node", { ref: outerRef })).rejects.toMatchObject({ code: "OBJECT_LOCKED" });
    await expect(callTool("delete_nodes", { refs: [outerRef] })).rejects.toMatchObject({ code: "OBJECT_LOCKED" });
    outer.isSelected = true;
    await expect(callTool("delete_selected_nodes", {})).rejects.toMatchObject({ code: "OBJECT_LOCKED" });

    expect(deleteEntities).not.toHaveBeenCalled();
    expect(fixture.historyManager.recordStep).not.toHaveBeenCalled();
  });

  it("reverses and deletes edges only after validating every target", async () => {
    const first = makeNode("first", 0, 0);
    const second = makeNode("second", 200, 0);
    const line = makeEdge("line", [first, second]);
    const multi = makeEdge("multi", [first, second]);
    const fixture = createFixture("draft:edges", [first, second, line, multi]);
    activate([fixture.project]);
    fixture.references.getOrCreateRef(first);
    fixture.references.getOrCreateRef(second);
    const lineRef = fixture.references.getOrCreateRef(line);
    const multiRef = fixture.references.getOrCreateRef(multi);

    const reversed = await callTool("reverse_edges", { refs: [lineRef] });
    expect(reversed.structured).toMatchObject({
      projectId: fixture.project.id,
      reversedRefs: [lineRef],
      reversedCount: 1,
    });
    expect(line.source).toBe(second);
    expect(line.target).toBe(first);
    expect(line.sourceRectangleRate).toEqual(new Vector(0.8, 0.9));
    await expect(callTool("reverse_edges", { refs: [multiRef] })).rejects.toMatchObject({
      code: "WRONG_EDGE_TYPE",
    });

    multi.lockedBySection = true;
    await expect(callTool("delete_edges", { refs: [lineRef, multiRef] })).rejects.toMatchObject({
      code: "OBJECT_LOCKED",
    });
    expect(fixture.project.stage).toContain(line);
    expect(fixture.deleteEdge).not.toHaveBeenCalled();

    multi.lockedBySection = false;
    const deleted = await callTool("delete_edges", { refs: [lineRef, multiRef] });
    expect(deleted.structured).toEqual({
      projectId: fixture.project.id,
      deletedRefs: [lineRef, multiRef],
      deletedCount: 2,
    });
    expect(fixture.project.stage).not.toContain(line);
    expect(fixture.project.stage).not.toContain(multi);
    expect(fixture.deleteEdge).toHaveBeenCalledTimes(2);
    expect(fixture.historyManager.recordStep).toHaveBeenCalledTimes(2);
  });

  it("rejects section-only packing without invoking the native packer or mutating history", async () => {
    const section: any = new mocks.Section();
    section.uuid = "section-only";
    section.collisionBox = createBox(0, 0, 100, 50);
    const fixture = createFixture("draft:section-only", [section]);
    activate([fixture.project]);
    const sectionRef = fixture.references.getOrCreateRef(section);

    await expect(callTool("create_section", { refs: [sectionRef] })).rejects.toMatchObject({
      code: "NO_SECTION_CHILDREN",
    });
    expect(fixture.project.sectionPackManager.packEntityToSection).not.toHaveBeenCalled();
    expect(fixture.historyManager.recordStep).not.toHaveBeenCalled();
  });

  it("toggles reversible checkmarks and exports tree text from references or one selected node", async () => {
    const node = makeNode("task", 0, 0);
    const fixture = createFixture("draft:tree", [node]);
    activate([fixture.project]);
    const nodeRef = fixture.references.getOrCreateRef(node);

    const checked = await callTool("toggle_checkmark", { ref: nodeRef });
    expect(checked.structured).toEqual({
      projectId: fixture.project.id,
      ref: nodeRef,
      checked: true,
      changed: true,
      text: "☑ task",
    });
    const unchecked = await callTool("toggle_checkmark", { ref: nodeRef, checked: false });
    expect(unchecked.structured).toMatchObject({
      checked: false,
      changed: true,
      text: "☐ task",
    });
    const unchanged = await callTool("toggle_checkmark", { ref: nodeRef, checked: false });
    expect(unchanged.structured).toMatchObject({ checked: false, changed: false });
    expect(fixture.historyManager.recordStep).toHaveBeenCalledTimes(2);

    const exported = await callTool("export_tree_text", { format: "indent", rootRef: nodeRef });
    expect(exported.structured).toEqual({
      projectId: fixture.project.id,
      format: "indent",
      rootRef: nodeRef,
      text: "indent:☐ task",
      valid: true,
      issueCount: 0,
    });
    expect(exported.content).toEqual([{ type: "text", text: "indent:☐ task" }]);

    node.isSelected = true;
    const markdown = await callTool("export_tree_text", { format: "markdown" });
    expect(markdown.structured).toMatchObject({
      text: "markdown:☐ task",
      rootRef: nodeRef,
    });

    node.isSelected = false;
    await expect(callTool("export_tree_text", { format: "indent" })).rejects.toMatchObject({
      code: "NO_SELECTED_TEXT_NODE",
    });
    const other = makeNode("other", 100, 0, { selected: true });
    fixture.project.stage.push(other);
    node.isSelected = true;
    await expect(callTool("export_tree_text", { format: "indent" })).rejects.toMatchObject({
      code: "AMBIGUOUS_SELECTION",
    });
  });

  it("supports selection changes and undo/redo of canvas edits", async () => {
    const first = makeNode("first", 10, 20);
    const second = makeNode("second", 200, 40);
    const fixture = createFixture("draft:selection-history", [first, second]);
    activate([fixture.project]);
    const firstRef = fixture.references.getOrCreateRef(first);

    await expect(callTool("select_all")).resolves.toEqual({
      structured: { projectId: fixture.project.id, selectedCount: 2 },
    });
    expect(first.isSelected && second.isSelected).toBe(true);
    await expect(callTool("clear_selection")).resolves.toEqual({
      structured: { projectId: fixture.project.id, selectedCount: 0 },
    });
    expect(first.isSelected || second.isSelected).toBe(false);

    await callTool("move_nodes", { moves: [{ ref: firstRef, dx: 30, dy: 40 }] });
    expect(first.collisionBox.getRectangle().location).toEqual(new Vector(40, 60));
    const undone = await callTool("undo");
    expect(undone.structured).toEqual({ projectId: fixture.project.id, objectCount: 2 });
    expect(first.collisionBox.getRectangle().location).toEqual(new Vector(10, 20));
    await callTool("redo");
    expect(first.collisionBox.getRectangle().location).toEqual(new Vector(40, 60));
  });

  it("exports PNG images, SVG text, and restores the native loop state", async () => {
    const node = makeNode("export", 0, 0);
    const fixture = createFixture("draft:export", [node]);
    activate([fixture.project]);
    const nodeRef = fixture.references.getOrCreateRef(node);

    fixture.project.loop();
    mocks.generateFromActiveProject.mockImplementationOnce(async () => {
      fixture.project.pause();
      return pngBlob(320, 240);
    });
    const png = await callTool("export_image", { format: "png", maxDimension: 640 });
    expect(fixture.project.isRunning).toBe(true);
    expect(mocks.generateFromActiveProject).toHaveBeenCalledWith(
      fixture.project,
      expect.objectContaining({ left: 0, top: 0, width: 100, height: 50 }),
      640,
    );
    expect(png.structured).toMatchObject({
      projectId: fixture.project.id,
      format: "png",
      scope: "all",
      mimeType: "image/png",
      byteLength: 24,
      width: 320,
      height: 240,
    });
    expect(png.content[0]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(png.content[0].data.length).toBeGreaterThan(0);

    fixture.project.pause();
    mocks.generateFromActiveProject.mockImplementationOnce(async () => {
      fixture.project.loop();
      return pngBlob(64, 32);
    });
    await callTool("export_image", { scope: "selection" }).catch(() => undefined);
    expect(fixture.project.isRunning).toBe(false);

    node.isSelected = true;
    const selectedPng = await callTool("export_image", { scope: "selection" });
    expect(selectedPng.structured).toMatchObject({ scope: "selection", width: 64, height: 32 });

    const svg = await callTool("export_image", { format: "svg" });
    expect(svg.structured).toEqual({
      projectId: fixture.project.id,
      format: "svg",
      scope: "all",
      mimeType: "image/svg+xml",
      characterLength: '<svg data-scope="all"></svg>'.length,
    });
    expect(svg.content).toEqual([{ type: "text", text: '<svg data-scope="all"></svg>' }]);

    node.isSelected = false;
    await expect(callTool("export_image", { format: "svg", scope: "selection" })).rejects.toMatchObject({
      code: "NO_SELECTION",
    });
    mocks.generateFromActiveProject.mockResolvedValueOnce(undefined);
    await expect(callTool("export_image", { format: "png" })).rejects.toMatchObject({
      code: "IMAGE_EXPORT_FAILED",
    });
    expect(nodeRef).toBe("n1");
  });

  it("opens projects through the native dialog flow and saves or cancels saves", async () => {
    const existing = createFixture("draft:existing").project;
    activate([existing]);
    const opened = createFixture("file:///D:/projects/opened.prg").project;
    mocks.onOpenFile.mockImplementationOnce(async () => {
      store.set(tabsAtom, [...store.get(tabsAtom), opened]);
      store.set(activeTabAtom, opened);
      store.set(activeResourceTabAtom, opened);
      return opened;
    });

    const openResult = await callTool("open_project");
    expect(mocks.onOpenFile).toHaveBeenCalledWith(undefined, "desktop-mcp");
    expect(openResult.structured).toMatchObject({
      opened: true,
      cancelled: false,
      project: { id: opened.id, kind: "file", isActive: true },
    });

    mocks.onOpenFile.mockResolvedValueOnce(undefined);
    await expect(callTool("open_project")).resolves.toEqual({
      structured: { opened: false, cancelled: true, project: null },
    });

    opened.projectState = mocks.ProjectState.Unsaved;
    const saved = await callTool("save_project");
    expect(saved.structured).toMatchObject({
      saved: true,
      cancelled: false,
      project: { id: opened.id, projectState: "saved", isDirty: false },
    });

    opened.projectState = mocks.ProjectState.Unsaved;
    vi.spyOn(opened, "save").mockRejectedValueOnce(new Error("未选择路径"));
    const cancelled = await callTool("save_project");
    expect(cancelled.structured).toMatchObject({
      saved: false,
      cancelled: true,
      project: { id: opened.id, projectState: "unsaved", isDirty: true },
    });
  });

  it("closes through native confirmation, preserves cancelled closes, and serializes queued work", async () => {
    const node = makeNode("close me", 0, 0);
    const fixture = createFixture("draft:close", [node]);
    const other = createFixture("draft:other").project;
    activate([fixture.project, other], fixture.project);
    const nodeRef = fixture.references.getOrCreateRef(node);

    fixture.project.projectState = mocks.ProjectState.Unsaved;
    mocks.dialogButtons.mockResolvedValueOnce("cancel");
    const cancelled = await callTool("close_project");
    expect(cancelled.structured).toEqual({
      closed: false,
      cancelled: true,
      projectId: fixture.project.id,
    });
    expect(fixture.project.closing).toBe(false);
    expect(store.get(tabsAtom)).toContain(fixture.project);

    const confirmation = deferred<string>();
    mocks.dialogButtons.mockReturnValueOnce(confirmation.promise);
    vi.mocked(TabWorkspace.close).mockImplementationOnce(async (id) => {
      const project = store.get(tabsAtom).find((candidate) => candidate.id === id) as any;
      if (!project) return;
      project.closing = true;
      await new Promise((resolve) => setTimeout(resolve, 40));
      const remaining = store.get(tabsAtom).filter((candidate) => candidate !== project);
      store.set(tabsAtom, remaining);
      store.set(activeTabAtom, remaining[0]);
      store.set(activeResourceTabAtom, remaining[0] as any);
    });

    const closing = callTool("close_project");
    await vi.waitFor(() => expect(mocks.dialogButtons).toHaveBeenCalledTimes(2));
    const queuedMove = callTool("move_nodes", { moves: [{ ref: nodeRef, dx: 20, dy: 0 }] });
    const queuedMoveAssertion = expect(queuedMove).rejects.toMatchObject({
      code: "PROJECT_CLOSED",
    });
    await Promise.resolve();
    confirmation.resolve("discard");

    await expect(closing).resolves.toEqual({
      structured: { closed: true, cancelled: false, projectId: fixture.project.id },
    });
    await queuedMoveAssertion;
    expect(fixture.entityMoveManager.moveEntityUtils).not.toHaveBeenCalled();
    expect(store.get(tabsAtom)).toEqual([other]);
  });

  it("keeps each invocation bound to its captured project across switches and concurrent queues", async () => {
    const nodeA = makeNode("A", 10, 20);
    const nodeB = makeNode("B", 30, 40);
    const fixtureA = createFixture("draft:queue-a", [nodeA]);
    const fixtureB = createFixture("draft:queue-b", [nodeB]);
    activate([fixtureA.project, fixtureB.project], fixtureA.project);
    const refA = fixtureA.references.getOrCreateRef(nodeA);
    const refB = fixtureB.references.getOrCreateRef(nodeB);

    const exportDeferred = deferred<Blob>();
    mocks.generateFromActiveProject.mockReturnValueOnce(exportDeferred.promise);
    const exportA = callTool("export_image");
    await vi.waitFor(() => expect(mocks.generateFromActiveProject).toHaveBeenCalledTimes(1));

    const queuedMoveA = callTool("move_nodes", {
      moves: [{ ref: refA, dx: 5, dy: 0 }],
    });
    await callTool("switch_project", { projectId: fixtureB.project.id });
    expect(store.get(activeResourceTabAtom)).toBe(fixtureB.project);

    const movedB = await callTool("move_nodes", {
      moves: [{ ref: refB, dx: 0, dy: 7 }],
    });
    expect(movedB.structured.projectId).toBe(fixtureB.project.id);
    expect(nodeB.collisionBox.getRectangle().location).toEqual(new Vector(30, 47));

    exportDeferred.resolve(pngBlob());
    await exportA;
    const movedA = await queuedMoveA;
    expect(movedA.structured.projectId).toBe(fixtureA.project.id);
    expect(nodeA.collisionBox.getRectangle().location).toEqual(new Vector(15, 20));
    expect(nodeB.collisionBox.getRectangle().location).toEqual(new Vector(30, 47));
  });

  it("cancels active and queued bridge requests promptly without applying queued side effects", async () => {
    const node = makeNode("cancel", 10, 20);
    const fixture = createFixture("draft:cancel", [node]);
    activate([fixture.project]);
    const nodeRef = fixture.references.getOrCreateRef(node);

    const activeExport = deferred<Blob>();
    mocks.generateFromActiveProject.mockReturnValueOnce(activeExport.promise);
    const handlingActive = desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
      kind: "invoke",
      requestId: "active-1",
      operation: "tools/call",
      toolName: "export_image",
      input: {},
    });
    await vi.waitFor(() => expect(mocks.generateFromActiveProject).toHaveBeenCalledTimes(1));
    await desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
      kind: "cancel",
      requestId: "active-1",
    });
    await handlingActive;
    expect(findBridgeResponse("active-1")).toMatchObject({
      ok: false,
      error: { code: "CANCELLED" },
    });
    const afterCancelledExport = callTool("move_nodes", {
      moves: [{ ref: nodeRef, dx: 99, dy: 0 }],
    });
    await Promise.resolve();
    expect(fixture.entityMoveManager.moveEntityUtils).not.toHaveBeenCalled();

    const queuedExport = deferred<Blob>();
    mocks.generateFromActiveProject.mockReturnValueOnce(queuedExport.promise);
    activeExport.resolve(pngBlob());
    await afterCancelledExport;
    expect(fixture.entityMoveManager.moveEntityUtils).toHaveBeenCalledTimes(1);
    fixture.entityMoveManager.moveEntityUtils.mockClear();
    node.collisionBox.updateShapeList([new Rectangle(new Vector(10, 20), new Vector(100, 50))]);

    const handlingFirst = desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
      kind: "invoke",
      requestId: "queued-1",
      operation: "tools/call",
      toolName: "export_image",
      input: {},
    });
    await vi.waitFor(() => expect(mocks.generateFromActiveProject).toHaveBeenCalledTimes(2));

    const handlingSecond = desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
      kind: "invoke",
      requestId: "queued-2",
      operation: "tools/call",
      toolName: "move_nodes",
      input: { moves: [{ ref: nodeRef, dx: 99, dy: 0 }] },
    });
    await desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
      kind: "cancel",
      requestId: "queued-2",
    });
    await handlingSecond;
    expect(findBridgeResponse("queued-2")).toMatchObject({
      ok: false,
      error: { code: "CANCELLED" },
    });
    expect(fixture.entityMoveManager.moveEntityUtils).not.toHaveBeenCalled();

    queuedExport.resolve(pngBlob());
    await handlingFirst;
    expect(findBridgeResponse("queued-1")).toMatchObject({ ok: true });
    await Promise.resolve();
    expect(fixture.entityMoveManager.moveEntityUtils).not.toHaveBeenCalled();
    expect(node.collisionBox.getRectangle().location).toEqual(new Vector(10, 20));
  });

  it("maps invalid input, unknown tools, and built-in tool calls through the bridge", async () => {
    const node = makeNode("selected", 0, 0, { selected: true });
    const fixture = createFixture("draft:bridge", [node]);
    activate([fixture.project]);

    await desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
      kind: "invoke",
      requestId: "invalid-1",
      operation: "tools/call",
      toolName: "move_nodes",
      input: { moves: [] },
    });
    expect(findBridgeResponse("invalid-1")).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT" },
    });
    expect(findBridgeResponse("invalid-1").error.details.issues.length).toBeGreaterThan(0);

    await desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
      kind: "invoke",
      requestId: "unknown-1",
      operation: "tools/call",
      toolName: "not_a_real_tool",
      input: {},
    });
    expect(findBridgeResponse("unknown-1")).toMatchObject({
      ok: false,
      error: { code: "UNKNOWN_TOOL" },
    });

    await desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
      kind: "invoke",
      requestId: "builtin-1",
      operation: "tools/call",
      toolName: "get_selected_refs",
      input: {},
    });
    expect(findBridgeResponse("builtin-1")).toMatchObject({
      ok: true,
      value: { structured: { result: { refs: ["n1"] } } },
    });
    expect(mocks.saveReferences).toHaveBeenCalledTimes(1);
  });

  it("rejects list and call requests while the desktop MCP is disabled in settings", async () => {
    const fixture = createFixture("draft:disabled", [makeNode("selected", 0, 0, { selected: true })]);
    activate([fixture.project]);
    mocks.settings.aiDesktopMcpEnabled = false;
    try {
      await desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
        kind: "invoke",
        requestId: "disabled-list",
        operation: "tools/list",
        input: {},
      });
      expect(findBridgeResponse("disabled-list")).toMatchObject({
        ok: false,
        error: { code: "DESKTOP_MCP_DISABLED" },
      });

      await desktopMcpRuntimeTestApi.handleDesktopMcpInvocation({
        kind: "invoke",
        requestId: "disabled-call",
        operation: "tools/call",
        toolName: "get_current_project",
        input: {},
      });
      expect(findBridgeResponse("disabled-call")).toMatchObject({
        ok: false,
        error: { code: "DESKTOP_MCP_DISABLED" },
      });
    } finally {
      mocks.settings.aiDesktopMcpEnabled = true;
    }
  });

  it("cancels queued lifecycle requests before they can open or save anything", async () => {
    const fixture = createFixture("draft:lifecycle-queue");
    activate([fixture.project]);
    const saveDeferred = deferred<void>();
    vi.spyOn(fixture.project, "save").mockReturnValueOnce(saveDeferred.promise);
    const controller = new AbortController();

    const saving = callTool("save_project");
    await vi.waitFor(() => expect(fixture.project.save).toHaveBeenCalledTimes(1));
    const opening = callTool("open_project", {}, controller.signal);
    controller.abort();
    await expect(opening).rejects.toMatchObject({ code: "CANCELLED" });

    saveDeferred.resolve();
    await saving;
    await Promise.resolve();
    expect(mocks.onOpenFile).not.toHaveBeenCalled();
  });

  it("reports service status and ignores status requests outside Tauri", async () => {
    const status = { running: true, url: "http://127.0.0.1:47615/mcp", error: null };
    mocks.invoke.mockResolvedValueOnce(status);
    await expect(getDesktopMcpStatus()).resolves.toBeUndefined();
    mocks.isTauri.mockReturnValue(true);
    await expect(getDesktopMcpStatus()).resolves.toEqual(status);
    expect(mocks.invoke).toHaveBeenCalledWith("get_desktop_mcp_status");
  });

  it("registers one Tauri listener and serves the 54-tool list and tool calls through the event bridge", async () => {
    mocks.isTauri.mockReturnValue(true);
    const first = ensureDesktopMcpRuntimeListener();
    const second = ensureDesktopMcpRuntimeListener();
    expect(second).toBe(first);
    await first;
    expect(mocks.listen).toHaveBeenCalledTimes(1);
    expect(mocks.listen.mock.calls[0]![0]).toBe("desktop-mcp-invocation");
    expect(mocks.invoke).toHaveBeenCalledWith("notify_desktop_mcp_frontend_ready");

    const listener = mocks.state.listener;
    expect(listener).toBeTypeOf("function");
    await listener!({
      payload: {
        kind: "invoke",
        requestId: "list-1",
        operation: "tools/list",
        input: {},
      },
    });
    expect(findBridgeResponse("list-1")).toMatchObject({
      ok: true,
      value: { tools: expect.any(Array) },
    });
    expect(findBridgeResponse("list-1").value.tools).toHaveLength(54);

    store.set(tabsAtom, []);
    store.set(activeTabAtom, undefined);
    store.set(activeResourceTabAtom, undefined);
    await listener!({
      payload: {
        kind: "invoke",
        requestId: "call-1",
        operation: "tools/call",
        toolName: "get_current_project",
        input: {},
      },
    });
    expect(findBridgeResponse("call-1")).toEqual({
      ok: true,
      value: { structured: { project: null } },
    });
  });
});
