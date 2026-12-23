import { Project, service } from "@/core/Project";
import type { Service } from "@/core/interfaces/Service";
import { UserState } from "@/core/service/UserState";
import type { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { Vector } from "@graphif/data-structures";
import { deserialize, serialize } from "@graphif/serializer";
import { toast } from "sonner";
import {
  createCollabEditRequest,
  createCollabRoom,
  downloadCollabAttachment,
  getCollabUploadProgress,
  joinCollabRoom,
  listCollabAttachments,
  reconcileCollabRoom,
  resolveCollabConflicts,
  resolveCollabEditRequest,
  setCollabMemberRole,
  updateCollabRoom,
  uploadCollabAttachment,
} from "./CollabApi";
import { CollabCheckpointStore } from "./CollabCheckpointStore";
import { LocalSaveQueue } from "./CollabLocalWorkspace";
import { chunkCollabObjectIds } from "./CollabLimits";
import { LatestThrottle, normalizeMovePreviewItems } from "./CollabRealtime";
import { resolveCollabHttpBase } from "./CollabTransport";
import type {
  ChatMessage,
  CollabMember,
  CollabPresence,
  CollabRole,
  CreateRoomResponse,
  EditRequest,
  ElementLock,
  JoinRoomParams,
  JoinRoomResponse,
  MergeConflict,
  MovePreviewRect,
  RoomSettingsInput,
  RoomSummary,
  ServerCapabilities,
  ServerToClientMessage,
  UndoState,
} from "./CollabProtocol";
import { CollabTransport, deriveCollabHttpBase, setActiveCollabHttpBase } from "./CollabTransport";
import {
  cloneStageMap,
  diffStageMap,
  emptyStageMap,
  patchStageMap,
  planStageMapApply,
  stageArrayToMap,
  stageMapToArray,
  type StageMapDoc,
} from "./stageMap";
import {
  changedStagePaths,
  deepEqual,
  diffStageMapsAsConflicts,
  mergeStageMaps,
  objectIdsFromPaths,
  setConflictLocalValue,
  setPathValue,
} from "./stageMerge";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type CollaborationStatus = "idle" | "connecting" | "synced" | "disconnected" | "error";

export type ConflictViewMode = "overlay" | "local" | "server";

export type ConflictBadgeRect = {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type CreateRoomProgress = {
  progress: number;
  message: string;
  status: "running" | "success" | "error";
};

export type CreateRoomProgressHandler = (progress: CreateRoomProgress) => void;

export type CollabStateSnapshot = {
  status: CollaborationStatus;
  roomId: string | null;
  inviteCode: string | null;
  version: number;
  role: CollabRole | null;
  /** 账号级成员（权限） */
  members: CollabMember[];
  /** 连接级在线列表（同用户多端各一条） */
  presences: CollabPresence[];
  userId: string | null;
  sessionId: string | null;
  room: RoomSummary | null;
  editRequests: EditRequest[];
  conflicts: MergeConflict[];
  locks: ElementLock[];
};

export type RemoteCursor = {
  sessionId: string;
  x: number;
  y: number;
};

export type RemoteCursorChat = RemoteCursor & {
  text: string;
};

export type RemoteViewport = {
  sessionId: string;
  x: number;
  y: number;
  scale: number;
  width?: number;
  height?: number;
};

export type RemoteViewportWithPresence = RemoteViewport & {
  name: string;
  color: string;
};

export type RemoteMovePreview = {
  sessionId: string;
  items: MovePreviewRect[];
  updatedAt: number;
};

export type RemoteMovePreviewWithPresence = RemoteMovePreview & {
  name: string;
  color: string;
};

type LocalViewport = { x: number; y: number; scale: number; width?: number; height?: number };
type OutgoingCursor = { x: number; y: number; chatText: string | null };

const CURSOR_SEND_INTERVAL_MS = 33;
const CURSOR_CHAT_TIMEOUT_MS = 5_000;
const VIEWPORT_SEND_INTERVAL_MS = 33;
const PREVIEW_SEND_INTERVAL_MS = 33;
const PREVIEW_TTL_MS = 2_500;

/** 根据已保存的账户服务器配置设置协作 HTTP 地址 */
export async function prepareCollabServerBase(): Promise<string> {
  const [session, config] = await Promise.all([UserState.getSession(), UserState.getServerConfig()]);
  const apiBase = session?.serverApiBaseUrl || config.apiBaseUrl;
  const base = deriveCollabHttpBase(apiBase, config.collabBaseUrl);
  setActiveCollabHttpBase(base);
  return base;
}

@service("collaboration")
export class CollaborationService implements Service {
  private transport = new CollabTransport();
  private roomId: string | null = null;
  private inviteCode: string | null = null;
  private version = 0;
  private ackMap: StageMapDoc = emptyStageMap();
  private appliedMap: StageMapDoc = emptyStageMap();
  private applyingRemote = false;
  private role: CollabRole | null = null;
  private members: CollabMember[] = [];
  private presences: CollabPresence[] = [];
  private status: CollaborationStatus = "idle";
  private inFlightOpId: string | null = null;
  private dirty = false;
  private conflicts: MergeConflict[] = [];
  private conflictViewMode: ConflictViewMode = "overlay";
  private conflictBadgeRects: ConflictBadgeRect[] = [];
  private locks: ElementLock[] = [];
  private lockRenewTimer: ReturnType<typeof setInterval> | null = null;
  private lastLockedSelection: string[] = [];
  private lockRequestSeq = 0;
  private pendingLockRequests = new Map<string, string[]>();
  private serverCapabilities: Required<ServerCapabilities> = {
    locks: false,
    reconcile: false,
    undoStack: false,
  };
  private ownUndoState: UndoState = { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0 };
  private undoRequestSeq = 0;
  private readonly recentErrorToasts = new Map<string, number>();
  private lastReadOnlyToastAt = 0;
  private pendingRemoteOps: Array<Extract<ServerToClientMessage, { type: "op" }>> = [];
  private baseTags: string[] = [];
  private baseReferences: Project["references"] = { sections: {}, files: [] };
  private reconciling = false;
  private lockInterval: ReturnType<typeof setInterval> | null = null;
  private readonly handleWindowBlur = () => {
    this.clearCursorPresence();
    this.clearInteractionPreview();
    if (this.isActive) this.persistCheckpoint();
    this.releaseSelectionLocks();
  };
  private readonly handleVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      this.clearCursorPresence();
      this.clearInteractionPreview();
      if (this.isActive) this.persistCheckpoint(true);
      this.releaseSelectionLocks();
    }
  };
  private readonly handlePageHide = () => {
    this.clearCursorPresence();
    this.clearInteractionPreview();
    if (this.isActive) this.persistCheckpoint(true);
    this.releaseSelectionLocks();
  };
  private readonly handlePointerUp = () => {
    this.cursorThrottle.flush();
    this.clearInteractionPreview();
    this.syncSelectionLocks(false);
  };
  private checkpointTimer: ReturnType<typeof setTimeout> | null = null;
  private checkpointDirty = false;
  private localSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private deferLocalSaveForAttachments = false;
  private readonly localSaveQueue: LocalSaveQueue;
  private userId: string | null = null;
  private sessionId: string | null = null;
  private room: RoomSummary | null = null;
  private editRequests: EditRequest[] = [];
  private chats: ChatMessage[] = [];
  private readonly remoteCursors = new Map<string, RemoteCursor>();
  private readonly remoteCursorChats = new Map<string, RemoteCursorChat>();
  private readonly remoteViewports = new Map<string, RemoteViewport>();
  private readonly remoteMovePreviews = new Map<string, RemoteMovePreview>();
  private viewportTimer: ReturnType<typeof setInterval> | null = null;
  private lastSentViewport: LocalViewport | null = null;
  private readonly cursorThrottle = new LatestThrottle<OutgoingCursor>(CURSOR_SEND_INTERVAL_MS, (cursor) => {
    this.sendCursorPayload(cursor);
  });
  private readonly previewThrottle = new LatestThrottle<MovePreviewRect[]>(PREVIEW_SEND_INTERVAL_MS, (items) => {
    this.sendMovePreview(items);
  });
  private previewActive = false;
  private lastLocalCursor: RemoteCursor | null = null;
  private cursorChatInput: HTMLInputElement | null = null;
  private cursorChatTimeout: ReturnType<typeof setTimeout> | null = null;
  private sessionToken: string | null = null;
  private attachmentSync: Promise<void> = Promise.resolve();
  private readonly syncedAttachments = new Map<string, Blob>();
  private readonly pendingAttachmentDownloads = new Map<string, Promise<void>>();

  constructor(private readonly project: Project) {
    this.localSaveQueue = new LocalSaveQueue({
      isBusy: () => this.project.isSaving,
      save: async () => {
        if (this.project.uri.scheme !== "file") return;
        await this.project.save({ includeThumbnail: false });
      },
      onError: (error) => {
        toast.error(`保存本地协作画布失败：${error instanceof Error ? error.message : String(error)}`);
      },
    });
    this.project.on("stage-commit", () => {
      void this.onLocalCommit();
    });
    this.project.on("attachment-add", () => {
      if (!this.isActive) return;
      this.scheduleLocalSave();
      void this.queueAttachmentSync().catch((error) => {
        toast.error(`上传附件失败：${error instanceof Error ? error.message : String(error)}`);
      });
    });
    this.project.canvas.element.addEventListener("pointermove", this.handlePointerMove);
    this.project.canvas.element.addEventListener("pointerleave", this.handlePointerLeave);
    this.project.canvas.element.addEventListener("pointerdown", this.handlePointerDown, true);
    this.project.canvas.element.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("blur", this.handleWindowBlur);
    window.addEventListener("pagehide", this.handlePageHide);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
  }

  get isActive() {
    return this.roomId !== null && this.status !== "idle";
  }

  get currentRoomId() {
    return this.roomId;
  }

  get currentInviteCode() {
    return this.inviteCode;
  }

  get currentRole() {
    return this.role;
  }

  get currentMembers() {
    return this.members;
  }

  get currentPresences() {
    return this.presences;
  }

  get currentStatus() {
    return this.status;
  }

  get currentVersion() {
    return this.version;
  }

  get canUndo() {
    return this.serverCapabilities.undoStack ? this.ownUndoState.canUndo : true;
  }

  get canRedo() {
    return this.serverCapabilities.undoStack ? this.ownUndoState.canRedo : true;
  }

  getUndoState(): UndoState {
    return { ...this.ownUndoState };
  }

  requestUndo() {
    if (!this.isActive || !this.serverCapabilities.undoStack) {
      this.project.historyManager.undo();
      return;
    }
    if (!this.transport.connected) {
      toast.message("协作连接已断开，暂时无法撤销");
      return;
    }
    if (!this.ownUndoState.canUndo) {
      toast.message("没有可撤销的自身操作");
      return;
    }
    this.transport.send({ type: "undo", requestId: `undo-${++this.undoRequestSeq}` });
  }

  requestRedo() {
    if (!this.isActive || !this.serverCapabilities.undoStack) {
      this.project.historyManager.redo();
      return;
    }
    if (!this.transport.connected) {
      toast.message("协作连接已断开，暂时无法重做");
      return;
    }
    if (!this.ownUndoState.canRedo) {
      toast.message("没有可重做的自身操作");
      return;
    }
    this.transport.send({ type: "redo", requestId: `redo-${++this.undoRequestSeq}` });
  }

  get currentUserId() {
    return this.userId;
  }

  get currentSessionId() {
    return this.sessionId;
  }

  getRemoteCursors(): RemoteCursor[] {
    return [...this.remoteCursors.values()];
  }

  getRemoteCursorChats(): RemoteCursorChat[] {
    return [...this.remoteCursorChats.values()];
  }

  getRemoteViewports(): RemoteViewportWithPresence[] {
    const result: RemoteViewportWithPresence[] = [];
    for (const viewport of this.remoteViewports.values()) {
      const presence = this.presences.find((p) => p.sessionId === viewport.sessionId);
      result.push({
        ...viewport,
        name: presence?.name || presence?.email || "协作者",
        color: presence?.color || "#3b82f6",
      });
    }
    return result;
  }

  getRemoteMovePreviews(): RemoteMovePreviewWithPresence[] {
    const now = Date.now();
    const result: RemoteMovePreviewWithPresence[] = [];
    for (const [sessionId, preview] of this.remoteMovePreviews) {
      if (now - preview.updatedAt > PREVIEW_TTL_MS) {
        this.remoteMovePreviews.delete(sessionId);
        continue;
      }
      const presence = this.presences.find((p) => p.sessionId === sessionId);
      result.push({
        ...preview,
        name: presence?.name || presence?.email || "协作者",
        color: presence?.color || "#3b82f6",
      });
    }
    return result;
  }

  broadcastMovePreview(entities: readonly Entity[]) {
    if (!this.isActive || !this.transport.connected || !this.canEdit) return;
    const items = normalizeMovePreviewItems(
      entities.map((entity) => {
        const rect = entity.collisionBox.getRectangle();
        return {
          uuid: String(entity.uuid),
          x: rect.location.x,
          y: rect.location.y,
          width: rect.size.x,
          height: rect.size.y,
        };
      }),
    );
    if (items.length === 0) return;
    this.previewActive = true;
    this.previewThrottle.push(items);
  }

  clearInteractionPreview() {
    this.previewThrottle.cancel();
    if (!this.previewActive) return;
    this.previewActive = false;
    if (this.isActive && this.transport.connected) {
      this.sendMovePreview([]);
    }
  }

  private sendMovePreview(items: MovePreviewRect[]) {
    if (!this.isActive || !this.transport.connected) return;
    this.transport.send({ type: "preview", kind: "move", items });
  }

  getChats(): ChatMessage[] {
    return [...this.chats];
  }

  getEditRequests(): EditRequest[] {
    return [...this.editRequests];
  }

  getCurrentRoom(): RoomSummary | null {
    return this.room;
  }

  getConflicts(): MergeConflict[] {
    return [...this.conflicts];
  }

  getConflictViewMode(): ConflictViewMode {
    return this.conflictViewMode;
  }

  setConflictViewMode(mode: ConflictViewMode) {
    if (this.conflictViewMode === mode) return;
    this.conflictViewMode = mode;
    this.project.emit("collab-conflict-mode", mode);
    this.project.loop();
  }

  setConflictBadgeRects(rects: ConflictBadgeRect[]) {
    this.conflictBadgeRects = rects;
  }

  private readonly handlePointerDown = (event: PointerEvent) => {
    if (!this.isActive || this.conflictBadgeRects.length === 0) return;
    const viewLocation = this.project.canvas.clientToView(event.clientX, event.clientY);
    const hit = this.conflictBadgeRects.find(
      (rect) =>
        viewLocation.x >= rect.x &&
        viewLocation.x <= rect.x + rect.width &&
        viewLocation.y >= rect.y &&
        viewLocation.y <= rect.y + rect.height,
    );
    if (!hit) return;
    const conflict = this.conflicts.find((item) => item.key === hit.key) ?? this.conflicts[0];
    if (!conflict) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.project.emit("collab-conflict-focus", conflict);
  };

  getLocks(): ElementLock[] {
    return [...this.locks];
  }

  getLockForObject(objectId: string): ElementLock | null {
    return this.locks.find((lock) => lock.objectId === objectId && lock.sessionId !== this.sessionId) ?? null;
  }

  hasUnresolvedConflicts() {
    return this.conflicts.length > 0;
  }

  getBoundRoom() {
    return this.project.metadata.collab ?? null;
  }

  private emitConflicts() {
    this.project.emit("collab-conflicts", this.getConflicts());
    this.emitState();
  }

  private emitLocks() {
    this.project.emit("collab-locks", this.getLocks());
    this.project.loop();
  }

  private persistCheckpoint(immediate = false) {
    if (!this.roomId || !this.userId) return;
    this.checkpointDirty = true;
    if (immediate) {
      this.flushCheckpoint();
      return;
    }
    if (this.checkpointTimer) return;
    this.checkpointTimer = setTimeout(() => {
      this.checkpointTimer = null;
      this.flushCheckpoint();
    }, 1200);
  }

  private flushCheckpoint() {
    if (this.checkpointTimer) {
      clearTimeout(this.checkpointTimer);
      this.checkpointTimer = null;
    }
    if (!this.checkpointDirty || !this.roomId || !this.userId) return;
    this.checkpointDirty = false;
    const serverBase = resolveCollabHttpBase();
    void CollabCheckpointStore.save(this.userId, serverBase, this.roomId, {
      baseVersion: this.version,
      baseMap: cloneStageMap(this.ackMap),
      localMap: cloneStageMap(this.snapshotMap()),
      conflicts: this.getConflicts(),
      baseTags: [...this.baseTags],
      baseReferences: structuredClone(this.baseReferences),
      updatedAt: Date.now(),
    }).catch((error) => {
      toast.error(`保存协作检查点失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }

  private scheduleLocalSave() {
    if (this.project.uri.scheme !== "file" || this.deferLocalSaveForAttachments) return;
    if (this.localSaveTimer) clearTimeout(this.localSaveTimer);
    this.localSaveTimer = setTimeout(() => {
      this.localSaveTimer = null;
      void this.saveLocalProjectNow();
    }, 1500);
  }

  async saveLocalProjectNow(): Promise<boolean> {
    if (this.project.uri.scheme !== "file") return false;
    return this.localSaveQueue.request();
  }

  async flushLocalSave(): Promise<void> {
    if (this.localSaveTimer) {
      clearTimeout(this.localSaveTimer);
      this.localSaveTimer = null;
    }
    if (this.project.uri.scheme !== "file") return;
    await this.localSaveQueue.flush();
  }

  private async bindRoomMetadata(roomId: string, roomCode?: string) {
    const existing = this.project.metadata.collab;
    if (existing && existing.roomId === roomId) {
      this.project.metadata.collab = { ...existing, roomCode: roomCode ?? existing.roomCode };
    } else {
      this.project.metadata.collab = {
        roomId,
        roomCode,
        serverBase: resolveCollabHttpBase(),
        boundAt: Date.now(),
      };
    }
  }

  private ensureConflictsVisible() {
    if (this.conflicts.length === 0) return;
    const first = this.conflicts[0];
    this.project.emit("collab-conflict-focus", first);
    void import("@/sub/CollaborationWindow")
      .then(({ default: CollaborationWindow }) => CollaborationWindow.open())
      .catch((error) => {
        toast.error(`打开冲突面板失败：${error instanceof Error ? error.message : String(error)}`);
      });
  }

  private viewCanvasProps(conflicts: MergeConflict[] = this.conflicts) {
    let tags = [...this.baseTags];
    let references = structuredClone(this.baseReferences);
    for (const conflict of conflicts) {
      if (conflict.path === "tags" && Array.isArray(conflict.localValue)) {
        tags = conflict.localValue.filter((item): item is string => typeof item === "string");
      } else if (conflict.path === "references" && conflict.localValue && typeof conflict.localValue === "object") {
        references = structuredClone(conflict.localValue) as Project["references"];
      }
    }
    return { tags, references };
  }

  openCursorChat() {
    if (!this.isActive || !this.transport.connected || this.cursorChatInput) return;
    const location = this.lastLocalCursor ?? this.project.renderer.transformView2World(new Vector(0, 0));
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 200;
    input.placeholder = "说点什么...";
    input.setAttribute("aria-label", "协作光标聊天");
    Object.assign(input.style, {
      position: "fixed",
      zIndex: "60",
      width: "180px",
      height: "28px",
      padding: "0 8px",
      border: "2px solid currentColor",
      borderRadius: "4px",
      color: this.selfPresence?.color ?? "#3b82f6",
      background: "var(--background)",
      outline: "none",
      fontSize: "12px",
    });
    document.body.append(input);
    this.cursorChatInput = input;
    this.positionCursorChatInput(location);
    input.addEventListener("input", this.handleCursorChatInput);
    input.addEventListener("keydown", this.handleCursorChatKeydown);
    this.sendCursorChat(input.value, location);
    this.resetCursorChatTimeout();
    requestAnimationFrame(() => input.focus());
  }

  get canEdit() {
    return this.role === "owner" || this.role === "editor";
  }

  get isReadOnlyCollaborator() {
    return this.isActive && !this.canEdit;
  }

  ensureLocalEditAllowed(): boolean {
    if (!this.isReadOnlyCollaborator) return true;
    const now = Date.now();
    if (now - this.lastReadOnlyToastAt > 1000) {
      this.lastReadOnlyToastAt = now;
      toast.error("当前为只读权限，无法编辑");
    }
    return false;
  }

  getState(): CollabStateSnapshot {
    return {
      status: this.status,
      roomId: this.roomId,
      inviteCode: this.inviteCode,
      version: this.version,
      role: this.role,
      members: [...this.members],
      presences: [...this.presences],
      userId: this.userId,
      sessionId: this.sessionId,
      room: this.room,
      editRequests: [...this.editRequests],
      conflicts: this.getConflicts(),
      locks: this.getLocks(),
    };
  }

  private emitChats() {
    this.project.emit("collab-chats", this.getChats());
  }

  private resetRoomRuntimeState() {
    this.cursorThrottle.cancel();
    this.previewThrottle.cancel();
    this.previewActive = false;
    this.remoteMovePreviews.clear();
    this.remoteViewports.clear();
    this.chats = [];
    this.editRequests = [];
    this.room = null;
    this.lastSentViewport = null;
    this.conflicts = [];
    this.locks = [];
    this.lastLockedSelection = [];
    this.pendingLockRequests.clear();
    this.serverCapabilities = { locks: false, reconcile: false, undoStack: false };
    this.ownUndoState = { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0 };
    this.recentErrorToasts.clear();
    this.pendingRemoteOps = [];
    this.stopLockRenewal();
  }

  private stopLockRenewal() {
    if (this.lockRenewTimer) {
      clearInterval(this.lockRenewTimer);
      this.lockRenewTimer = null;
    }
    if (this.lockInterval) {
      clearInterval(this.lockInterval);
      this.lockInterval = null;
    }
  }

  private emitState() {
    this.project.emit("collab-state", this.getState());
  }

  private setStatus(status: CollaborationStatus) {
    this.status = status;
    this.project.emit("collab-status", status);
    this.emitState();
  }

  private snapshotMap(): StageMapDoc {
    return stageArrayToMap(serialize(this.project.stage) as unknown[]);
  }

  private attachmentIdsInStage(doc: StageMapDoc): Set<string> {
    const attachmentIds = new Set<string>();
    const visit = (value: unknown) => {
      if (Array.isArray(value)) {
        value.forEach(visit);
      } else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value)) {
          if (key === "attachmentId" && typeof item === "string" && item) attachmentIds.add(item);
          else visit(item);
        }
      }
    };
    visit(doc);
    return attachmentIds;
  }

  private async syncAttachments(
    onProgress?: (doneBytes: number, totalBytes: number, doneCount: number, totalCount: number) => void,
  ) {
    if (!this.roomId || !this.sessionToken) return;
    const pending = [...this.project.attachments.entries()].filter(
      ([id, blob]) => this.syncedAttachments.get(id) !== blob,
    );
    if (pending.length === 0) return;
    const totalBytes = pending.reduce((sum, [, blob]) => sum + Math.max(blob.size, 1), 0);
    let doneBytes = 0;
    let doneCount = 0;
    onProgress?.(0, totalBytes, 0, pending.length);
    await Promise.all(
      pending.map(async ([attachmentId, blob]) => {
        await uploadCollabAttachment(this.sessionToken!, this.roomId!, attachmentId, blob);
        this.syncedAttachments.set(attachmentId, blob);
        doneBytes += Math.max(blob.size, 1);
        doneCount += 1;
        onProgress?.(doneBytes, totalBytes, doneCount, pending.length);
      }),
    );
  }

  private queueAttachmentSync(
    onProgress?: (doneBytes: number, totalBytes: number, doneCount: number, totalCount: number) => void,
  ): Promise<void> {
    const next = this.attachmentSync.then(() => this.syncAttachments(onProgress));
    this.attachmentSync = next.catch(() => undefined);
    return next;
  }

  async waitForPendingAttachments(): Promise<void> {
    while (this.pendingAttachmentDownloads.size > 0) {
      await Promise.allSettled([...this.pendingAttachmentDownloads.values()]);
    }
  }

  private async downloadAttachments(attachmentIds: Iterable<string>) {
    if (!this.roomId || !this.sessionToken) return;
    const roomId = this.roomId;
    const sessionToken = this.sessionToken;
    const tasks: Promise<void>[] = [];
    for (const attachmentId of new Set(attachmentIds)) {
      if (this.project.attachments.has(attachmentId)) continue;
      const existing = this.pendingAttachmentDownloads.get(attachmentId);
      if (existing) {
        tasks.push(existing);
        continue;
      }
      const task = (async () => {
        const blob = await downloadCollabAttachment(sessionToken, roomId, attachmentId);
        this.project.attachments.set(attachmentId, blob);
        this.syncedAttachments.set(attachmentId, blob);
        for (const object of this.project.stage) {
          const candidate = object as unknown as { attachmentId?: unknown; ensureLoaded?: () => void };
          if (candidate.attachmentId === attachmentId && typeof candidate.ensureLoaded === "function") {
            candidate.ensureLoaded();
          }
        }
      })().finally(() => {
        this.pendingAttachmentDownloads.delete(attachmentId);
      });
      this.pendingAttachmentDownloads.set(attachmentId, task);
      tasks.push(task);
    }
    if (tasks.length === 0) return;
    await Promise.all(tasks);
    this.project.loop();
    this.scheduleLocalSave();
  }

  private materializeSerialized(value: unknown, instances: Map<string, Project["stage"][number]>): unknown {
    if (Array.isArray(value)) return value.map((item) => this.materializeSerialized(item, instances));
    if (!isPlainObject(value)) return value;
    if ("$u" in value && typeof value.$u === "string" && Object.keys(value).length === 1) {
      const target = instances.get(value.$u);
      if (!target) throw new Error(`Unknown uuid reference: ${value.$u}`);
      return target;
    }
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      result[key] =
        key === "customData" && value._ === "ExtensionEntity"
          ? structuredClone(child)
          : this.materializeSerialized(child, instances);
    }
    return result;
  }

  private serializedRefsReady(
    value: unknown,
    instances: Map<string, Project["stage"][number]>,
    doc: StageMapDoc,
  ): boolean {
    if (Array.isArray(value)) return value.every((item) => this.serializedRefsReady(item, instances, doc));
    if (!isPlainObject(value)) return true;
    if ("$u" in value && typeof value.$u === "string" && Object.keys(value).length === 1) {
      return instances.has(value.$u) || !(value.$u in doc.objects);
    }
    return Object.entries(value).every(([key, child]) => {
      if (key === "customData" && value._ === "ExtensionEntity") return true;
      return this.serializedRefsReady(child, instances, doc);
    });
  }

  private applySerializedFieldsToInstance(
    existing: Project["stage"][number],
    prevSerialized: unknown,
    nextSerialized: Record<string, unknown>,
    converted: Record<string, unknown>,
  ) {
    const temp = deserialize([converted], this.project)[0] as Record<string, unknown>;
    const prevObject = isPlainObject(prevSerialized) ? prevSerialized : {};
    const keys = new Set([...Object.keys(prevObject), ...Object.keys(nextSerialized)]);
    for (const key of keys) {
      if (key === "_" || key === "uuid") continue;
      if (deepEqual(prevObject[key], nextSerialized[key])) continue;
      const value = temp[key];
      if (value === undefined) delete (existing as unknown as Record<string, unknown>)[key];
      else (existing as unknown as Record<string, unknown>)[key] = value;
    }
    const disposable = temp as { dispose?: () => Promise<void> | void };
    if (typeof disposable.dispose === "function") {
      void Promise.resolve(disposable.dispose()).catch((error) => {
        console.warn("[collab] 释放临时对象失败", error);
      });
    }
  }

  private applyStageMapFull(
    doc: StageMapDoc,
    selected: Set<string>,
    tags?: string[],
    references?: Project["references"],
    updateAck = true,
  ) {
    const oldStage = this.project.stage;
    const array = stageMapToArray(doc);
    this.project.stage = deserialize(structuredClone(array), this.project);
    const nextSet = new Set(this.project.stage);
    for (const oldObject of oldStage) {
      if (nextSet.has(oldObject)) continue;
      const disposable = oldObject as { dispose?: () => Promise<void> | void };
      if (typeof disposable.dispose === "function") {
        void Promise.resolve(disposable.dispose()).catch((error) => {
          console.warn("[collab] 释放旧对象失败", error);
        });
      }
    }
    if (selected.size > 0) {
      for (const object of this.project.stageManager.getStageObjects()) {
        if (selected.has(String(object.uuid))) object.isSelected = true;
      }
    }
    if (tags) this.project.tags = tags;
    if (references) this.project.references = references;
    this.project.stageManager.updateReferences();
    this.appliedMap = cloneStageMap(doc);
    if (updateAck) this.ackMap = cloneStageMap(doc);
    this.project.loop();
    this.scheduleLocalSave();
  }

  private applyStageMap(doc: StageMapDoc, tags?: string[], references?: Project["references"], updateAck = true) {
    const selected = new Set(
      this.project.stageManager.getSelectedStageObjectsRaw().map((object) => String(object.uuid)),
    );
    this.applyingRemote = true;
    try {
      const prevApplied = this.appliedMap;
      const currentObjects = new Map(this.project.stage.map((object) => [String(object.uuid), object]));
      const plan = planStageMapApply(prevApplied, doc, currentObjects.keys());
      const added = new Set(plan.added);
      const changed = new Set(plan.changed);
      const removed = new Set(plan.removed);
      const stageChanged = plan.stageChanged;

      if (!stageChanged) {
        if (tags) this.project.tags = tags;
        if (references) this.project.references = references;
        this.appliedMap = cloneStageMap(doc);
        if (updateAck) this.ackMap = cloneStageMap(doc);
        return;
      }

      if (prevApplied.order.length === 0 && currentObjects.size === 0) {
        this.applyStageMapFull(doc, selected, tags, references, updateAck);
        return;
      }

      let nextStage: Project["stage"];
      try {
        const instances = new Map(currentObjects);
        const pendingAdded = new Set(added);
        while (pendingAdded.size > 0) {
          let progressed = false;
          for (const uuid of [...pendingAdded]) {
            const serialized = doc.objects[uuid];
            if (!this.serializedRefsReady(serialized, instances, doc)) continue;
            const converted = this.materializeSerialized(serialized, instances) as Record<string, unknown>;
            const created = deserialize([converted], this.project)[0] as Project["stage"][number];
            instances.set(uuid, created);
            pendingAdded.delete(uuid);
            progressed = true;
          }
          if (!progressed) throw new Error("新增对象的引用无法解析");
        }

        for (const uuid of changed) {
          const existing = instances.get(uuid);
          const nextSerialized = doc.objects[uuid];
          if (!existing || !isPlainObject(nextSerialized)) continue;
          const prevSerialized = prevApplied.objects[uuid];
          const prevType = isPlainObject(prevSerialized) ? prevSerialized._ : undefined;
          if (prevType !== nextSerialized._) throw new Error("对象类型发生变化");
          if (!this.serializedRefsReady(nextSerialized, instances, doc)) throw new Error("对象引用无法解析");
          const converted = this.materializeSerialized(nextSerialized, instances) as Record<string, unknown>;
          this.applySerializedFieldsToInstance(existing, prevSerialized, nextSerialized, converted);
        }

        for (const uuid of removed) {
          const oldObject = currentObjects.get(uuid);
          if (!oldObject) continue;
          const disposable = oldObject as { dispose?: () => Promise<void> | void };
          if (typeof disposable.dispose === "function") {
            void Promise.resolve(disposable.dispose()).catch((error) => {
              console.warn("[collab] 释放移除对象失败", error);
            });
          }
        }

        nextStage = doc.order
          .map((uuid) => instances.get(uuid))
          .filter((object): object is Project["stage"][number] => Boolean(object));
      } catch (error) {
        console.warn("[collab] 增量应用失败，回退整舞台重建", error);
        this.applyStageMapFull(doc, selected, tags, references, updateAck);
        return;
      }

      this.project.stage = nextStage;
      if (selected.size > 0) {
        for (const object of nextStage) {
          if (selected.has(String(object.uuid))) object.isSelected = true;
        }
      }
      if (tags) this.project.tags = tags;
      if (references) this.project.references = references;
      this.project.stageManager.updateReferences();
      this.appliedMap = cloneStageMap(doc);
      if (updateAck) this.ackMap = cloneStageMap(doc);
      this.project.loop();
      this.scheduleLocalSave();
    } finally {
      this.applyingRemote = false;
    }
  }

  private withoutConflictFields(doc: StageMapDoc): StageMapDoc {
    const clean = cloneStageMap(doc);
    for (const conflict of this.conflicts) {
      const path = conflict.path;
      if (path === "tags" || path === "references") continue;
      if (path === "order") {
        clean.order = [...this.ackMap.order];
        continue;
      }
      const docPath = path.startsWith("objects/") ? path : `objects/${path}`;
      if (conflict.serverValue === undefined) {
        setPathValue(clean, docPath, undefined, true);
      } else {
        setPathValue(clean, docPath, conflict.serverValue);
      }
    }
    return clean;
  }

  private handleServerMerge(nextServer: StageMapDoc, version: number) {
    if (this.reconciling) return;
    const base = this.ackMap;
    const working = this.snapshotMap();
    const blocked = new Set(
      this.locks.filter((lock) => lock.sessionId !== this.sessionId).map((lock) => lock.objectId),
    );
    const result = mergeStageMaps(base, working, nextServer, { blockedObjectIds: blocked });
    const view = cloneStageMap(result.merged);
    for (const conflict of result.conflicts) setConflictLocalValue(view, conflict);
    this.conflicts = result.conflicts;
    this.ackMap = cloneStageMap(nextServer);
    this.version = version;
    this.applyStageMap(view, undefined, undefined, false);
    void this.downloadAttachments(this.attachmentIdsInStage(nextServer)).catch((error) => {
      toast.error(`同步附件失败：${error instanceof Error ? error.message : String(error)}`);
    });
    this.setStatus("synced");
    this.emitConflicts();
    if (this.conflicts.length > 0) {
      this.ensureConflictsVisible();
      toast.message(`发现 ${this.conflicts.length} 项冲突，请在冲突面板处理`);
    }
    this.dirty = changedStagePaths(this.ackMap, result.merged).length > 0;
    this.persistCheckpoint();
    this.flushIfDirty();
  }

  private defaultRoomTitle(): string {
    const uri = this.project.uri;
    if (uri.scheme === "file") {
      const name = uri.path.split("/").pop() ?? "";
      return name.replace(/\.prg$/i, "") || "未命名画布";
    }
    if (uri.scheme === "collab") return this.room?.title || "未命名画布";
    return "未命名画布";
  }

  async createRoom(
    options: RoomSettingsInput = {},
    onProgress?: CreateRoomProgressHandler,
  ): Promise<{ roomId: string; inviteCode: string; roomCode: string }> {
    let lastProgress = 0;
    const report = (progress: number, message: string, status: CreateRoomProgress["status"] = "running") => {
      const clamped = Math.max(0, Math.min(100, Math.round(progress)));
      lastProgress = Math.max(lastProgress, clamped);
      onProgress?.({ progress: lastProgress, message, status });
    };
    try {
      report(2, "正在准备画布数据");
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const session = await UserState.getSession();
      if (!session?.token) throw new Error("请先登录 Graphif 账号");
      await prepareCollabServerBase();

      report(8, "正在整理画布内容");
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const stage = this.snapshotMap();
      report(12, "正在上传画布到服务器");

      const progressId = crypto.randomUUID();
      let polling = true;
      let pollInFlight = false;
      let pollingFailed = false;
      const pollProgress = async () => {
        if (!polling || pollInFlight) return;
        pollInFlight = true;
        try {
          const snapshot = await getCollabUploadProgress(session.token, progressId);
          if (!polling || !snapshot) return;
          const mapped = 12 + Math.round((snapshot.progress / 100) * 54);
          report(mapped, snapshot.message);
        } catch (error) {
          if (!polling || pollingFailed) return;
          pollingFailed = true;
          report(
            12,
            `无法获取服务器上传进度（${error instanceof Error ? error.message : String(error)}），继续等待结果`,
          );
        } finally {
          pollInFlight = false;
        }
      };
      const pollTimer = setInterval(() => void pollProgress(), 300);
      let created: CreateRoomResponse;
      try {
        created = await createCollabRoom(
          session.token,
          {
            stage,
            tags: this.project.tags,
            references: this.project.references,
            title: options.title?.trim() || this.defaultRoomTitle(),
            description: options.description,
            roomCode: options.roomCode || undefined,
            listed: options.listed,
            inviteRequired: options.inviteRequired,
            password: options.password,
            defaultRole: options.defaultRole,
            editPolicy: options.editPolicy,
          },
          { progressId },
        );
      } finally {
        polling = false;
        clearInterval(pollTimer);
      }

      report(70, "画布已上传到服务器");
      this.resetRoomRuntimeState();
      this.roomId = created.roomId;
      this.inviteCode = created.inviteCode;
      this.version = created.version;
      this.ackMap = cloneStageMap(created.stage);
      this.appliedMap = cloneStageMap(created.stage);
      this.baseTags = [...this.project.tags];
      this.baseReferences = structuredClone(this.project.references);
      this.members = created.members;
      this.role = created.members.find((m) => m.userId === session.user.id)?.role ?? "owner";
      this.userId = session.user.id;
      this.sessionToken = session.token;
      this.room = {
        roomId: created.roomId,
        roomCode: created.roomCode,
        title: created.title,
        description: created.description,
        ownerId: created.ownerId,
        listed: created.listed,
        inviteRequired: created.inviteRequired,
        requiresPassword: created.requiresPassword,
        defaultRole: created.defaultRole,
        editPolicy: created.editPolicy,
        version: created.version,
        memberCount: created.members.length,
        createdAt: created.createdAt,
        updatedAt: created.updatedAt,
      };
      this.editRequests = created.editRequests ?? [];
      this.chats = [];
      await this.bindRoomMetadata(created.roomId, created.roomCode);
      await this.saveLocalProjectNow();
      this.persistCheckpoint();
      this.emitState();
      this.emitChats();

      await this.queueAttachmentSync((doneBytes, totalBytes, doneCount, totalCount) => {
        const ratio = totalBytes > 0 ? doneBytes / totalBytes : 0;
        report(72 + Math.round(ratio * 20), `正在上传附件（${doneCount}/${totalCount}）`);
      });
      report(94, "正在连接协作服务器");
      await this.connectWs(session.token, created.roomId);
      report(100, "房间创建成功", "success");
      toast.success(`协作房间已创建，房间号：${created.roomCode}`);
      return { roomId: created.roomId, inviteCode: created.inviteCode, roomCode: created.roomCode };
    } catch (error) {
      report(lastProgress || 1, `创建房间失败：${error instanceof Error ? error.message : String(error)}`, "error");
      throw error;
    }
  }

  async joinRoom(params: JoinRoomParams | string): Promise<void> {
    const session = await UserState.getSession();
    if (!session?.token) throw new Error("请先登录 Graphif 账号");
    await prepareCollabServerBase();

    const joinParams: JoinRoomParams = typeof params === "string" ? { roomCode: params } : params;
    const cleaned: JoinRoomParams = {
      roomId: joinParams.roomId || undefined,
      roomCode: joinParams.roomCode?.trim() || undefined,
      inviteCode: joinParams.inviteCode?.trim() || undefined,
      password: joinParams.password || undefined,
    };
    const joined = await joinCollabRoom(session.token, cleaned);
    await this.joinPreparedRoom(joined);
  }

  async joinPreparedRoom(joined: JoinRoomResponse): Promise<void> {
    const session = await UserState.getSession();
    if (!session?.token) throw new Error("请先登录 Graphif 账号");
    await prepareCollabServerBase();
    this.deferLocalSaveForAttachments = true;
    try {
      this.applyStageMap(joined.stage, joined.tags, joined.references);
      this.resetRoomRuntimeState();
      this.roomId = joined.roomId;
      this.inviteCode = joined.inviteCode;
      this.version = joined.version;
      this.members = joined.members;
      this.role = joined.you.role;
      this.userId = session.user.id;
      this.sessionToken = session.token;
      this.room = {
        roomId: joined.roomId,
        roomCode: joined.roomCode,
        title: joined.title,
        description: joined.description,
        ownerId: joined.ownerId,
        listed: joined.listed,
        inviteRequired: joined.inviteRequired,
        requiresPassword: joined.requiresPassword,
        defaultRole: joined.defaultRole,
        editPolicy: joined.editPolicy,
        version: joined.version,
        memberCount: joined.members.length,
        createdAt: joined.createdAt,
        updatedAt: joined.updatedAt,
      };
      this.editRequests = joined.editRequests ?? [];
      this.chats = [];
      this.baseTags = [...joined.tags];
      this.baseReferences = structuredClone(joined.references);
      await this.bindRoomMetadata(joined.roomId, joined.roomCode);
      this.persistCheckpoint();
      const attachments = await listCollabAttachments(session.token, joined.roomId);
      await this.downloadAttachments([
        ...this.attachmentIdsInStage(joined.stage),
        ...attachments.map((attachment) => attachment.attachmentId),
      ]);
      await this.saveLocalProjectNow();
      this.emitState();
      this.emitChats();

      await this.connectWs(session.token, joined.roomId);
      await this.saveLocalProjectNow();
      toast.success("已加入协作房间");
    } finally {
      this.deferLocalSaveForAttachments = false;
    }
  }

  private connectWs(token: string, roomId: string): Promise<void> {
    this.startViewportBroadcast();
    this.setStatus("connecting");
    return new Promise((resolve, reject) => {
      let settled = false;
      this.transport.connect(token, {
        onMessage: (msg) => {
          if (msg.type === "auth_ok" && !settled) {
            this.transport.send({ type: "join", roomId });
            return;
          }
          if (msg.type === "joined" && !settled) {
            this.serverCapabilities = {
              locks: msg.capabilities?.locks === true,
              reconcile: msg.capabilities?.reconcile === true,
              undoStack: msg.capabilities?.undoStack === true,
            };
            if (msg.ownUndoState) this.ownUndoState = msg.ownUndoState;
            this.emitState();
            if (!this.reconciling) {
              if (this.version > 0 && this.version !== msg.version) {
                this.handleServerMerge(msg.stage, msg.version);
              } else {
                this.ackMap = cloneStageMap(msg.stage);
              }
            }
            this.version = msg.version;
            this.members = msg.members;
            this.presences = msg.presences ?? [];
            this.role = msg.you.role;
            this.sessionId = msg.you.sessionId;
            this.userId = msg.you.userId;
            this.locks = msg.locks ?? [];
            if (msg.room) this.room = msg.room;
            if (msg.editRequests) this.editRequests = msg.editRequests;
            if (msg.chatHistory) {
              this.chats = msg.chatHistory;
              this.emitChats();
            }
            this.setStatus("synced");
            this.pushViewportNow();
            this.emitLocks();
            this.startLockLoop();
            this.persistCheckpoint();
            settled = true;
            resolve();
            return;
          }
          this.handleServerMessage(msg);
        },
        onClose: () => {
          if (this.roomId) this.setStatus("disconnected");
          if (!settled) {
            settled = true;
            reject(new Error("协作连接已断开"));
          }
        },
        onError: (e) => {
          this.setStatus("error");
          if (!settled) {
            settled = true;
            console.error("CollabTransport error:", e);
            reject(new Error("协作连接失败"));
          }
        },
      });
    });
  }

  private handleServerMessage(msg: ServerToClientMessage) {
    switch (msg.type) {
      case "op":
        this.handleRemoteOp(msg);
        break;
      case "attachment":
        void this.downloadAttachments([msg.attachmentId]).catch((error) => {
          toast.error(`同步附件失败：${error instanceof Error ? error.message : String(error)}`);
        });
        break;
      case "reject":
        this.handleReject(msg);
        break;
      case "lock_result": {
        const denied = msg.denied ?? [];
        if ((msg.granted ?? []).length === 0 && denied.length > 0) {
          const holder = denied[0].holder;
          toast.message(`${holder.name || holder.userId} 正在编辑所选元素`);
          const deniedIds = new Set(denied.map((item) => item.objectId));
          this.lastLockedSelection = this.lastLockedSelection.filter((id) => !deniedIds.has(id));
          this.locks = [
            ...this.locks.filter(
              (lock) =>
                !denied.some((item) => item.objectId === lock.objectId && item.holder.sessionId === lock.sessionId),
            ),
            ...denied.map((item) => ({
              objectId: item.objectId,
              roomId: this.roomId ?? "",
              sessionId: item.holder.sessionId,
              userId: item.holder.userId,
              name: item.holder.name,
              color: item.holder.color,
              acquiredAt: Date.now(),
              expiresAt: Date.now() + 20_000,
            })),
          ];
          this.emitLocks();
        }
        if (msg.requestId) this.pendingLockRequests.delete(msg.requestId);
        break;
      }
      case "lock_changed":
        this.locks = msg.locks ?? [];
        this.emitLocks();
        break;
      case "undo_state":
        if (msg.userId === this.userId) {
          this.ownUndoState = msg.state;
          this.emitState();
        }
        break;
      case "undo_result": {
        const label = msg.action === "undo" ? "撤销" : "重做";
        if (!msg.ok) {
          const skipped = msg.skipped?.length ? `（${msg.skipped.length} 项因他人修改未处理）` : "";
          toast.error(`${label}失败：${msg.reason ?? "操作被拒绝"}${skipped}`);
          break;
        }
        if (msg.skipped?.length) {
          toast.message(`${label}完成，但有 ${msg.skipped.length} 项内容已被他人修改，已跳过`);
        } else if (msg.cascaded?.length) {
          toast.message(
            `${label}完成，已同步处理 ${msg.cascaded.length} 个关联对象${msg.action === "undo" ? "（重做可恢复）" : ""}`,
          );
        }
        break;
      }
      case "presence":
        if (msg.event === "leave") {
          this.presences = this.presences.filter((p) => p.sessionId !== msg.presence.sessionId);
          this.remoteCursors.delete(msg.presence.sessionId);
          this.remoteCursorChats.delete(msg.presence.sessionId);
          this.remoteViewports.delete(msg.presence.sessionId);
          this.remoteMovePreviews.delete(msg.presence.sessionId);
          this.project.loop();
        } else {
          const idx = this.presences.findIndex((p) => p.sessionId === msg.presence.sessionId);
          if (idx >= 0) this.presences[idx] = msg.presence;
          else this.presences.push(msg.presence);
        }
        this.project.emit("collab-presences", this.presences);
        this.emitState();
        break;
      case "cursor":
        if (msg.sessionId === this.sessionId) break;
        if (msg.x === null || msg.y === null) this.remoteCursors.delete(msg.sessionId);
        else this.remoteCursors.set(msg.sessionId, { sessionId: msg.sessionId, x: msg.x, y: msg.y });
        this.project.loop();
        break;
      case "cursor_chat":
        if (msg.sessionId === this.sessionId) break;
        if (msg.x === null || msg.y === null || !msg.text) this.remoteCursorChats.delete(msg.sessionId);
        else
          this.remoteCursorChats.set(msg.sessionId, { sessionId: msg.sessionId, x: msg.x, y: msg.y, text: msg.text });
        this.project.loop();
        break;
      case "member":
        // 兼容旧服务端：仅更新账号级 members，不代替 presence
        if (msg.event === "leave") {
          this.members = this.members.filter((m) => m.userId !== msg.member.userId);
        } else {
          const idx = this.members.findIndex((m) => m.userId === msg.member.userId);
          if (idx >= 0) this.members[idx] = msg.member;
          else this.members.push(msg.member);
        }
        this.project.emit("collab-members", this.members);
        this.emitState();
        break;
      case "viewport":
        if (msg.sessionId === this.sessionId) break;
        this.remoteViewports.set(msg.sessionId, {
          sessionId: msg.sessionId,
          x: msg.x,
          y: msg.y,
          scale: msg.scale,
          ...(msg.width !== undefined ? { width: msg.width } : {}),
          ...(msg.height !== undefined ? { height: msg.height } : {}),
        });
        this.project.loop();
        break;
      case "preview":
        if (msg.sessionId === this.sessionId) break;
        if (msg.kind !== "move" || msg.items.length === 0) {
          this.remoteMovePreviews.delete(msg.sessionId);
        } else {
          const items = normalizeMovePreviewItems(msg.items);
          if (items.length === 0) this.remoteMovePreviews.delete(msg.sessionId);
          else {
            this.remoteMovePreviews.set(msg.sessionId, {
              sessionId: msg.sessionId,
              items,
              updatedAt: Date.now(),
            });
          }
        }
        this.project.loop();
        break;
      case "chat":
        this.chats = [...this.chats, msg.message].slice(-200);
        this.emitChats();
        break;
      case "view_invite":
        if (msg.sessionId === this.sessionId) break;
        if (msg.targetSessionId && msg.targetSessionId !== this.sessionId) break;
        this.showViewInvite(msg.sessionId);
        break;
      case "member_update": {
        const idx = this.members.findIndex((m) => m.userId === msg.member.userId);
        if (idx >= 0) this.members[idx] = msg.member;
        else this.members.push(msg.member);
        if (msg.member.userId === this.userId) {
          const prevRole = this.role;
          this.role = msg.member.role;
          if (prevRole !== "viewer" && msg.member.role === "viewer") {
            toast.message("你已被调整为只读权限");
          }
        }
        this.presences = this.presences.map((p) =>
          p.userId === msg.member.userId ? { ...p, role: msg.member.role } : p,
        );
        this.project.emit("collab-members", this.members);
        this.project.emit("collab-presences", this.presences);
        this.emitState();
        break;
      }
      case "edit_request": {
        const idx = this.editRequests.findIndex((r) => r.id === msg.request.id);
        if (idx >= 0) this.editRequests[idx] = msg.request;
        else this.editRequests = [...this.editRequests, msg.request];
        if (msg.request.userId === this.userId && msg.request.status !== "pending") {
          toast.message(msg.request.status === "approved" ? "编辑权限申请已通过" : "编辑权限申请被拒绝");
        } else if (this.role === "owner" && msg.request.status === "pending") {
          toast.message(`${msg.request.name || msg.request.email} 申请编辑权限`);
        }
        this.emitState();
        break;
      }
      case "room_update":
        this.room = msg.room;
        this.emitState();
        break;
      case "error": {
        const key = msg.code ? `${msg.code}:${msg.message}` : msg.message;
        const now = Date.now();
        const last = this.recentErrorToasts.get(key) ?? 0;
        if (now - last < 3000) break;
        this.recentErrorToasts.set(key, now);
        if (this.recentErrorToasts.size > 100) this.recentErrorToasts.clear();
        toast.error(`协作错误：${msg.message}`, { id: `collab-error:${key}` });
        break;
      }
      default:
        break;
    }
  }

  private showViewInvite(fromSessionId: string) {
    const presence = this.presences.find((p) => p.sessionId === fromSessionId);
    const name = presence?.name || presence?.email || "协作者";
    toast.message(`${name} 邀请你观看他的视角`, {
      action: { label: "查看", onClick: () => this.acceptViewInvite(fromSessionId) },
    });
  }

  acceptViewInvite(fromSessionId: string) {
    const viewport = this.remoteViewports.get(fromSessionId);
    if (!viewport) {
      toast.message("对方尚未同步视角范围");
      return;
    }
    this.project.camera.location = new Vector(viewport.x, viewport.y);
    this.project.camera.targetLocationByScale = new Vector(viewport.x, viewport.y);
    this.project.camera.currentScale = Math.max(0.001, viewport.scale);
    this.project.camera.targetScale = Math.max(0.001, viewport.scale);
    this.project.camera.stopImmediately();
    this.project.loop();
  }

  inviteToView(targetSessionId?: string) {
    if (!this.transport.connected) return;
    const target = targetSessionId?.trim() || null;
    if (target && target.length > 128) return;
    this.pushViewportNow();
    this.transport.send({ type: "view_invite", targetSessionId: target });
    toast.success("已发送视角邀请");
  }

  sendChat(text: string) {
    const cleaned = text.trim().slice(0, 2000);
    if (!cleaned || !this.transport.connected) return;
    this.transport.send({ type: "chat", text: cleaned });
  }

  async requestEdit(message = ""): Promise<void> {
    if (!this.roomId || !this.sessionToken) return;
    await prepareCollabServerBase();
    const request = await createCollabEditRequest(this.sessionToken, this.roomId, message);
    const idx = this.editRequests.findIndex((r) => r.id === request.id);
    if (idx >= 0) this.editRequests[idx] = request;
    else this.editRequests = [...this.editRequests, request];
    this.emitState();
    toast.success("已提交编辑权限申请");
  }

  async resolveEditRequest(requestId: string, approve: boolean): Promise<void> {
    if (!this.roomId || !this.sessionToken) return;
    await prepareCollabServerBase();
    const result = await resolveCollabEditRequest(this.sessionToken, this.roomId, requestId, approve);
    const idx = this.editRequests.findIndex((r) => r.id === result.request.id);
    if (idx >= 0) this.editRequests[idx] = result.request;
    if (result.member) {
      const mIdx = this.members.findIndex((m) => m.userId === result.member!.userId);
      if (mIdx >= 0) {
        this.members[mIdx] = { ...this.members[mIdx], role: result.member.role as CollabRole };
        this.project.emit("collab-members", this.members);
      }
    }
    this.emitState();
    toast.success(approve ? "已批准编辑权限" : "已拒绝编辑权限");
  }

  async setMemberRole(userId: string, role: "editor" | "viewer"): Promise<void> {
    if (!this.roomId || !this.sessionToken) return;
    await prepareCollabServerBase();
    await setCollabMemberRole(this.sessionToken, this.roomId, userId, role);
    const idx = this.members.findIndex((m) => m.userId === userId);
    if (idx >= 0) {
      this.members[idx] = { ...this.members[idx], role };
      this.project.emit("collab-members", this.members);
    }
    this.emitState();
  }

  async updateRoomSettings(patch: RoomSettingsInput): Promise<void> {
    if (!this.roomId || !this.sessionToken) return;
    await prepareCollabServerBase();
    const updated = await updateCollabRoom(this.sessionToken, this.roomId, patch);
    this.room = {
      roomId: updated.roomId,
      roomCode: updated.roomCode,
      title: updated.title,
      description: updated.description,
      ownerId: updated.ownerId,
      listed: updated.listed,
      inviteRequired: updated.inviteRequired,
      requiresPassword: updated.requiresPassword,
      defaultRole: updated.defaultRole,
      editPolicy: updated.editPolicy,
      version: updated.version,
      memberCount: updated.members.length,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
    this.inviteCode = updated.inviteCode;
    this.editRequests = updated.editRequests ?? this.editRequests;
    this.emitState();
    toast.success("房间设置已更新");
  }

  private startViewportBroadcast() {
    if (this.viewportTimer) return;
    this.viewportTimer = setInterval(() => {
      this.pushViewport();
    }, VIEWPORT_SEND_INTERVAL_MS);
  }

  private stopViewportBroadcast() {
    if (this.viewportTimer) {
      clearInterval(this.viewportTimer);
      this.viewportTimer = null;
    }
  }

  private currentViewport(): LocalViewport {
    const camera = this.project.camera;
    const x = Number.isFinite(camera.location.x) ? Math.round(camera.location.x * 100) / 100 : 0;
    const y = Number.isFinite(camera.location.y) ? Math.round(camera.location.y * 100) / 100 : 0;
    const rawScale = Number.isFinite(camera.currentScale) ? camera.currentScale : 1;
    const scale = Math.min(100_000, Math.max(0.0001, Math.round(rawScale * 10000) / 10000));
    const viewport: LocalViewport = { x, y, scale };
    const width = Math.round(this.project.renderer.w);
    const height = Math.round(this.project.renderer.h);
    if (Number.isFinite(width) && width > 0) viewport.width = width;
    if (Number.isFinite(height) && height > 0) viewport.height = height;
    return viewport;
  }

  private pushViewport() {
    if (!this.isActive || !this.transport.connected) return;
    const vp = this.currentViewport();
    const last = this.lastSentViewport;
    if (
      last &&
      last.x === vp.x &&
      last.y === vp.y &&
      last.scale === vp.scale &&
      last.width === vp.width &&
      last.height === vp.height
    ) {
      return;
    }
    this.lastSentViewport = vp;
    this.transport.send({ type: "viewport", ...vp });
  }

  private pushViewportNow() {
    if (!this.isActive || !this.transport.connected) return;
    const vp = this.currentViewport();
    this.lastSentViewport = vp;
    this.transport.send({ type: "viewport", ...vp });
  }

  private handleRemoteOp(msg: Extract<ServerToClientMessage, { type: "op" }>) {
    // 只能用本端 in-flight opId 判断「自己发出的确认」。
    // 同账号多客户端时 msg.from === userId 也会成立，不能用来跳过舞台应用。
    if (msg.opId === this.inFlightOpId) {
      this.inFlightOpId = null;
      try {
        this.ackMap = patchStageMap(this.ackMap, msg.delta);
        this.version = msg.version;
        this.appliedMap = cloneStageMap(this.ackMap);
        this.scheduleLocalSave();
        this.setStatus("synced");
        this.persistCheckpoint();
        this.flushIfDirty();
      } catch (e) {
        console.error("[collab] confirm own op failed", e);
        this.inFlightOpId = null;
        this.ackMap = this.snapshotMap();
        this.version = msg.version;
        this.emitState();
      }
      return;
    }
    if (this.reconciling) {
      this.pendingRemoteOps.push(msg);
      return;
    }
    if (msg.version <= this.version) return;

    try {
      if (this.inFlightOpId) {
        this.inFlightOpId = null;
        this.dirty = true;
      }
      const next = patchStageMap(this.ackMap, msg.delta);
      this.handleServerMerge(next, msg.version);
    } catch (e) {
      toast.error("应用远程编辑失败，请重新加入房间");
      console.error("[collab] apply remote op failed", msg, e);
    }
  }

  private handleReject(msg: Extract<ServerToClientMessage, { type: "reject" }>) {
    this.inFlightOpId = null;
    if (msg.reasonKind === "locked") {
      this.locks = [
        ...this.locks.filter((lock) => !(msg.locks ?? []).some((item) => item.objectId === lock.objectId)),
        ...(msg.locks ?? []).map((item) => ({
          objectId: item.objectId,
          roomId: this.roomId ?? "",
          sessionId: item.holder.sessionId,
          userId: item.holder.userId,
          name: item.holder.name,
          color: item.holder.color,
          acquiredAt: Date.now(),
          expiresAt: item.holder.expiresAt,
        })),
      ];
      this.emitLocks();
      const holder = msg.locks?.[0]?.holder;
      toast.error(holder ? `元素正被 ${holder.name || holder.userId} 编辑，已恢复该元素的服务器版本` : msg.reason);
      const lockedIds = new Set((msg.locks ?? []).map((item) => item.objectId));
      const view = this.snapshotMap();
      for (const objectId of lockedIds) {
        if (objectId in this.ackMap.objects) view.objects[objectId] = structuredClone(this.ackMap.objects[objectId]);
        else delete view.objects[objectId];
      }
      this.applyStageMap(view, undefined, undefined, false);
      this.emitConflicts();
      this.dirty = changedStagePaths(this.ackMap, view).length > 0;
      this.setStatus("synced");
      this.persistCheckpoint();
      if (this.dirty) this.flushIfDirty();
      return;
    }
    if (msg.reasonKind === "rejected" || (!msg.stage && msg.reasonKind !== "conflict")) {
      this.dirty = false;
      this.setStatus("error");
      toast.error(`操作被拒绝：${msg.reason}`);
      return;
    }
    if (!this.serverCapabilities.reconcile && msg.stage) {
      this.ackMap = cloneStageMap(msg.stage);
      this.version = msg.serverVersion;
      this.dirty = false;
      this.applyStageMap(msg.stage, msg.tags, msg.references);
      this.setStatus("synced");
      this.persistCheckpoint();
      toast.message("与服务器状态冲突，已同步为最新版本");
      return;
    }
    this.dirty = true;
    this.setStatus("synced");
    void this.performReconcile();
  }

  private async performReconcile() {
    if (!this.roomId || !this.sessionToken || this.reconciling) return;
    this.reconciling = true;
    try {
      await prepareCollabServerBase();
      const localMap = this.snapshotMap();
      const result = await reconcileCollabRoom(this.sessionToken, this.roomId, {
        baseVersion: this.version,
        base: cloneStageMap(this.ackMap),
        local: localMap,
        sessionId: this.sessionId,
        baseTags: [...this.baseTags],
        localTags: [...this.project.tags],
        baseReferences: structuredClone(this.baseReferences),
        localReferences: structuredClone(this.project.references),
      });
      let ackMap = cloneStageMap(result.stage);
      let version = result.version;
      const pendingOps = this.pendingRemoteOps.splice(0).sort((a, b) => a.version - b.version);
      for (const op of pendingOps) {
        if (op.version <= version) continue;
        try {
          ackMap = patchStageMap(ackMap, op.delta);
          version = op.version;
        } catch (error) {
          console.error("[collab] replay pending op failed", op, error);
          break;
        }
      }
      this.ackMap = ackMap;
      this.version = version;
      this.baseTags = [...result.tags];
      this.baseReferences = structuredClone(result.references);
      this.conflicts = result.conflicts;
      const view = cloneStageMap(ackMap);
      for (const conflict of this.conflicts) setConflictLocalValue(view, conflict);
      const props = this.viewCanvasProps();
      this.applyStageMap(view, props.tags, props.references, false);
      this.dirty = false;
      this.setStatus("synced");
      this.emitConflicts();
      if (this.conflicts.length > 0) {
        this.ensureConflictsVisible();
        toast.message(`发现 ${this.conflicts.length} 项冲突，请在冲突面板处理`);
      }
      this.persistCheckpoint();
    } catch (error) {
      this.setStatus("error");
      toast.error(`合并冲突失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.reconciling = false;
    }
  }

  async resolveConflict(key: string, choice: "local" | "server"): Promise<void> {
    const conflict = this.conflicts.find((item) => item.key === key);
    if (!conflict || !this.roomId || !this.sessionToken) return;
    if (choice === "server") {
      this.conflicts = this.conflicts.filter((item) => item.key !== key);
      const view = cloneStageMap(this.ackMap);
      for (const item of this.conflicts) setConflictLocalValue(view, item);
      const props = this.viewCanvasProps();
      this.applyStageMap(view, props.tags, props.references);
      this.emitConflicts();
      this.persistCheckpoint();
      return;
    }
    await prepareCollabServerBase();
    const decision = {
      key: conflict.key,
      entityId: conflict.entityId,
      path: conflict.path,
      choice: "local" as const,
      value: conflict.localValue,
      delete: conflict.kind === "local-deleted" || conflict.localValue === undefined,
    };
    const result = await resolveCollabConflicts(this.sessionToken, this.roomId, {
      expectedVersion: this.version,
      decisions: [decision],
      sessionId: this.sessionId,
    });
    if (!result.ok) {
      if (result.reason === "stale") {
        await this.performReconcile();
      } else {
        toast.error(result.message);
        this.emitLocks();
      }
      return;
    }
    this.ackMap = cloneStageMap(result.stage);
    this.version = result.version;
    this.baseTags = [...result.tags];
    this.baseReferences = structuredClone(result.references);
    this.conflicts = this.conflicts.filter((item) => item.key !== key);
    const view = cloneStageMap(result.stage);
    for (const item of this.conflicts) setConflictLocalValue(view, item);
    const props = this.viewCanvasProps();
    this.applyStageMap(view, props.tags, props.references, false);
    this.emitConflicts();
    this.persistCheckpoint();
    toast.success("已采用我的版本并同步到服务器");
  }

  async resolveAllConflicts(choice: "local" | "server"): Promise<void> {
    const keys = this.conflicts.map((item) => item.key);
    for (const key of keys) {
      await this.resolveConflict(key, choice);
    }
  }

  focusObject(objectId: string) {
    const target = this.project.stageManager.getStageObjects().find((object) => String(object.uuid) === objectId);
    if (!target) return;
    const rect = target.collisionBox.getRectangle();
    const center = rect.center;
    this.project.camera.location = new Vector(center.x, center.y);
    this.project.camera.targetLocationByScale = new Vector(center.x, center.y);
    this.project.camera.stopImmediately();
    this.project.stageManager.clearSelectAll();
    target.isSelected = true;
    this.project.loop();
  }

  async reconnectBoundRoom(): Promise<void> {
    const binding = this.project.metadata.collab;
    if (!binding) throw new Error("当前工程未绑定协作房间");
    const session = await UserState.getSession();
    if (!session?.token) throw new Error("请先登录 Graphif 账号");
    const serverBase = await prepareCollabServerBase();
    const joined = await joinCollabRoom(session.token, { roomId: binding.roomId });
    this.deferLocalSaveForAttachments = true;
    try {
      this.resetRoomRuntimeState();
      this.roomId = joined.roomId;
      this.inviteCode = joined.inviteCode;
      this.version = joined.version;
      this.members = joined.members;
      this.role = joined.you.role;
      this.userId = session.user.id;
      this.sessionToken = session.token;
      this.baseTags = [...joined.tags];
      this.baseReferences = structuredClone(joined.references);
      this.room = {
        roomId: joined.roomId,
        roomCode: joined.roomCode,
        title: joined.title,
        description: joined.description,
        ownerId: joined.ownerId,
        listed: joined.listed,
        inviteRequired: joined.inviteRequired,
        requiresPassword: joined.requiresPassword,
        defaultRole: joined.defaultRole,
        editPolicy: joined.editPolicy,
        version: joined.version,
        memberCount: joined.members.length,
        createdAt: joined.createdAt,
        updatedAt: joined.updatedAt,
      };
      this.editRequests = joined.editRequests ?? [];
      this.chats = [];
      await this.bindRoomMetadata(joined.roomId, joined.roomCode);

      const checkpoint = await CollabCheckpointStore.load(session.user.id, serverBase, joined.roomId);
      const localMap = this.snapshotMap();
      await this.queueAttachmentSync();
      if (!checkpoint) {
        this.conflicts = diffStageMapsAsConflicts(localMap, joined.stage);
        if (!deepEqual(this.project.tags, joined.tags)) {
          this.conflicts.push({
            key: "tags",
            entityId: null,
            entityType: "tags",
            path: "tags",
            kind: "modified",
            baseValue: undefined,
            localValue: [...this.project.tags],
            serverValue: [...joined.tags],
          });
        }
        if (!deepEqual(this.project.references, joined.references)) {
          this.conflicts.push({
            key: "references",
            entityId: null,
            entityType: "references",
            path: "references",
            kind: "modified",
            baseValue: undefined,
            localValue: structuredClone(this.project.references),
            serverValue: structuredClone(joined.references),
          });
        }
        this.ackMap = cloneStageMap(joined.stage);
        this.version = joined.version;
        const view = cloneStageMap(joined.stage);
        for (const conflict of this.conflicts) setConflictLocalValue(view, conflict);
        const props = this.viewCanvasProps();
        this.applyStageMap(view, props.tags, props.references, false);
        this.dirty = false;
        this.emitConflicts();
        toast.message("本机没有该房间的同步基准，已进入二方差异模式，请逐项确认");
      } else if (checkpoint.baseVersion === joined.version) {
        const baseTags = checkpoint.baseTags ?? joined.tags;
        const baseReferences = checkpoint.baseReferences ?? joined.references;
        const tagsChanged = !deepEqual(baseTags, this.project.tags);
        const referencesChanged = !deepEqual(baseReferences, this.project.references);
        if (tagsChanged || referencesChanged) {
          const result = await reconcileCollabRoom(session.token, joined.roomId, {
            baseVersion: checkpoint.baseVersion,
            base: checkpoint.baseMap,
            local: localMap,
            sessionId: null,
            baseTags,
            localTags: [...this.project.tags],
            baseReferences,
            localReferences: structuredClone(this.project.references),
          });
          this.ackMap = cloneStageMap(result.stage);
          this.version = result.version;
          this.baseTags = [...result.tags];
          this.baseReferences = structuredClone(result.references);
          this.conflicts = result.conflicts;
          const view = cloneStageMap(result.stage);
          for (const conflict of this.conflicts) setConflictLocalValue(view, conflict);
          const props = this.viewCanvasProps();
          this.applyStageMap(view, props.tags, props.references, false);
          this.dirty = false;
          this.emitConflicts();
          if (this.conflicts.length > 0) {
            toast.message(`已合并离线修改，仍有 ${this.conflicts.length} 项冲突待处理`);
          }
        } else {
          this.ackMap = cloneStageMap(joined.stage);
          this.version = joined.version;
          this.conflicts = checkpoint.conflicts ?? [];
          this.dirty = changedStagePaths(this.ackMap, localMap).length > 0;
          this.emitConflicts();
        }
      } else {
        const result = await reconcileCollabRoom(session.token, joined.roomId, {
          baseVersion: checkpoint.baseVersion,
          base: checkpoint.baseMap,
          local: localMap,
          sessionId: null,
          baseTags: checkpoint.baseTags ?? joined.tags,
          localTags: [...this.project.tags],
          baseReferences: checkpoint.baseReferences ?? joined.references,
          localReferences: structuredClone(this.project.references),
        });
        this.ackMap = cloneStageMap(result.stage);
        this.version = result.version;
        this.baseTags = [...result.tags];
        this.baseReferences = structuredClone(result.references);
        this.conflicts = result.conflicts;
        const view = cloneStageMap(result.stage);
        for (const conflict of this.conflicts) setConflictLocalValue(view, conflict);
        const props = this.viewCanvasProps();
        this.applyStageMap(view, props.tags, props.references, false);
        this.dirty = false;
        this.emitConflicts();
        if (this.conflicts.length > 0) {
          toast.message(`已合并离线修改，仍有 ${this.conflicts.length} 项冲突待处理`);
        }
      }

      const attachments = await listCollabAttachments(session.token, joined.roomId);
      await this.downloadAttachments([
        ...this.attachmentIdsInStage(joined.stage),
        ...attachments.map((attachment) => attachment.attachmentId),
      ]);
      await this.connectWs(session.token, joined.roomId);
      if (this.dirty) this.flushIfDirty();
      this.emitState();
      this.emitChats();
      this.persistCheckpoint();
      await this.saveLocalProjectNow();
    } finally {
      this.deferLocalSaveForAttachments = false;
    }
  }

  private async onLocalCommit() {
    if (!this.isActive || this.applyingRemote) return;
    this.clearInteractionPreview();
    if (!this.canEdit) {
      toast.error("当前为只读权限，无法编辑");
      this.applyStageMap(this.ackMap);
      return;
    }
    if (!this.transport.connected) {
      this.setStatus("disconnected");
      this.scheduleLocalSave();
      this.persistCheckpoint();
      return;
    }
    this.syncSelectionLocks(false);

    const working = this.snapshotMap();
    const touchedIds = objectIdsFromPaths(changedStagePaths(this.ackMap, working));
    const deniedIds = touchedIds.filter((id) => this.getLockForObject(id));
    if (deniedIds.length > 0) {
      const lock = this.getLockForObject(deniedIds[0])!;
      toast.error(`${lock.name || lock.userId} 正在编辑该元素，已恢复该元素的服务器版本`);
      const view = cloneStageMap(working);
      for (const id of deniedIds) {
        if (id in this.ackMap.objects) view.objects[id] = structuredClone(this.ackMap.objects[id]);
        else delete view.objects[id];
      }
      this.applyStageMap(view, undefined, undefined, false);
      this.emitConflicts();
      this.dirty = changedStagePaths(this.ackMap, view).length > 0;
      this.persistCheckpoint();
      if (this.dirty) this.flushIfDirty();
      return;
    }

    this.dirty = true;
    this.flushIfDirty();
    this.scheduleLocalSave();
    void this.queueAttachmentSync().catch((error) => {
      toast.error(`上传附件失败：${error instanceof Error ? error.message : String(error)}`);
    });
    this.persistCheckpoint();
  }

  private startLockLoop() {
    this.stopLockRenewal();
    this.lockInterval = setInterval(() => this.syncSelectionLocks(), 5000);
    this.syncSelectionLocks();
  }

  private sendLockChunks(type: "lock_acquire" | "lock_renew" | "lock_release", objectIds: string[]) {
    for (const chunk of chunkCollabObjectIds(objectIds)) {
      if (type === "lock_acquire") {
        const requestId = `lock-${++this.lockRequestSeq}`;
        this.pendingLockRequests.set(requestId, chunk);
        this.transport.send({ type, objectIds: chunk, requestId });
      } else {
        this.transport.send({ type, objectIds: chunk });
      }
    }
  }

  private syncSelectionLocks(allowRenew = true) {
    if (!this.isActive || !this.transport.connected || !this.canEdit || !this.serverCapabilities.locks) {
      this.releaseSelectionLocks();
      return;
    }
    const selected = this.project.stageManager.getSelectedStageObjectsRaw().map((object) => String(object.uuid));
    const free = selected.filter((id) => {
      const lock = this.locks.find((item) => item.objectId === id);
      return !lock || lock.sessionId === this.sessionId;
    });
    const removed = this.lastLockedSelection.filter((id) => !free.includes(id));
    const added = free.filter((id) => !this.lastLockedSelection.includes(id));
    if (removed.length > 0) this.sendLockChunks("lock_release", removed);
    if (added.length > 0) {
      this.sendLockChunks("lock_acquire", added);
    } else if (allowRenew) {
      const owned = free.filter((id) =>
        this.locks.some((item) => item.objectId === id && item.sessionId === this.sessionId),
      );
      if (owned.length > 0) this.sendLockChunks("lock_renew", owned);
    }
    this.lastLockedSelection = free;
  }

  private releaseSelectionLocks() {
    if (this.lastLockedSelection.length > 0 && this.transport.connected && this.serverCapabilities.locks) {
      this.sendLockChunks("lock_release", [...this.lastLockedSelection]);
    }
    this.lastLockedSelection = [];
  }

  private sendCursorPayload(cursor: OutgoingCursor) {
    if (!this.isActive || !this.transport.connected) return;
    this.transport.send({ type: "cursor", x: cursor.x, y: cursor.y });
    if (cursor.chatText !== null) {
      this.sendCursorChat(cursor.chatText, { x: cursor.x, y: cursor.y });
    }
  }

  private clearCursorPresence() {
    this.cursorThrottle.cancel();
    if (this.isActive && this.transport.connected) {
      this.transport.send({ type: "cursor", x: null, y: null });
    }
  }

  private readonly handlePointerMove = (event: PointerEvent) => {
    if (!this.isActive || !this.transport.connected) return;
    const viewLocation = this.project.canvas.clientToView(event.clientX, event.clientY);
    const worldLocation = this.project.renderer.transformView2World(viewLocation);
    if (!Number.isFinite(worldLocation.x) || !Number.isFinite(worldLocation.y)) return;
    this.lastLocalCursor = { sessionId: this.sessionId ?? "", x: worldLocation.x, y: worldLocation.y };
    if (this.cursorChatInput) {
      this.positionCursorChatInput(this.lastLocalCursor);
    }
    this.cursorThrottle.push({
      x: worldLocation.x,
      y: worldLocation.y,
      chatText: this.cursorChatInput ? this.cursorChatInput.value : null,
    });
  };

  private readonly handlePointerLeave = () => {
    this.clearCursorPresence();
  };

  private get selfPresence() {
    return this.presences.find((presence) => presence.sessionId === this.sessionId);
  }

  private readonly handleCursorChatInput = () => {
    if (!this.cursorChatInput || !this.lastLocalCursor) return;
    this.sendCursorChat(this.cursorChatInput.value, this.lastLocalCursor);
    this.resetCursorChatTimeout();
  };

  private readonly handleCursorChatKeydown = (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.key === "Enter") {
      event.preventDefault();
      this.closeCursorChat();
    }
  };

  private positionCursorChatInput(location: Pick<RemoteCursor, "x" | "y">) {
    if (!this.cursorChatInput) return;
    const clientLocation = this.project.canvas.viewToClient(
      this.project.renderer.transformWorld2View(new Vector(location.x, location.y)),
    );
    this.cursorChatInput.style.left = `${clientLocation.x + 14}px`;
    this.cursorChatInput.style.top = `${clientLocation.y + 14}px`;
  }

  private sendCursorChat(text: string, location: Pick<RemoteCursor, "x" | "y">) {
    if (!Number.isFinite(location.x) || !Number.isFinite(location.y)) return;
    this.transport.send({ type: "cursor_chat", x: location.x, y: location.y, text: text.slice(0, 200) });
  }

  private resetCursorChatTimeout() {
    if (this.cursorChatTimeout) clearTimeout(this.cursorChatTimeout);
    this.cursorChatTimeout = setTimeout(() => this.closeCursorChat(), CURSOR_CHAT_TIMEOUT_MS);
  }

  private closeCursorChat() {
    if (this.cursorChatTimeout) clearTimeout(this.cursorChatTimeout);
    this.cursorChatTimeout = null;
    const input = this.cursorChatInput;
    this.cursorChatInput = null;
    input?.remove();
    this.transport.send({ type: "cursor_chat", x: null, y: null, text: "" });
  }

  private flushIfDirty() {
    if (!this.dirty || this.inFlightOpId || !this.transport.connected || !this.isActive) return;
    const nextMap = this.withoutConflictFields(this.snapshotMap());
    const delta = diffStageMap(this.ackMap, nextMap);
    if (!delta) {
      this.dirty = false;
      return;
    }
    const opId = crypto.randomUUID();
    this.inFlightOpId = opId;
    this.dirty = false;
    this.transport.send({
      type: "op",
      baseVersion: this.version,
      delta,
      opId,
    });
  }

  async leave(): Promise<void> {
    const pending =
      this.isActive &&
      (this.dirty ||
        Boolean(this.inFlightOpId) ||
        this.conflicts.length > 0 ||
        changedStagePaths(this.ackMap, this.snapshotMap()).length > 0);
    this.persistCheckpoint(true);
    if (this.localSaveTimer) {
      clearTimeout(this.localSaveTimer);
      this.localSaveTimer = null;
    }
    if (this.project.uri.scheme === "file") {
      this.deferLocalSaveForAttachments = false;
      const saved = await this.saveLocalProjectNow();
      if (!saved) this.scheduleLocalSave();
    }
    if (pending) {
      toast.message("已离开协作房间，未同步修改与冲突已保存在本地检查点");
    }
    this.releaseSelectionLocks();
    this.clearInteractionPreview();
    this.cursorThrottle.cancel();
    this.stopViewportBroadcast();
    this.transport.disconnect();
    this.resetRoomRuntimeState();
    this.roomId = null;
    this.inviteCode = null;
    this.role = null;
    this.members = [];
    this.presences = [];
    this.remoteCursors.clear();
    this.remoteCursorChats.clear();
    this.lastLocalCursor = null;
    this.closeCursorChat();
    this.inFlightOpId = null;
    this.dirty = false;
    this.version = 0;
    this.userId = null;
    this.sessionId = null;
    this.sessionToken = null;
    this.syncedAttachments.clear();
    this.ackMap = emptyStageMap();
    this.baseTags = [];
    this.baseReferences = { sections: {}, files: [] };
    this.locks = [];
    this.conflicts = [];
    this.conflictBadgeRects = [];
    this.emitChats();
    this.emitConflicts();
    this.emitLocks();
    this.setStatus("idle");
  }

  async dispose() {
    await this.leave();
    this.project.canvas.element.removeEventListener("pointermove", this.handlePointerMove);
    this.project.canvas.element.removeEventListener("pointerleave", this.handlePointerLeave);
    this.project.canvas.element.removeEventListener("pointerdown", this.handlePointerDown, true);
    this.project.canvas.element.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("blur", this.handleWindowBlur);
    window.removeEventListener("pagehide", this.handlePageHide);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
  }
}
