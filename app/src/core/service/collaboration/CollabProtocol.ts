import type { StageMapDoc } from "./stageMap";

export type CollabRole = "owner" | "editor" | "viewer";
export type JoinRole = "editor" | "viewer";
export type EditPolicy = "open" | "request" | "invite";

/** 持久化成员（按账号） */
export type CollabMember = {
  userId: string;
  role: CollabRole;
  name: string;
  email: string;
};

/** 在线连接（按 session，同用户多端各一条） */
export type CollabPresence = {
  sessionId: string;
  userId: string;
  role: CollabRole;
  name: string;
  email: string;
  color: string;
};

export type RoomSummary = {
  roomId: string;
  roomCode: string;
  title: string;
  description: string;
  ownerId: string;
  ownerName?: string;
  listed: boolean;
  inviteRequired: boolean;
  requiresPassword: boolean;
  defaultRole: JoinRole;
  editPolicy: EditPolicy;
  version: number;
  memberCount: number;
  createdAt: number;
  updatedAt: number;
  onlineCount?: number;
};

export type RoomSettingsInput = {
  title?: string;
  description?: string;
  roomCode?: string;
  listed?: boolean;
  inviteRequired?: boolean;
  password?: string | null;
  defaultRole?: JoinRole;
  editPolicy?: EditPolicy;
};

export type RoomDetails = {
  roomId: string;
  inviteCode: string;
  version: number;
  stage: StageMapDoc;
  tags: string[];
  references: { sections: Record<string, string[]>; files: string[] };
  members: CollabMember[];
  title: string;
  description: string;
  roomCode: string;
  listed: boolean;
  inviteRequired: boolean;
  requiresPassword: boolean;
  defaultRole: JoinRole;
  editPolicy: EditPolicy;
  editRequests: EditRequest[];
  ownerId: string;
  createdAt: number;
  updatedAt: number;
};

export type EditRequest = {
  id: string;
  userId: string;
  name: string;
  email: string;
  message: string;
  status: "pending" | "approved" | "rejected";
  createdAt: number;
  resolvedAt?: number;
};

export type ChatMessage = {
  id: string;
  sessionId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: number;
};

export type Viewport = { x: number; y: number; scale: number };

