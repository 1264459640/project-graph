import { Project, ProjectState } from "@/core/Project";
import { closeProjectTabWithConfirmation } from "@/core/ProjectClose";
import { TabWorkspace } from "@/core/TabWorkspace";
import { onOpenFile } from "@/core/service/GlobalMenu";
import { AIProjectReferenceStore } from "@/core/service/dataManageService/aiEngine/AIProjectReferenceStore";
import type { AIObjectReferenceRegistry } from "@/core/service/dataManageService/aiEngine/AIObjectReferenceRegistry";
import {
  classifyBuiltInToolException,
  createLiveProjectBuiltInToolRuntimeHost,
  getBuiltInToolDefinition,
  invokeBuiltInTool,
} from "@/core/service/dataManageService/aiEngine/BuiltInToolRegistry";
import {
  createDesktopMcpToolList,
  getCustomDesktopMcpTool,
  type CustomDesktopMcpToolDefinition,
} from "@/core/service/dataManageService/aiEngine/DesktopMcpToolCatalog";
import { GenerateScreenshot } from "@/core/service/dataGenerateService/generateScreenshot";
import { Association } from "@/core/stage/stageObject/abstract/Association";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import type { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { MultiTargetUndirectedEdge } from "@/core/stage/stageObject/association/MutiTargetUndirectedEdge";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { activeResourceTabAtom, store, tabsAtom } from "@/state";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

const DESKTOP_MCP_INVOCATION_EVENT = "desktop-mcp-invocation";
const CHECKED_PREFIX = "☑ ";
const UNCHECKED_PREFIX = "☐ ";

type DesktopMcpInvocation =
  | {
      kind: "invoke";
      requestId: string;
      operation: "tools/list" | "tools/call";
      toolName?: string | null;
      input: unknown;
    }
  | {
      kind: "cancel";
      requestId: string;
    };

type DesktopMcpError = {
  code: string;
  message: string;
  details?: unknown;
};

type DesktopMcpResponse =
  | { ok: true; value: unknown }
  | {
      ok: false;
      error: DesktopMcpError;
    };

export type DesktopMcpStatus = {
  running: boolean;
  url: string;
  error?: string | null;
};

type McpContentBlock = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

type DesktopMcpToolValue = {
  structured: Record<string, unknown>;
  content?: McpContentBlock[];
};

class DesktopMcpRuntimeError extends Error {
  readonly name = "DesktopMcpRuntimeError";

  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const projectQueues = new Map<string, Promise<void>>();
const invocationControllers = new Map<string, AbortController>();
let lifecycleQueue = Promise.resolve();
let bridgeListenerPromise: Promise<void> | undefined;

function cancelledError() {
  return new DesktopMcpRuntimeError("CANCELLED", "桌面端 MCP 请求已取消。");
}

function getAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof DesktopMcpRuntimeError) return signal.reason;
  return cancelledError();
}

