import { fetch } from "@tauri-apps/plugin-http";
import type {
  ChatMessage,
  CreateRoomPayload,
  CreateRoomResponse,
  EditPolicy,
  EditRequest,
  JoinRole,
  JoinRoomParams,
  JoinRoomResponse,
  RoomDetails,
  RoomSettingsInput,
  RoomSummary,
  UploadProgressSnapshot,
  ConflictDecision,
  ReconcilePayload,
  ReconcileResponse,
  ResolveConflictsResponse,
} from "./CollabProtocol";
import { resolveCollabHttpBase } from "./CollabTransport";

async function collabFetch(path: string, token: string, init?: RequestInit) {
  const base = resolveCollabHttpBase();
  if (!base) throw new Error("协作服务地址未配置，请在「设置 → 账户」中配置服务器地址");
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const err = typeof body === "object" && body && "error" in body ? String((body as { error: unknown }).error) : text;
    throw new Error(err || `HTTP ${response.status}`);
  }
  return body;
}

export async function createCollabRoom(
  token: string,
  payload: CreateRoomPayload,
  options?: { progressId?: string },
): Promise<CreateRoomResponse> {
  return (await collabFetch("/api/collab/rooms", token, {
    method: "POST",
    body: JSON.stringify(payload),
    headers: options?.progressId ? { "X-Upload-Progress-Id": options.progressId } : undefined,
  })) as CreateRoomResponse;
}

export async function getCollabUploadProgress(token: string, uploadId: string): Promise<UploadProgressSnapshot | null> {
  const body = (await collabFetch(`/api/collab/upload-progress/${encodeURIComponent(uploadId)}`, token)) as {
    progress?: UploadProgressSnapshot | null;
  };
  return body.progress ?? null;
}

export async function joinCollabRoom(token: string, params: JoinRoomParams | string): Promise<JoinRoomResponse> {
  const body: JoinRoomParams = typeof params === "string" ? { roomCode: params } : params;
  return (await collabFetch("/api/collab/rooms/join", token, {
    method: "POST",
    body: JSON.stringify(body),
  })) as JoinRoomResponse;
}

export async function listCollabRooms(token: string, scope: "public" | "joined" | "mine"): Promise<RoomSummary[]> {
  const body = (await collabFetch(`/api/collab/rooms?scope=${scope}`, token)) as { rooms?: RoomSummary[] };
  return body.rooms ?? [];
}

export async function getCollabRoom(token: string, roomId: string): Promise<RoomDetails & { you: { role: string } }> {
  return (await collabFetch(`/api/collab/rooms/${encodeURIComponent(roomId)}`, token)) as RoomDetails & {
    you: { role: string };
  };
}

export async function updateCollabRoom(token: string, roomId: string, patch: RoomSettingsInput): Promise<RoomDetails> {
  return (await collabFetch(`/api/collab/rooms/${encodeURIComponent(roomId)}`, token, {
    method: "PATCH",
    body: JSON.stringify(patch),
  })) as RoomDetails;
}

export async function reconcileCollabRoom(
  token: string,
  roomId: string,
  payload: ReconcilePayload,
): Promise<ReconcileResponse> {
  return (await collabFetch(`/api/collab/rooms/${encodeURIComponent(roomId)}/reconcile`, token, {
    method: "POST",
    body: JSON.stringify(payload),
  })) as ReconcileResponse;
}

export async function resolveCollabConflicts(
  token: string,
  roomId: string,
  payload: {
    expectedVersion: number;
    decisions: ConflictDecision[];
    sessionId?: string | null;
    opId?: string;
  },
): Promise<ResolveConflictsResponse> {
  return (await collabFetch(`/api/collab/rooms/${encodeURIComponent(roomId)}/conflicts/resolve`, token, {
    method: "POST",
    body: JSON.stringify(payload),
  })) as ResolveConflictsResponse;
}

export async function createCollabEditRequest(token: string, roomId: string, message: string): Promise<EditRequest> {
  const body = (await collabFetch(`/api/collab/rooms/${encodeURIComponent(roomId)}/edit-requests`, token, {
    method: "POST",
    body: JSON.stringify({ message }),
  })) as { request: EditRequest };
  return body.request;
}

export async function resolveCollabEditRequest(
  token: string,
  roomId: string,
  requestId: string,
  approve: boolean,
): Promise<{ request: EditRequest; member?: { userId: string; role: string } }> {
  return (await collabFetch(
    `/api/collab/rooms/${encodeURIComponent(roomId)}/edit-requests/${encodeURIComponent(requestId)}/resolve`,
    token,
    { method: "POST", body: JSON.stringify({ approve }) },
  )) as { request: EditRequest; member?: { userId: string; role: string } };
}

export async function setCollabMemberRole(
  token: string,
  roomId: string,
  userId: string,
  role: "editor" | "viewer",
): Promise<{ userId: string; role: "editor" | "viewer" }> {
  const body = (await collabFetch(
    `/api/collab/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(userId)}`,
    token,
    { method: "PATCH", body: JSON.stringify({ role }) },
  )) as { member: { userId: string; role: "editor" | "viewer" } };
  return body.member;
}

export async function listCollabChat(token: string, roomId: string): Promise<ChatMessage[]> {
  const body = (await collabFetch(`/api/collab/rooms/${encodeURIComponent(roomId)}/chat`, token)) as {
    messages?: ChatMessage[];
  };
  return body.messages ?? [];
}

function attachmentPath(roomId: string, attachmentId: string) {
  return `/api/collab/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

export async function uploadCollabAttachment(
  token: string,
  roomId: string,
  attachmentId: string,
  blob: Blob,
): Promise<void> {
  const response = await fetch(`${resolveCollabHttpBase()}${attachmentPath(roomId, attachmentId)}`, {
    method: "PUT",
    body: blob,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": blob.type || "application/octet-stream",
    },
  });
  if (!response.ok) throw new Error(`附件上传失败：HTTP ${response.status}`);
}

export async function downloadCollabAttachment(token: string, roomId: string, attachmentId: string): Promise<Blob> {
  const response = await fetch(`${resolveCollabHttpBase()}${attachmentPath(roomId, attachmentId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`附件下载失败：HTTP ${response.status}`);
  return new Blob([await response.arrayBuffer()], {
    type: response.headers.get("content-type") || "application/octet-stream",
  });
}

export async function listCollabAttachments(
  token: string,
  roomId: string,
): Promise<{ attachmentId: string; contentType: string }[]> {
  const body = (await collabFetch(`/api/collab/rooms/${encodeURIComponent(roomId)}/attachments`, token)) as {
    attachments?: { attachmentId: string; contentType: string }[];
  };
  return body.attachments ?? [];
}

export type { RoomSettingsInput };
export type { EditPolicy, JoinRole, RoomSummary, RoomDetails, EditRequest, ChatMessage };