export type MovePreviewRect = {
  uuid: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ServerCapabilities = {
  locks?: boolean;
  reconcile?: boolean;
  undoStack?: boolean;
};

export type SkippedOperationChange = {
  uuid: string;
  path?: string;
  reason: string;
};

export type UndoState = {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
  topUndoOpId?: string;
  topRedoOpId?: string;
};

export type ElementLock = {
  objectId: string;
  roomId: string;
  sessionId: string;
  userId: string;
  name: string;
  color: string;
  acquiredAt: number;
  expiresAt: number;
};

export type LockHolder = {
  sessionId: string;
  userId: string;
  name: string;
  color: string;
  expiresAt: number;
};

export type LockDenied = {
  objectId: string;
  holder: LockHolder;
};

export type MergeConflictKind = "modified" | "local-deleted" | "server-deleted" | "both-added" | "order" | "locked";

export type MergeConflict = {
  key: string;
  entityId: string | null;
  entityType: string | null;
  path: string;
  kind: MergeConflictKind;
  baseValue: unknown;
  localValue: unknown;
  serverValue: unknown;
  winner?: "local" | "server";
  reason?: "owner" | "first-come" | "minimal" | "locked";
};

export type ReconcilePayload = {
  baseVersion: number;
  base: StageMapDoc;
  local: StageMapDoc;
  opId?: string;
  sessionId?: string | null;
  baseTags?: string[];
  localTags?: string[];
  baseReferences?: { sections: Record<string, string[]>; files: string[] };
  localReferences?: { sections: Record<string, string[]>; files: string[] };
};

export type ReconcileResponse = {
  ok: true;
  version: number;
  stage: StageMapDoc;
  tags: string[];
  references: { sections: Record<string, string[]>; files: string[] };
  conflicts: MergeConflict[];
  appliedLocalPaths: string[];
  delta?: unknown;
  changed: boolean;
};

export type ConflictDecision = {
  key: string;
  entityId?: string | null;
  path?: string;
  choice: "local" | "server";
  value?: unknown;
  delete?: boolean;
};

export type ResolveConflictsResponse =
  | {
      ok: true;
      version: number;
      stage: StageMapDoc;
      tags: string[];
      references: { sections: Record<string, string[]>; files: string[] };
      delta?: unknown;
      changed: boolean;
    }
  | {
      ok: false;
      reason: "stale";
      version: number;
      stage: StageMapDoc;
      tags: string[];
      references: { sections: Record<string, string[]>; files: string[] };
    }
  | { ok: false; reason: "locked"; message: string; locks: LockDenied[] };

export type ClientToServerMessage =
  | { type: "auth"; token: string }
  | { type: "join"; roomId: string }
  | { type: "op"; baseVersion: number; delta: unknown; opId: string }
  | { type: "cursor"; x: number | null; y: number | null }
  | { type: "cursor_chat"; x: number | null; y: number | null; text: string }
  | { type: "viewport"; x: number; y: number; scale: number; width?: number; height?: number }
  | { type: "preview"; kind: "move"; items: MovePreviewRect[] }
  | { type: "chat"; text: string }
  | { type: "view_invite"; targetSessionId?: string | null }
  | { type: "lock_acquire"; objectIds: string[]; requestId: string }
  | { type: "lock_renew"; objectIds: string[] }
  | { type: "lock_release"; objectIds: string[] }
  | { type: "undo"; requestId: string; targetOpId?: string | null }
  | { type: "redo"; requestId: string; targetOpId?: string | null }
  | { type: "ping" };

export type ServerToClientMessage =
  | {
      type: "joined";
      roomId: string;
      version: number;
      stage: StageMapDoc;
      tags: string[];
      references: { sections: Record<string, string[]>; files: string[] };
      members: CollabMember[];
      presences: CollabPresence[];
      you: CollabPresence;
      room?: RoomSummary;
      editRequests?: EditRequest[];
      chatHistory?: ChatMessage[];
      locks?: ElementLock[];
      protocolVersion?: number;
      capabilities?: ServerCapabilities;
      ownUndoState?: UndoState;
    }
  | { type: "op"; version: number; delta: unknown; from: string; opId: string }
  | {
      type: "reject";
      baseVersion: number;
      serverVersion: number;
      reason: string;
      reasonKind?: "conflict" | "locked" | "rejected";
      stage?: StageMapDoc;
      tags?: string[];
      references?: { sections: Record<string, string[]>; files: string[] };
      locks?: LockDenied[];
    }
  | { type: "presence"; event: "join" | "leave"; presence: CollabPresence }
  | { type: "cursor"; sessionId: string; x: number | null; y: number | null }
  | { type: "cursor_chat"; sessionId: string; x: number | null; y: number | null; text: string }
  | { type: "viewport"; sessionId: string; x: number; y: number; scale: number; width?: number; height?: number }
  | { type: "preview"; sessionId: string; kind: "move"; items: MovePreviewRect[] }
  | { type: "chat"; message: ChatMessage }
  | { type: "view_invite"; sessionId: string; targetSessionId?: string | null }
  | { type: "lock_result"; requestId: string; granted: string[]; denied: LockDenied[] }
  | { type: "lock_changed"; locks: ElementLock[] }
  | { type: "undo_state"; userId: string; state: UndoState }
  | {
      type: "undo_result";
      requestId: string;
      action: "undo" | "redo";
      ok: boolean;
      version: number;
      reason?: string;
      skipped?: SkippedOperationChange[];
      cascaded?: string[];
      targetOpId?: string;
    }
  | { type: "member_update"; member: CollabMember }
  | { type: "edit_request"; request: EditRequest }
  | { type: "room_update"; room: RoomSummary }
  /** @deprecated 兼容旧服务端，按 userId 处理 */
  | { type: "member"; event: "join" | "leave" | "role"; member: CollabMember }
  | { type: "attachment"; attachmentId: string; contentType: string }
  | { type: "error"; message: string; code?: string }
  | { type: "pong" }
  | { type: "auth_ok"; user: { id: string; email: string; name: string } };

export type CreateRoomPayload = {
  stage: StageMapDoc;
  tags: string[];
  references: { sections: Record<string, string[]>; files: string[] };
  title?: string;
  description?: string;
  roomCode?: string;
  listed?: boolean;
  inviteRequired?: boolean;
  password?: string | null;
  defaultRole?: JoinRole;
  editPolicy?: EditPolicy;
};

export type CreateRoomResponse = RoomDetails & {
  you: CollabMember;
};

export type JoinRoomResponse = RoomDetails & {
  you: CollabMember;
};

export type JoinRoomParams = {
  roomId?: string;
  roomCode?: string;
  inviteCode?: string;
  password?: string;
};

export type UploadProgressSnapshot = {
  progress: number;
  message: string;
  status: "running" | "success" | "error";
  updatedAt: number;
};