function throwIfAborted(signal: AbortSignal) {
  if (!signal.aborted) return;
  throw getAbortError(signal);
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(getAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(getAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function getProjectKind(project: Project): "file" | "draft" | "collab" | "other" {
  switch (project.uri.scheme) {
    case "file":
    case "draft":
    case "collab":
      return project.uri.scheme;
    default:
      return "other";
  }
}

function getProjectState(project: Project): "saved" | "unsaved" | "stashed" {
  switch (project.projectState) {
    case ProjectState.Saved:
      return "saved";
    case ProjectState.Stashed:
      return "stashed";
    default:
      return "unsaved";
  }
}

function getActiveProject(): Project | undefined {
  const activeTab = store.get(activeResourceTabAtom);
  if (!(activeTab instanceof Project) || activeTab.closing) return undefined;
  return store.get(tabsAtom).find((tab): tab is Project => tab === activeTab && tab instanceof Project && !tab.closing);
}

function getProjectSummary(project: Project, activeProjectId?: string) {
  return {
    id: project.id,
    title: project.title,
    uri: project.uri.toString(),
    kind: getProjectKind(project),
    projectState: getProjectState(project),
    isDirty: project.projectState !== ProjectState.Saved,
    isActive: project.id === activeProjectId,
    objectCount: project.stage.length,
  };
}

function requireActiveProject(): Project {
  const project = getActiveProject();
  if (!project) {
    throw new DesktopMcpRuntimeError(
      "NO_ACTIVE_PROJECT",
      "当前没有聚焦的工程。请先使用 open_project 打开工程，或用 switch_project 聚焦已打开工程。",
    );
  }
  return project;
}

function ensureProjectOpen(project: Project) {
  if (project.closing || !store.get(tabsAtom).some((tab) => tab === project && !tab.closing)) {
    throw new DesktopMcpRuntimeError("PROJECT_CLOSED", "目标工程在请求执行前已经关闭。");
  }
}

function createProjectTaskSignal(project: Project, externalSignal: AbortSignal, monitorClose: boolean) {
  const controller = new AbortController();
  let closeMonitor: ReturnType<typeof setInterval> | undefined;
  const cleanup = () => {
    if (closeMonitor !== undefined) {
      clearInterval(closeMonitor);
      closeMonitor = undefined;
    }
    externalSignal.removeEventListener("abort", propagateAbort);
    controller.signal.removeEventListener("abort", cleanup);
  };
  const propagateAbort = () => {
    cleanup();
    if (!controller.signal.aborted) controller.abort(externalSignal.reason);
  };
  controller.signal.addEventListener("abort", cleanup, { once: true });
  if (externalSignal.aborted) {
    propagateAbort();
  } else {
    externalSignal.addEventListener("abort", propagateAbort, { once: true });
  }
  if (monitorClose && !controller.signal.aborted) {
    closeMonitor = setInterval(() => {
      if (controller.signal.aborted) return;
      if (project.closing || !store.get(tabsAtom).some((tab) => tab === project && !tab.closing)) {
        controller.abort(new DesktopMcpRuntimeError("PROJECT_CLOSED", "目标工程在请求执行期间已经关闭。"));
      }
    }, 25);
  }
  return {
    signal: controller.signal,
    dispose: cleanup,
  };
}

function enqueueProjectTask<T>(
  project: Project,
  signal: AbortSignal,
  task: (signal: AbortSignal) => Promise<T> | T,
  options: { allowProjectClose?: boolean } = {},
): Promise<T> {
  const previous = projectQueues.get(project.id) ?? Promise.resolve();
  const taskSignal = createProjectTaskSignal(project, signal, !options.allowProjectClose);
  const run = previous.then(async () => {
    try {
      throwIfAborted(taskSignal.signal);
      if (!options.allowProjectClose) ensureProjectOpen(project);
      const value = await task(taskSignal.signal);
      throwIfAborted(taskSignal.signal);
      if (!options.allowProjectClose) ensureProjectOpen(project);
      return value;
    } finally {
      taskSignal.dispose();
    }
  });
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  projectQueues.set(project.id, settled);
  void settled.finally(() => {
    if (projectQueues.get(project.id) === settled) projectQueues.delete(project.id);
  });
  return raceWithAbort(run, taskSignal.signal);
}

function enqueueLifecycleTask<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
  const run = lifecycleQueue.then(async () => {
    throwIfAborted(signal);
    return task();
  });
  lifecycleQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function withProjectReferences<T>(
  project: Project,
  signal: AbortSignal,
  task: (references: AIObjectReferenceRegistry) => Promise<T> | T,
): Promise<T> {
  throwIfAborted(signal);
  const references = await project.aiEngine.prepareProjectReferences(project);
  throwIfAborted(signal);
  let referencesNeedSave = false;
  const unsubscribe = references.subscribe(() => {
    referencesNeedSave = true;
  });
  try {
    const value = await task(references);
    throwIfAborted(signal);
    ensureProjectOpen(project);
    if (referencesNeedSave) {
      try {
        await AIProjectReferenceStore.save(project, references.exportSnapshot());
      } catch (error) {
        throw new DesktopMcpRuntimeError(
          "PROJECT_REFERENCE_SAVE_FAILED",
          "Project Object References 无法保存，已停止本次桌面端 MCP 调用。",
          { cause: error instanceof Error ? error.message : String(error) },
        );
      }
    }
    throwIfAborted(signal);
    ensureProjectOpen(project);
    return value;
  } finally {
    unsubscribe();
  }
}

function serializeRectangle(rectangle: Rectangle) {
  return {
    left: rectangle.left,
    top: rectangle.top,
    right: rectangle.right,
    bottom: rectangle.bottom,
    width: rectangle.size.x,
    height: rectangle.size.y,
    center: {
      x: rectangle.center.x,
      y: rectangle.center.y,
    },
  };
}

function getViewport(project: Project) {
  return {
    camera: {
      location: {
        x: project.camera.location.x,
        y: project.camera.location.y,
      },
      scale: project.camera.currentScale,
    },
    world: serializeRectangle(project.renderer.getCoverWorldRectangle()),
    renderer: {
      width: project.renderer.w,
      height: project.renderer.h,
    },
  };
}

function resolveNodeObject(references: AIObjectReferenceRegistry, ref: string) {
  const object = references.resolve(ref, "node");
  if (!(object instanceof Entity)) {
    throw new DesktopMcpRuntimeError("WRONG_OBJECT_TYPE", `引用 ${ref} 不是可操作的节点或 Section。`);
  }
  return object;
}

function resolveConnectableObject(references: AIObjectReferenceRegistry, ref: string) {
  const object = resolveNodeObject(references, ref);
  if (!(object instanceof ConnectableEntity)) {
    throw new DesktopMcpRuntimeError("WRONG_OBJECT_TYPE", `引用 ${ref} 不是可连接节点。`);
  }
  return object;
}

function resolveEdgeObject(references: AIObjectReferenceRegistry, ref: string) {
  const object = references.resolve(ref, "edge");
  if (!(object instanceof Association)) {
    throw new DesktopMcpRuntimeError("WRONG_OBJECT_TYPE", `引用 ${ref} 不是连线。`);
  }
  return object;
}

function getSelectionRectangle(project: Project): Rectangle {
  const selectedObjects = project.stageManager.getSelectedStageObjects();
  if (selectedObjects.length === 0) {
    throw new DesktopMcpRuntimeError("NO_SELECTION", "当前工程没有选中任何对象。");
  }
  return Rectangle.getBoundingRectangle(selectedObjects.map((object) => object.collisionBox.getRectangle()));
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 24) return undefined;
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((value, index) => bytes[index] === value)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

function getTreeRoot(
  project: Project,
  references: AIObjectReferenceRegistry,
  rootRef: string | undefined,
): { node: TextNode; ref: string } {
  if (rootRef) {
    const node = references.resolve(rootRef, "node");
    if (!(node instanceof TextNode)) {
      throw new DesktopMcpRuntimeError("WRONG_OBJECT_TYPE", `引用 ${rootRef} 不是 TextNode。`);
    }
    return { node, ref: references.getOrCreateRef(node) };
  }
  const selectedTextNodes = project.stageManager
    .getSelectedStageObjects()
    .filter((object): object is TextNode => object instanceof TextNode);
  if (selectedTextNodes.length === 0) {
    throw new DesktopMcpRuntimeError("NO_SELECTED_TEXT_NODE", "请选中一个 TextNode，或提供 rootRef。");
  }
  if (selectedTextNodes.length > 1) {
    throw new DesktopMcpRuntimeError("AMBIGUOUS_SELECTION", "当前选中了多个 TextNode，请提供 rootRef。");
  }
  const node = selectedTextNodes[0];
  return { node, ref: references.getOrCreateRef(node) };
}

function getCheckmarkState(text: string): { checked: boolean | undefined; content: string } {
  if (text.startsWith(CHECKED_PREFIX)) return { checked: true, content: text.slice(CHECKED_PREFIX.length) };
  if (text.startsWith(UNCHECKED_PREFIX)) return { checked: false, content: text.slice(UNCHECKED_PREFIX.length) };
  return { checked: undefined, content: text };
}

async function executeCustomToolWithReferences(
  project: Project,
  name: string,
  input: any,
  references: AIObjectReferenceRegistry,
  signal: AbortSignal,
): Promise<DesktopMcpToolValue> {
  throwIfAborted(signal);
  const projectId = project.id;

  switch (name) {
    case "focus_objects": {
      const objects: StageObject[] = input.refs.map((ref: string) => references.resolve(ref));
      const rectangle = Rectangle.getBoundingRectangle(objects.map((object) => object.collisionBox.getRectangle()));
      project.camera.resetByRectangle(rectangle);
      return {
        structured: {
          projectId,
          focusedCount: objects.length,
          viewport: getViewport(project),
        },
      };
    }
    case "create_section": {
      const requestedEntities: Entity[] = input.refs
        ? input.refs.map((ref: string) => resolveNodeObject(references, ref))
        : project.stageManager.getSelectedEntities();
      const entities = project.sectionMethods.shallowerNotSectionEntities(requestedEntities);
      if (requestedEntities.length === 0 || entities.length === 0) {
        throw new DesktopMcpRuntimeError(
          "NO_SECTION_CHILDREN",
          "没有可装入分组的节点；请提供非 Section 节点引用，或在当前工程中选中可打包节点。",
        );
      }
      const section = await project.sectionPackManager.packEntityToSection(entities);
      if (!section) {
        throw new DesktopMcpRuntimeError("SECTION_CREATION_FAILED", "原生分组打包未完成；请确认节点位于同一分组层级。");
      }
      if (input.title !== undefined) section.rename(input.title);
      project.historyManager.recordStep();
      return {
        structured: {
          projectId,
          sectionRef: references.getOrCreateRef(section),
          title: section.text,
          childRefs: section.children.map((entity) => references.getOrCreateRef(entity)),
        },
      };
    }
    case "move_nodes": {
      const moves: Array<{
        move: { ref: string; dx: number; dy: number };
        entity: Entity;
      }> = input.moves.map((move: { ref: string; dx: number; dy: number }) => ({
        move,
        entity: resolveNodeObject(references, move.ref),
      }));
      const locked = moves.find(({ entity }) => project.sectionMethods.isObjectBeLockedBySection(entity));
      if (locked) {
        throw new DesktopMcpRuntimeError("OBJECT_LOCKED", `引用 ${locked.move.ref} 位于锁定的 Section 中，不能移动。`);
      }
      for (const { entity, move } of moves) {
        project.entityMoveManager.moveEntityUtils(entity, new Vector(move.dx, move.dy));
      }
      project.historyManager.recordStep();
      return {
        structured: {
          projectId,
          moved: moves.map(({ entity, move }) => {
            const location = entity.collisionBox.getRectangle().location;
            return { ref: move.ref, x: location.x, y: location.y };
          }),
          movedCount: moves.length,
        },
      };
    }
    case "delete_edges": {
      const edges = input.refs.map((ref: string) => ({
        ref,
        edge: resolveEdgeObject(references, ref),
      }));
      for (const { edge, ref } of edges) {
        if (!(edge instanceof Edge) && !(edge instanceof MultiTargetUndirectedEdge)) {
          throw new DesktopMcpRuntimeError("WRONG_OBJECT_TYPE", `引用 ${ref} 不是可删除的连线。`);
        }
        if (project.sectionMethods.isObjectBeLockedBySection(edge)) {
          throw new DesktopMcpRuntimeError("OBJECT_LOCKED", `连线 ${ref} 位于锁定的 Section 中，不能删除。`);
        }
        if (
          edge instanceof Edge &&
          (!project.stageManager.isEntityExists(edge.source.uuid) ||
            !project.stageManager.isEntityExists(edge.target.uuid))
        ) {
          throw new DesktopMcpRuntimeError("EDGE_ENDPOINT_MISSING", `连线 ${ref} 的端点已不在当前舞台中。`);
        }
      }
      for (const { edge } of edges) {
        const deleted =
          edge instanceof MultiTargetUndirectedEdge
            ? project.deleteManager.deleteMultiTargetUndirectedEdge(edge)
            : project.deleteManager.deleteEdge(edge as Edge);
        if (!deleted) {
          throw new DesktopMcpRuntimeError("EDGE_DELETE_FAILED", "原生连线删除器拒绝了删除操作。");
        }
      }
      project.historyManager.recordStep();
      return {
        structured: {
          projectId,
          deletedRefs: input.refs,
          deletedCount: edges.length,
        },
      };
    }
    case "create_undirected_edge": {
      const entities = input.refs.map((ref: string) => resolveConnectableObject(references, ref));
      const edge = MultiTargetUndirectedEdge.createFromSomeEntity(project, entities);
      project.stageManager.add(edge);
      project.historyManager.recordStep();
      return {
        structured: {
          projectId,
          edgeRef: references.getOrCreateRef(edge),
          nodeRefs: input.refs,
        },
      };
    }
    case "reverse_edges": {
      const edges = input.refs.map((ref: string) => {
        const edge = resolveEdgeObject(references, ref);
        if (!(edge instanceof LineEdge)) {
          throw new DesktopMcpRuntimeError("WRONG_EDGE_TYPE", `引用 ${ref} 不是有向 LineEdge，不能反转方向。`);
        }
        return edge;
      });
      project.nodeConnector.reverseEdges(edges);
      project.historyManager.recordStep();
      return {
        structured: {
          projectId,
          reversedRefs: input.refs,
          reversedCount: edges.length,
        },
      };
    }
    case "toggle_checkmark": {
      const node = references.resolve(input.ref, "node");
      if (!(node instanceof TextNode)) {
        throw new DesktopMcpRuntimeError("WRONG_OBJECT_TYPE", `引用 ${input.ref} 不是 TextNode。`);
      }
      const current = getCheckmarkState(node.text);
      const checked = input.checked ?? !(current.checked === true);
      const nextText = `${checked ? CHECKED_PREFIX : UNCHECKED_PREFIX}${current.content}`;
      const changed = nextText !== node.text;
      if (changed) {
        node.rename(nextText);
        project.historyManager.recordStep();
      }
      return {
        structured: {
          projectId,
          ref: input.ref,
          checked,
          changed,
          text: node.text,
        },
      };
    }
    case "export_tree_text": {
      const { node, ref } = getTreeRoot(project, references, input.rootRef);
      const validation = project.graphMethods.validateTreeStructure(node, true);
      const text =
        input.format === "markdown"
          ? project.stageExport.getMarkdownStringByTextNode(node)
          : project.stageExport.getTabStringByTextNode(node);
      return {
        structured: {
          projectId,
          format: input.format,
          rootRef: ref,
          text,
          valid: validation.isValid,
          issueCount: validation.issues.length,
        },
        content: [{ type: "text", text }],
      };
    }
    default:
      throw new DesktopMcpRuntimeError("UNKNOWN_TOOL", `未知桌面端 MCP 工具：${name}`);
  }
}

async function executeCustomToolWithoutReferences(
  project: Project,
  name: string,
  input: any,
  signal: AbortSignal,
): Promise<DesktopMcpToolValue> {
  throwIfAborted(signal);
  const projectId = project.id;

  switch (name) {
    case "get_viewport":
      return { structured: { projectId, viewport: getViewport(project) } };
    case "zoom_to_fit": {
      const bounds = project.stageManager.getBoundingRectangle();
      if (bounds.size.x <= 0 || bounds.size.y <= 0) {
        project.camera.reset();
      } else {
        project.camera.resetByRectangle(bounds);
      }
      return {
        structured: {
          projectId,
          objectCount: project.stage.length,
          viewport: getViewport(project),
        },
      };
    }
    case "reset_view":
      project.camera.reset();
      return { structured: { projectId, viewport: getViewport(project) } };
    case "undo":
      project.historyManager.undo();
      return { structured: { projectId, objectCount: project.stage.length } };
    case "redo":
      project.historyManager.redo();
      return { structured: { projectId, objectCount: project.stage.length } };
    case "select_all":
      project.stageManager.selectAll();
      return {
        structured: {
          projectId,
          selectedCount: project.stageManager.getSelectedStageObjects().length,
        },
      };
    case "clear_selection":
      project.stageManager.clearSelectAll();
      return { structured: { projectId, selectedCount: 0 } };
    case "export_image":
      return exportImage(project, input, signal);
    default:
      throw new DesktopMcpRuntimeError("UNKNOWN_TOOL", `未知桌面端 MCP 工具：${name}`);
  }
}

async function exportImage(project: Project, input: any, signal: AbortSignal): Promise<DesktopMcpToolValue> {
  const format: "png" | "svg" = input.format;
  const scope: "all" | "selection" = input.scope;

  if (format === "svg") {
    let svg: string;
    if (scope === "selection") {
      if (project.stageManager.getSelectedStageObjects().length === 0) {
        throw new DesktopMcpRuntimeError("NO_SELECTION", "当前工程没有选中任何对象。");
      }
      svg = project.stageExportSvg.dumpSelectedToSVGString();
    } else {
      svg = project.stageExportSvg.dumpStageToSVGString();
    }
    return {
      structured: {
        projectId: project.id,
        format,
        scope,
        mimeType: "image/svg+xml",
        characterLength: svg.length,
      },
      content: [{ type: "text", text: svg }],
    };
  }

  const targetRectangle =
    scope === "selection" ? getSelectionRectangle(project) : project.stageManager.getBoundingRectangle();
  if (scope === "all" && (project.stage.length === 0 || targetRectangle.size.x <= 0 || targetRectangle.size.y <= 0)) {
    throw new DesktopMcpRuntimeError("EMPTY_PROJECT", "当前工程没有可导出的舞台对象。");
  }
  throwIfAborted(signal);
  const wasRunning = project.isRunning;
  let blob: Blob | undefined;
  try {
    blob = await GenerateScreenshot.generateFromActiveProject(project, targetRectangle, input.maxDimension);
  } finally {
    if (wasRunning) {
      if (!project.isRunning) project.loop();
    } else if (project.isRunning) {
      project.pause();
    }
  }
  if (!blob) {
    throw new DesktopMcpRuntimeError("IMAGE_EXPORT_FAILED", "原生图像导出器未能生成 PNG。");
  }
  throwIfAborted(signal);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const dimensions = readPngDimensions(bytes);
  return {
    structured: {
      projectId: project.id,
      format,
      scope,
      mimeType: "image/png",
      byteLength: bytes.byteLength,
      ...(dimensions ?? {}),
    },
    content: [{ type: "image", data: bytesToBase64(bytes), mimeType: "image/png" }],
  };
}

const CUSTOM_TOOLS_WITH_REFERENCES = new Set([
  "focus_objects",
  "create_section",
  "move_nodes",
  "delete_edges",
  "create_undirected_edge",
  "reverse_edges",
  "toggle_checkmark",
  "export_tree_text",
]);

async function executeCustomTool(
  project: Project,
  definition: CustomDesktopMcpToolDefinition,
  rawInput: unknown,
  signal: AbortSignal,
): Promise<DesktopMcpToolValue> {
  const input = definition.inputSchema.parse(rawInput);
  return enqueueProjectTask(project, signal, async (taskSignal) => {
    if (CUSTOM_TOOLS_WITH_REFERENCES.has(definition.name)) {
      return withProjectReferences(project, taskSignal, (references) =>
        executeCustomToolWithReferences(project, definition.name, input, references, taskSignal),
      );
    }
    return executeCustomToolWithoutReferences(project, definition.name, input, taskSignal);
  });
}

async function executeBuiltInTool(
  project: Project,
  name: string,
  input: unknown,
  signal: AbortSignal,
): Promise<DesktopMcpToolValue> {
  return enqueueProjectTask(project, signal, (taskSignal) =>
    withProjectReferences(project, taskSignal, async (references) => {
      const host = createLiveProjectBuiltInToolRuntimeHost(project, references);
      const value = await invokeBuiltInTool(name, input, host, { abortSignal: taskSignal });
      return {
        structured: {
          result: value === undefined ? null : value,
        },
      };
    }),
  );
}

async function executeProjectlessCustomTool(
  definition: CustomDesktopMcpToolDefinition,
  rawInput: unknown,
  signal: AbortSignal,
): Promise<DesktopMcpToolValue> {
  const input = definition.inputSchema.parse(rawInput);
  switch (definition.name) {
    case "get_current_project": {
      const project = getActiveProject();
      return { structured: { project: project ? getProjectSummary(project, project.id) : null } };
    }
    case "list_open_projects": {
      const active = getActiveProject();
      const projects = store
        .get(tabsAtom)
        .filter((tab): tab is Project => tab instanceof Project && !tab.closing)
        .map((project) => getProjectSummary(project, active?.id));
      return {
        structured: {
          projects,
          activeProjectId: active?.id ?? null,
        },
      };
    }
    case "switch_project": {
      const project = store
        .get(tabsAtom)
        .find((tab): tab is Project => tab instanceof Project && tab.id === input.projectId && !tab.closing);
      if (!project) {
        throw new DesktopMcpRuntimeError("PROJECT_NOT_FOUND", `没有找到标识为 ${input.projectId} 的已打开工程。`);
      }
      TabWorkspace.focus(project.id);
      return { structured: { project: getProjectSummary(project, project.id) } };
    }
    case "open_project": {
      throwIfAborted(signal);
      const lifecycleTask = enqueueLifecycleTask(signal, () => onOpenFile(undefined, "desktop-mcp"));
      const project = await raceWithAbort(lifecycleTask, signal);
      throwIfAborted(signal);
      if (!(project instanceof Project)) {
        return { structured: { opened: false, cancelled: true, project: null } };
      }
      return {
        structured: {
          opened: true,
          cancelled: false,
          project: getProjectSummary(project, getActiveProject()?.id),
        },
      };
    }
    default:
      throw new DesktopMcpRuntimeError("UNKNOWN_TOOL", `未知桌面端 MCP 工具：${definition.name}`);
  }
}

async function executeProjectLifecycleTool(
  project: Project,
  definition: CustomDesktopMcpToolDefinition,
  rawInput: unknown,
  signal: AbortSignal,
): Promise<DesktopMcpToolValue> {
  definition.inputSchema.parse(rawInput);
  const allowProjectClose = definition.name === "close_project";
  return enqueueProjectTask(
    project,
    signal,
    async (taskSignal) => {
      return enqueueLifecycleTask(taskSignal, async () => {
        throwIfAborted(taskSignal);
        ensureProjectOpen(project);
        if (definition.name === "save_project") {
          try {
            await project.save();
          } catch (error) {
            if (error instanceof Error && error.message === "未选择路径") {
              return {
                structured: {
                  saved: false,
                  cancelled: true,
                  project: getProjectSummary(project, getActiveProject()?.id),
                },
              };
            }
            throw error;
          }
          return {
            structured: {
              saved: true,
              cancelled: false,
              project: getProjectSummary(project, getActiveProject()?.id),
            },
          };
        }
        if (definition.name === "close_project") {
          const projectId = project.id;
          const outcome = await closeProjectTabWithConfirmation(project);
          return {
            structured: {
              closed: outcome === "closed",
              cancelled: outcome === "cancelled",
              projectId,
            },
          };
        }
        throw new DesktopMcpRuntimeError("UNKNOWN_TOOL", `未知工程生命周期工具：${definition.name}`);
      });
    },
    { allowProjectClose },
  );
}

async function executeToolCall(toolName: string, rawInput: unknown, signal: AbortSignal): Promise<DesktopMcpToolValue> {
  const customDefinition = getCustomDesktopMcpTool(toolName);
  if (!customDefinition) {
    if (!getBuiltInToolDefinition(toolName)) {
      throw new DesktopMcpRuntimeError("UNKNOWN_TOOL", `未知桌面端 MCP 工具：${toolName}`);
    }
    const project = requireActiveProject();
    return executeBuiltInTool(project, toolName, rawInput, signal);
  }

  if (!customDefinition.requiresActiveProject) {
    return executeProjectlessCustomTool(customDefinition, rawInput, signal);
  }

  const project = requireActiveProject();
  if (customDefinition.name === "save_project" || customDefinition.name === "close_project") {
    return executeProjectLifecycleTool(project, customDefinition, rawInput, signal);
  }
  return executeCustomTool(project, customDefinition, rawInput, signal);
}

function getZodIssues(error: unknown): unknown[] | undefined {
  if (!(error instanceof Error) || error.name !== "ZodError" || !("issues" in error)) return undefined;
  const issues = (error as Error & { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return undefined;
  return issues.map((issue) => {
    if (issue === null || typeof issue !== "object") return issue;
    const candidate = issue as Record<string, unknown>;
    return {
      code: candidate.code,
      path: candidate.path,
      message: candidate.message,
    };
  });
}

function toErrorResponse(error: unknown, signal: AbortSignal): DesktopMcpResponse {
  if (signal.aborted && signal.reason instanceof DesktopMcpRuntimeError) {
    return {
      ok: false,
      error: {
        code: signal.reason.code,
        message: signal.reason.message,
        ...(signal.reason.details === undefined ? {} : { details: signal.reason.details }),
      },
    };
  }
  if (signal.aborted) {
    return { ok: false, error: { code: "CANCELLED", message: "桌面端 MCP 请求已取消。" } };
  }
  if (error instanceof DesktopMcpRuntimeError) {
    return {
      ok: false,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    };
  }
  const zodIssues = getZodIssues(error);
  if (zodIssues) {
    return {
      ok: false,
      error: {
        code: "INVALID_INPUT",
        message: "工具参数不符合输入 schema。",
        details: { issues: zodIssues },
      },
    };
  }
  const referenceError = classifyBuiltInToolException(error);
  if (referenceError) {
    return {
      ok: false,
      error: {
        code: referenceError.code.toUpperCase(),
        message: referenceError.message,
        details: { ref: referenceError.ref },
      },
    };
  }
  return {
    ok: false,
    error: {
      code: "TOOL_EXECUTION_FAILED",
      message: error instanceof Error ? error.message : "桌面端 MCP 工具执行失败。",
    },
  };
}

async function handleDesktopMcpInvocation(payload: DesktopMcpInvocation) {
  if (payload.kind === "cancel") {
    invocationControllers.get(payload.requestId)?.abort();
    return;
  }

  const controller = new AbortController();
  invocationControllers.set(payload.requestId, controller);
  let response: DesktopMcpResponse;
  try {
    if (payload.operation === "tools/list") {
      response = { ok: true, value: { tools: createDesktopMcpToolList() } };
    } else if (payload.operation === "tools/call" && payload.toolName) {
      response = {
        ok: true,
        value: await executeToolCall(payload.toolName, payload.input ?? {}, controller.signal),
      };
    } else {
      response = {
        ok: false,
        error: {
          code: "INVALID_BRIDGE_REQUEST",
          message: "桌面端 MCP 桥接请求缺少有效的操作或工具名。",
        },
      };
    }
  } catch (error) {
    response = toErrorResponse(error, controller.signal);
  } finally {
    invocationControllers.delete(payload.requestId);
  }

  try {
    await invoke<boolean>("respond_desktop_mcp_request", {
      requestId: payload.requestId,
      response,
    });
  } catch (error) {
    window.dispatchEvent(new ErrorEvent("error", { error }));
  }
}

export function ensureDesktopMcpRuntimeListener(): Promise<void> {
  if (!isTauri()) return Promise.resolve();
  bridgeListenerPromise ??= listen<DesktopMcpInvocation>(DESKTOP_MCP_INVOCATION_EVENT, async ({ payload }) => {
    try {
      await handleDesktopMcpInvocation(payload);
    } catch (error) {
      window.dispatchEvent(new ErrorEvent("error", { error }));
    }
  })
    .then(() => invoke<boolean>("notify_desktop_mcp_frontend_ready"))
    .then(() => undefined);
  return bridgeListenerPromise;
}

export async function getDesktopMcpStatus(): Promise<DesktopMcpStatus | undefined> {
  if (!isTauri()) return undefined;
  return invoke<DesktopMcpStatus>("get_desktop_mcp_status");
}

export const desktopMcpRuntimeTestApi = {
  executeToolCall: (toolName: string, rawInput: unknown, signal = new AbortController().signal) =>
    executeToolCall(toolName, rawInput, signal),
  createDesktopMcpToolList,
  handleDesktopMcpInvocation,
};
