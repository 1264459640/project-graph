import { Project, ProjectState } from "@/core/Project";
import { closeProjectTabWithConfirmation } from "@/core/ProjectClose";
import { TabWorkspace } from "@/core/TabWorkspace";
import { onOpenFile } from "@/core/service/GlobalMenu";
import { Settings } from "@/core/service/Settings";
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
import {
  computeGraphLayout,
  evaluateGraphLayout,
  getGraphLayoutBounds,
  GRAPH_LAYOUT_LABEL_PADDING,
  type GraphLabelMode,
  type GraphLayoutBounds,
  type GraphLayoutDirection,
  type GraphLayoutEdge,
  type GraphLayoutEvaluation,
  type GraphLayoutMetrics,
  type GraphLayoutNode,
  type GraphLayoutOptions,
  type GraphLayoutPoint,
} from "@/core/service/controlService/autoLayoutEngine/graphLayoutEngine";
import { Association } from "@/core/stage/stageObject/abstract/Association";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import type { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { MultiTargetUndirectedEdge } from "@/core/stage/stageObject/association/MutiTargetUndirectedEdge";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { activeResourceTabAtom, store, tabsAtom } from "@/state";
import { Color, Vector } from "@graphif/data-structures";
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
  errorCode?: string | null;
};

export function getDesktopMcpStatusErrorKey(status: DesktopMcpStatus | undefined): string | undefined {
  if (!status?.error) return undefined;
  switch (status.errorCode) {
    case "PORT_CONFLICT":
      return "errors.portConflict";
    case "SERVER_STOPPED":
      return "errors.serverStopped";
    case "STATUS_UNAVAILABLE":
      return "errors.statusUnavailable";
    default:
      return "errors.unknown";
  }
}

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

type LockedTarget = {
  ref: string;
  object: StageObject;
};

function assertUnlockedTargets(project: Project, targets: LockedTarget[], action: string) {
  const locked = targets.find(({ object }) => project.sectionMethods.isObjectBeLockedBySection(object));
  if (!locked) return;
  throw new DesktopMcpRuntimeError("OBJECT_LOCKED", `引用 ${locked.ref} 位于锁定的 Section 中，不能${action}。`);
}

function assertBuiltInToolTargetsUnlocked(
  project: Project,
  name: string,
  input: any,
  references: AIObjectReferenceRegistry,
) {
  const targets: LockedTarget[] = [];
  const seenObjects = new Set<StageObject>();
  const associations = project.stageManager.getAssociations();
  const addTarget = (ref: string, object: StageObject) => {
    if (seenObjects.has(object)) return;
    seenObjects.add(object);
    targets.push({ ref, object });
  };
  const addRef = (ref: string, expectedKind?: "node" | "edge") => {
    addTarget(ref, references.resolve(ref, expectedKind));
  };
  const addDeletionTarget = (entity: Entity) => {
    if (seenObjects.has(entity)) return;
    addTarget(references.getOrCreateRef(entity), entity);
    if (entity instanceof Section) {
      for (const child of entity.children) addDeletionTarget(child);
    }
    for (const association of associations) {
      if (association.associationList.includes(entity)) {
        addTarget(references.getOrCreateRef(association), association);
      }
    }
  };

  switch (name) {
    case "delete_node":
      addDeletionTarget(references.resolve(input.ref, "node") as Entity);
      break;
    case "delete_nodes":
      for (const ref of input.refs) addDeletionTarget(references.resolve(ref, "node") as Entity);
      break;
    case "delete_selected_nodes":
      for (const entity of project.stageManager.getSelectedEntities()) addDeletionTarget(entity);
      break;
    case "delete_all_nodes":
      for (const object of project.stage) {
        addTarget(references.getOrCreateRef(object), object);
      }
      break;
    case "edit_text_node":
    case "edit_image_node":
    case "expand_node_tree_from_node":
    case "breadth_expand_node":
    case "depth_expand_node":
      addRef(input.ref, "node");
      break;
    case "auto_layout_dag":
      for (const ref of input.refs) addRef(ref, "node");
      break;
    case "batch_change_color":
      for (const ref of input.refs) addRef(ref);
      break;
    case "change_edge_text":
      addRef(input.edgeRef, "edge");
      break;
    case "create_edges":
      for (const edge of input.edges) {
        addRef(edge.sourceRef, "node");
        addRef(edge.targetRef, "node");
      }
      break;
    case "sort_selected_nodes_by_x":
    case "sort_selected_nodes_by_y":
      for (const entity of project.stageManager.getSelectedEntities().filter((entity) => entity instanceof TextNode)) {
        addTarget(references.getOrCreateRef(entity), entity);
      }
      break;
    default:
      return;
  }

  assertUnlockedTargets(project, targets, "修改");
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

type LiveGraphNodeInput = {
  id: string;
  entity: Entity;
};

type LiveGraphEdgeInput = {
  id: string;
  edge: LineEdge;
};

type CreateGraphNodeSpec = {
  key: string;
  text: string;
  color?: [number, number, number, number];
};

type CreateGraphEdgeSpec = {
  source: string;
  target: string;
  text?: string;
};

type LiveGraphLayoutSnapshot = {
  layoutNodes: GraphLayoutNode[];
  layoutEdges: GraphLayoutEdge[];
  positions: Record<string, GraphLayoutPoint>;
  options: GraphLayoutOptions;
  labelMode: GraphLabelMode;
  labelCount: number;
  ignoredSelfLoopCount: number;
};

function getGraphLineStyle(): Settings["lineStyle"] {
  return Settings.lineStyle ?? "bezier";
}

function getGraphLabelMode(): GraphLabelMode {
  return getGraphLineStyle() === "bezier" ? "bezier" : "straight";
}

function getReadableEdgeColor(project: Project): Color {
  const background = project.stageStyleManager.currentStyle.Background;
  const luminance = (0.2126 * background.r + 0.7152 * background.g + 0.0722 * background.b) / 255;
  return luminance < 0.5 ? new Color(226, 235, 245, 1) : new Color(30, 41, 59, 1);
}

function buildLiveGraphLayoutSnapshot(
  nodes: LiveGraphNodeInput[],
  edgeItems: LiveGraphEdgeInput[],
  direction: GraphLayoutDirection,
): LiveGraphLayoutSnapshot {
  const layoutNodes: GraphLayoutNode[] = [];
  const positions: Record<string, GraphLayoutPoint> = {};
  const idByUuid = new Map<string, string>();
  for (const { id, entity } of nodes) {
    const rect = entity.collisionBox.getRectangle();
    idByUuid.set(entity.uuid, id);
    layoutNodes.push({ id, width: rect.size.x, height: rect.size.y });
    positions[id] = { x: rect.left, y: rect.top };
  }

  const layoutEdges: GraphLayoutEdge[] = [];
  let labelCount = 0;
  let ignoredSelfLoopCount = 0;
  for (const { id, edge } of edgeItems) {
    const source = idByUuid.get(edge.source.uuid);
    const target = idByUuid.get(edge.target.uuid);
    if (!source || !target) continue;
    if (source === target) {
      ignoredSelfLoopCount++;
      continue;
    }
    let labelWidth: number | undefined;
    let labelHeight: number | undefined;
    if (edge.text.trim() !== "") {
      const size = edge.textRectangle.size;
      if (size.x > 0 && size.y > 0) {
        labelWidth = size.x;
        labelHeight = size.y;
        labelCount++;
      }
    }
    layoutEdges.push({
      id,
      source,
      target,
      labelWidth,
      labelHeight,
      shiftIndex: edge.shiftingIndex ?? 0,
      canonicalReversed: edge.source.uuid > edge.target.uuid,
    });
  }

  const labelMode = getGraphLabelMode();
  return {
    layoutNodes,
    layoutEdges,
    positions,
    options: {
      direction,
      labelMode,
      labelPadding: GRAPH_LAYOUT_LABEL_PADDING,
    },
    labelMode,
    labelCount,
    ignoredSelfLoopCount,
  };
}

function toGraphLayoutMetrics(evaluation: GraphLayoutEvaluation): GraphLayoutMetrics {
  return {
    nodeOverlapCount: evaluation.nodeOverlapCount,
    labelLabelOverlapCount: evaluation.labelLabelOverlapCount,
    labelNodeOverlapCount: evaluation.labelNodeOverlapCount,
    edgeCrossingCount: evaluation.edgeCrossingCount,
    edgeLabelCrossingCount: evaluation.edgeLabelCrossingCount,
    edgeNodeIntersectionCount: evaluation.edgeNodeIntersectionCount,
    width: evaluation.width,
    height: evaluation.height,
    area: evaluation.area,
  };
}

function rectanglesOverlapWithGap(first: Rectangle, second: Rectangle, gap: number): boolean {
  return (
    first.left < second.right + gap &&
    first.right + gap > second.left &&
    first.top < second.bottom + gap &&
    first.bottom + gap > second.top
  );
}

function chooseGraphPlacement(
  project: Project,
  bounds: GraphLayoutBounds,
  obstacles: Rectangle[],
): { left: number; top: number } {
  const viewport = project.renderer.getCoverWorldRectangle();
  let left = viewport.center.x - bounds.width / 2;
  const top = viewport.center.y - bounds.height / 2;
  const placementGap = 160;
  const width = Math.max(bounds.width, 1);
  const height = Math.max(bounds.height, 1);
  for (let attempt = 0; attempt <= obstacles.length; attempt++) {
    const candidate = new Rectangle(new Vector(left, top), new Vector(width, height));
    const blocking = obstacles.filter((rect) => rectanglesOverlapWithGap(candidate, rect, placementGap));
    if (blocking.length === 0) break;
    left = Math.max(...blocking.map((rect) => rect.right)) + placementGap;
  }
  return { left, top };
}

function collectSectionTree(section: Section): Set<Entity> {
  const members = new Set<Entity>();
  const visit = (current: Section) => {
    for (const child of current.children) {
      if (members.has(child)) continue;
      members.add(child);
      if (child instanceof Section) visit(child);
    }
  };
  visit(section);
  return members;
}

function chooseLayoutPlacement(
  project: Project,
  bounds: GraphLayoutBounds,
  movingEntities: Entity[],
  parentSection: Section | null,
): { left: number; top: number } {
  const moving = new Set(movingEntities);
  const excluded = parentSection ? collectSectionTree(parentSection) : new Set<Entity>();
  const obstacles: Rectangle[] = [];
  for (const entity of project.stageManager.getEntities()) {
    if (moving.has(entity) || excluded.has(entity)) continue;
    if (entity instanceof Section && entity.children.some((child) => moving.has(child))) continue;
    const rect = entity.collisionBox.getRectangle();
    if (rect.width <= 0 || rect.height <= 0) continue;
    obstacles.push(rect);
  }
  return chooseGraphPlacement(project, bounds, obstacles);
}

function moveEntitiesToLayoutPositions(
  project: Project,
  placements: Array<{ entity: Entity; target: GraphLayoutPoint }>,
): number {
  let movedCount = 0;
  const previousDepth = project.sectionMoveDepth ?? 0;
  project.sectionMoveDepth = previousDepth + 1;
  try {
    for (const { entity, target } of placements) {
      const rect = entity.collisionBox.getRectangle();
      if (Math.abs(rect.left - target.x) < 0.001 && Math.abs(rect.top - target.y) < 0.001) continue;
      entity.moveTo(new Vector(target.x, target.y));
      movedCount++;
    }
  } finally {
    project.sectionMoveDepth = previousDepth;
  }
  return movedCount;
}

function refreshLayoutSections(project: Project, entities: Entity[]) {
  const sections = new Set<Section>();
  for (const entity of entities) {
    let current = entity.parentSection;
    while (current) {
      sections.add(current);
      current = current.parentSection;
    }
  }
  for (const section of sections) {
    section.adjustLocationAndSize();
  }
  for (const section of sections) {
    project.sectionCollisionSolver?.solveOverlaps(section);
  }
}

async function executeCreateGraph(
  project: Project,
  input: any,
  references: AIObjectReferenceRegistry,
  signal: AbortSignal,
): Promise<DesktopMcpToolValue> {
  throwIfAborted(signal);
  const keySet = new Set<string>();
  for (const node of input.nodes) {
    if (keySet.has(node.key)) {
      throw new DesktopMcpRuntimeError("INVALID_GRAPH", `节点 key 重复：${node.key}`);
    }
    keySet.add(node.key);
  }
  for (let index = 0; index < input.edges.length; index++) {
    const edge = input.edges[index];
    if (!keySet.has(edge.source)) {
      throw new DesktopMcpRuntimeError("INVALID_GRAPH", `第 ${index + 1} 条连线的 source 不存在：${edge.source}`);
    }
    if (!keySet.has(edge.target)) {
      throw new DesktopMcpRuntimeError("INVALID_GRAPH", `第 ${index + 1} 条连线的 target 不存在：${edge.target}`);
    }
    if (edge.source === edge.target) {
      throw new DesktopMcpRuntimeError("INVALID_GRAPH", `第 ${index + 1} 条连线是自环，自动布局暂不支持自环`);
    }
  }

  const obstacles = project.stageManager
    .getEntities()
    .filter((entity) => entity.parentSection === null)
    .map((entity) => entity.collisionBox.getRectangle());
  const createdNodes: Array<{ key: string; node: TextNode }> = input.nodes.map((spec: CreateGraphNodeSpec) => ({
    key: spec.key,
    node: new TextNode(project, {
      text: spec.text,
      color: spec.color ? new Color(...(spec.color as [number, number, number, number])) : Color.Transparent,
    }),
  }));
  const nodeByKey = new Map<string, TextNode>(createdNodes.map((item) => [item.key, item.node]));
  const edgeColor = input.edgeColor
    ? new Color(...(input.edgeColor as [number, number, number, number]))
    : getReadableEdgeColor(project);
  const createdEdges: Array<{
    id: string;
    sourceKey: string;
    targetKey: string;
    text: string;
    edge: LineEdge;
  }> = input.edges.map((spec: CreateGraphEdgeSpec, index: number) => ({
    id: `edge-${index + 1}`,
    sourceKey: spec.source,
    targetKey: spec.target,
    text: spec.text ?? "",
    edge: new LineEdge(project, {
      associationList: [nodeByKey.get(spec.source)!, nodeByKey.get(spec.target)!],
      text: spec.text ?? "",
      color: edgeColor.clone(),
      lineType: Settings.defaultEdgeLineType,
      arrowType: Settings.defaultEdgeArrowType,
    }),
  }));
  const createdObjects: StageObject[] = [];
  let section: Section | undefined;

  try {
    for (const item of createdNodes) {
      project.stageManager.add(item.node, true);
      createdObjects.push(item.node);
    }
    for (const item of createdEdges) {
      project.stageManager.add(item.edge, true);
      createdObjects.push(item.edge);
    }
    project.stageManager.updateReferences();

    const snapshot = buildLiveGraphLayoutSnapshot(
      createdNodes.map(({ key, node }) => ({ id: key, entity: node })),
      createdEdges.map(({ id, edge }) => ({ id, edge })),
      input.direction,
    );
    const layout = computeGraphLayout(snapshot.layoutNodes, snapshot.layoutEdges, {
      ...snapshot.options,
      strategy: input.strategy,
    });
    const placement = chooseGraphPlacement(project, layout.bounds, obstacles);
    const offsetX = placement.left - layout.bounds.x;
    const offsetY = placement.top - layout.bounds.y;
    moveEntitiesToLayoutPositions(
      project,
      createdNodes.map(({ key, node }) => ({
        entity: node,
        target: {
          x: layout.positions[key].x + offsetX,
          y: layout.positions[key].y + offsetY,
        },
      })),
    );

    if (input.sectionTitle !== undefined) {
      section = await project.sectionPackManager.packEntityToSection(createdNodes.map(({ node }) => node));
      if (!section) {
        throw new DesktopMcpRuntimeError("SECTION_CREATION_FAILED", "新图未能打包为 Section；请确认舞台状态后重试。");
      }
      createdObjects.push(section);
      section.rename(input.sectionTitle);
    }
    throwIfAborted(signal);
    project.stageManager.updateReferences();

    const finalSnapshot = buildLiveGraphLayoutSnapshot(
      createdNodes.map(({ key, node }) => ({ id: key, entity: node })),
      createdEdges.map(({ id, edge }) => ({ id, edge })),
      input.direction,
    );
    const finalEvaluation = evaluateGraphLayout(
      finalSnapshot.layoutNodes,
      finalSnapshot.layoutEdges,
      finalSnapshot.positions,
      finalSnapshot.options,
    );
    const finalBounds = getGraphLayoutBounds(
      finalSnapshot.layoutNodes,
      finalSnapshot.layoutEdges,
      finalSnapshot.positions,
      finalSnapshot.options,
    );
    const nodeOutputs = createdNodes.map(({ key, node }) => {
      const rect = node.collisionBox.getRectangle();
      return {
        key,
        ref: references.getOrCreateRef(node),
        x: rect.left,
        y: rect.top,
        width: rect.size.x,
        height: rect.size.y,
      };
    });
    const edgeOutputs = createdEdges.map(({ edge, sourceKey, targetKey, text }) => ({
      ref: references.getOrCreateRef(edge),
      sourceKey,
      targetKey,
      text,
    }));
    const sectionRef = section ? references.getOrCreateRef(section) : null;
    project.historyManager.recordStep();
    return {
      structured: {
        projectId: project.id,
        requestedStrategy: input.strategy,
        strategy: layout.strategy,
        direction: layout.direction,
        labelMode: finalSnapshot.labelMode,
        nodes: nodeOutputs,
        edges: edgeOutputs,
        sectionRef,
        metrics: toGraphLayoutMetrics(finalEvaluation),
        bounds: finalBounds,
      },
    };
  } catch (error) {
    for (const object of [...createdObjects].reverse()) {
      project.stageManager.delete(object);
    }
    project.stageManager.updateReferences();
    throw error;
  }
}

function executeLayoutGraph(project: Project, input: any, references: AIObjectReferenceRegistry): DesktopMcpToolValue {
  const nodeItems: LiveGraphNodeInput[] = input.refs.map((ref: string) => {
    const entity = resolveNodeObject(references, ref);
    if (entity instanceof Section) {
      throw new DesktopMcpRuntimeError("WRONG_OBJECT_TYPE", `引用 ${ref} 是 Section，不能作为布局节点。`);
    }
    return { id: ref, entity };
  });
  const parentSection = nodeItems[0].entity.parentSection;
  if (nodeItems.some(({ entity }) => entity.parentSection !== parentSection)) {
    throw new DesktopMcpRuntimeError(
      "MIXED_CONTAINERS",
      "参与自动布局的节点必须位于同一直属 Section 层级；请按分组分别布局。",
    );
  }
  const locked = nodeItems.find(({ entity }) => project.sectionMethods.isObjectBeLockedBySection(entity));
  if (locked) {
    throw new DesktopMcpRuntimeError("OBJECT_LOCKED", `引用 ${locked.id} 位于锁定的 Section 中，不能移动。`);
  }

  const idByUuid = new Map(nodeItems.map(({ id, entity }) => [entity.uuid, id]));
  const edgeItems: LiveGraphEdgeInput[] = project.stageManager
    .getLineEdges()
    .filter((edge) => idByUuid.has(edge.source.uuid) && idByUuid.has(edge.target.uuid))
    .map((edge) => ({ id: edge.uuid, edge }));
  const beforeSnapshot = buildLiveGraphLayoutSnapshot(nodeItems, edgeItems, input.direction);
  const beforeEvaluation = evaluateGraphLayout(
    beforeSnapshot.layoutNodes,
    beforeSnapshot.layoutEdges,
    beforeSnapshot.positions,
    beforeSnapshot.options,
  );
  const layout = computeGraphLayout(beforeSnapshot.layoutNodes, beforeSnapshot.layoutEdges, {
    ...beforeSnapshot.options,
    strategy: input.strategy,
  });
  const placement = chooseLayoutPlacement(
    project,
    layout.bounds,
    nodeItems.map(({ entity }) => entity),
    parentSection,
  );
  const offsetX = placement.left - layout.bounds.x;
  const offsetY = placement.top - layout.bounds.y;
  const movedCount = moveEntitiesToLayoutPositions(
    project,
    nodeItems.map(({ id, entity }) => ({
      entity,
      target: {
        x: layout.positions[id].x + offsetX,
        y: layout.positions[id].y + offsetY,
      },
    })),
  );
  if (movedCount > 0) {
    refreshLayoutSections(
      project,
      nodeItems.map(({ entity }) => entity),
    );
    project.stageManager.updateReferences();
    project.historyManager.recordStep();
  }

  const afterSnapshot = buildLiveGraphLayoutSnapshot(nodeItems, edgeItems, input.direction);
  const afterEvaluation = evaluateGraphLayout(
    afterSnapshot.layoutNodes,
    afterSnapshot.layoutEdges,
    afterSnapshot.positions,
    afterSnapshot.options,
  );
  const afterBounds = getGraphLayoutBounds(
    afterSnapshot.layoutNodes,
    afterSnapshot.layoutEdges,
    afterSnapshot.positions,
    afterSnapshot.options,
  );
  return {
    structured: {
      projectId: project.id,
      requestedStrategy: input.strategy,
      strategy: layout.strategy,
      direction: layout.direction,
      labelMode: afterSnapshot.labelMode,
      nodeCount: nodeItems.length,
      edgeCount: afterSnapshot.layoutEdges.length,
      ignoredSelfLoopCount: afterSnapshot.ignoredSelfLoopCount,
      movedCount,
      before: toGraphLayoutMetrics(beforeEvaluation),
      after: toGraphLayoutMetrics(afterEvaluation),
      bounds: afterBounds,
    },
  };
}

function executeCheckLayout(project: Project, input: any, references: AIObjectReferenceRegistry): DesktopMcpToolValue {
  const nodeItems: LiveGraphNodeInput[] = input.refs
    ? input.refs.map((ref: string) => {
        const entity = resolveNodeObject(references, ref);
        if (entity instanceof Section) {
          throw new DesktopMcpRuntimeError("WRONG_OBJECT_TYPE", `引用 ${ref} 是 Section，不能作为布局节点。`);
        }
        return { id: ref, entity };
      })
    : project.stageManager
        .getEntities()
        .filter((entity) => !(entity instanceof Section))
        .map((entity) => ({ id: references.getOrCreateRef(entity), entity }));
  const idByUuid = new Map(nodeItems.map(({ id, entity }) => [entity.uuid, id]));
  const edgeItems: LiveGraphEdgeInput[] = project.stageManager
    .getLineEdges()
    .filter((edge) => idByUuid.has(edge.source.uuid) && idByUuid.has(edge.target.uuid))
    .map((edge) => ({ id: references.getOrCreateRef(edge), edge }));
  const snapshot = buildLiveGraphLayoutSnapshot(nodeItems, edgeItems, "horizontal");
  const evaluation = evaluateGraphLayout(
    snapshot.layoutNodes,
    snapshot.layoutEdges,
    snapshot.positions,
    snapshot.options,
  );
  return {
    structured: {
      projectId: project.id,
      scope: input.refs ? "refs" : "all",
      lineStyle: getGraphLineStyle(),
      labelMode: snapshot.labelMode,
      nodeCount: nodeItems.length,
      edgeCount: snapshot.layoutEdges.length,
      labelCount: snapshot.labelCount,
      ignoredSelfLoopCount: snapshot.ignoredSelfLoopCount,
      metrics: toGraphLayoutMetrics(evaluation),
      conflicts: {
        nodeOverlaps: evaluation.nodeOverlaps,
        labelLabelOverlaps: evaluation.labelLabelOverlaps,
        labelNodeOverlaps: evaluation.labelNodeOverlaps,
        edgeCrossings: evaluation.edgeCrossings,
        edgeLabelCrossings: evaluation.edgeLabelCrossings,
        edgeNodeIntersections: evaluation.edgeNodeIntersections,
      },
    },
  };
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
    case "create_graph":
      return executeCreateGraph(project, input, references, signal);
    case "layout_graph":
      return executeLayoutGraph(project, input, references);
    case "check_layout":
      return executeCheckLayout(project, input, references);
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
      assertUnlockedTargets(
        project,
        entities.map((entity) => ({ ref: references.getOrCreateRef(entity), object: entity })),
        "重新分组",
      );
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
      const entities: ConnectableEntity[] = input.refs.map((ref: string) => resolveConnectableObject(references, ref));
      assertUnlockedTargets(
        project,
        entities.map((entity, index) => ({ ref: input.refs[index], object: entity })),
        "添加连线",
      );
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
      const edges: LineEdge[] = input.refs.map((ref: string) => {
        const edge = resolveEdgeObject(references, ref);
        if (!(edge instanceof LineEdge)) {
          throw new DesktopMcpRuntimeError("WRONG_EDGE_TYPE", `引用 ${ref} 不是有向 LineEdge，不能反转方向。`);
        }
        return edge;
      });
      assertUnlockedTargets(
        project,
        edges.map((edge, index) => ({ ref: input.refs[index], object: edge })),
        "反转",
      );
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
      assertUnlockedTargets(project, [{ ref: input.ref, object: node }], "修改");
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
  "create_graph",
  "layout_graph",
  "check_layout",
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
  rawInput: unknown,
  signal: AbortSignal,
): Promise<DesktopMcpToolValue> {
  const definition = getBuiltInToolDefinition(name);
  if (!definition) {
    throw new DesktopMcpRuntimeError("UNKNOWN_TOOL", `未知桌面端 MCP 工具：${name}`);
  }
  const input = definition.inputSchema.parse(rawInput);
  return enqueueProjectTask(project, signal, (taskSignal) =>
    withProjectReferences(project, taskSignal, async (references) => {
      assertBuiltInToolTargetsUnlocked(project, name, input, references);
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
    if (Settings.aiDesktopMcpEnabled === false) {
      response = {
        ok: false,
        error: {
          code: "DESKTOP_MCP_DISABLED",
          message: "桌面端 MCP 已在设置中停用。请在 Project Graph 的 AI → MCP 设置中重新启用。",
        },
      };
    } else if (payload.operation === "tools/list") {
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

export async function setDesktopMcpEnabled(enabled: boolean): Promise<DesktopMcpStatus | undefined> {
  if (!isTauri()) return undefined;
  return invoke<DesktopMcpStatus>("set_desktop_mcp_enabled", { enabled });
}

export const desktopMcpRuntimeTestApi = {
  executeToolCall: (toolName: string, rawInput: unknown, signal = new AbortController().signal) =>
    executeToolCall(toolName, rawInput, signal),
  createDesktopMcpToolList,
  handleDesktopMcpInvocation,
};
