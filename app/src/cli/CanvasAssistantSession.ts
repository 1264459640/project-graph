import {
  diffStageMap,
  findDanglingStageRefs,
  normalizeStageMapDoc,
  patchStageMap,
  type StageMapDoc,
} from "@/core/service/collaboration/stageMap";
import { cloneStageDoc } from "@/core/service/canvasAssistant/assistantBuilders";

export interface AssistantSessionConfig {
  apiBaseUrl: string;
  collabBaseUrl: string;
  token: string;
  email?: string;
  userId?: string;
  name?: string;
}

export interface RoomJoinResponse {
  roomId: string;
  inviteCode: string;
  version: number;
  stage: StageMapDoc;
  members: Array<{ userId: string; role: string; name: string; email: string }>;
  you: { userId: string; role: string; name: string; email: string };
  roomCode?: string;
  title?: string;
}

export interface AssistantServerMessage {
  type: string;
  [key: string]: any;
}

export interface AssistantPresence {
  sessionId: string;
  userId: string;
  role: string;
  name: string;
  email: string;
  color: string;
}

export interface AssistantLock {
  objectId: string;
  sessionId: string;
  userId: string;
  name: string;
  expiresAt: number;
}

export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function deriveCollabBaseUrl(apiBaseUrl: string, explicitCollab?: string): string {
  if (explicitCollab?.trim()) return normalizeBaseUrl(explicitCollab);
  const api = normalizeBaseUrl(apiBaseUrl);
  try {
    const url = new URL(api);
    if (url.port === "3000" || url.port === "3010" || url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      url.port = "3100";
      return url.origin;
    }
    if (url.hostname.startsWith("hub.") || url.hostname.startsWith("api.")) {
      url.hostname = url.hostname.replace(/^(hub|api)\./, "collab.");
    }
    return url.origin;
  } catch {
    return api;
  }
}

export async function authJson<T>(url: string, init: RequestInit, token?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(url, { ...init, headers });
  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const message =
      body && typeof body === "object" && ("error" in body || "message" in body)
        ? String((body as Record<string, unknown>).error ?? (body as Record<string, unknown>).message)
        : text || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

export async function registerAssistantAccount(
  apiBaseUrl: string,
  email: string,
  password: string,
  name: string,
): Promise<{ token: string; user?: { id?: string; email?: string; name?: string } }> {
  const api = normalizeBaseUrl(apiBaseUrl);
  await authJson(`${api}/api/auth/sign-up/email`, {
    method: "POST",
    body: JSON.stringify({ email, password, name }),
  });
  return signInAssistantAccount(api, email, password);
}

export async function signInAssistantAccount(
  apiBaseUrl: string,
  email: string,
  password: string,
): Promise<{ token: string; user?: { id?: string; email?: string; name?: string } }> {
  const api = normalizeBaseUrl(apiBaseUrl);
  const response = await fetch(`${api}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const headerToken = response.headers.get("set-auth-token") ?? "";
  const text = await response.text();
  let body: any;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    throw new Error(body?.message ?? body?.error ?? text ?? `登录失败 HTTP ${response.status}`);
  }
  const token = String(body?.token ?? headerToken ?? "");
  if (!token) throw new Error("登录响应中没有 token");
  return { token, user: body?.user };
}

export async function joinRoomHttp(
  config: AssistantSessionConfig,
  options: { roomId?: string; roomCode?: string; inviteCode?: string; password?: string },
): Promise<RoomJoinResponse> {
  const body: Record<string, string> = {};
  if (options.roomId) body.roomId = options.roomId;
  if (options.roomCode) body.roomCode = options.roomCode;
  if (options.inviteCode) body.inviteCode = options.inviteCode;
  if (options.password) body.password = options.password;
  return authJson<RoomJoinResponse>(
    `${config.collabBaseUrl}/api/collab/rooms/join`,
    { method: "POST", body: JSON.stringify(body) },
    config.token,
  );
}

export function resolveRoomLookup(roomInput: string): { roomId?: string; roomCode?: string; inviteCode?: string } {
  const value = roomInput.trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return { roomId: value };
  }
  if (/^[A-Za-z0-9]{8}$/.test(value) && !/[-_]/.test(value)) {
    return { inviteCode: value.toUpperCase() };
  }
  return { roomCode: value.toLowerCase() };
}

export class CanvasAssistantSession {
  private ws: WebSocket | null = null;
  private readonly unconsumed: AssistantServerMessage[] = [];
  private readonly waiters = new Set<{
    predicate: (msg: AssistantServerMessage) => boolean;
    resolve: (msg: AssistantServerMessage) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private closedResolver: (() => void) | null = null;

  roomId = "";
  roomCode = "";
  title = "";
  version = 0;
  doc: StageMapDoc = { objects: {}, order: [] };
  you: { sessionId: string; userId: string; role: string; name: string } = {
    sessionId: "",
    userId: "",
    role: "",
    name: "",
  };
  presences: AssistantPresence[] = [];
  locks: AssistantLock[] = [];
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly config: AssistantSessionConfig) {}

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  get isEditor(): boolean {
    return this.you.role === "owner" || this.you.role === "editor";
  }

  get otherPresences(): AssistantPresence[] {
    return this.presences.filter((presence) => presence.sessionId !== this.you.sessionId);
  }

  private get wsUrl(): string {
    const url = new URL(this.config.collabBaseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/ws";
    url.search = "";
    url.searchParams.set("token", this.config.token);
    return url.toString();
  }

  async connectAndJoin(joined: RoomJoinResponse, timeoutMs = 15_000): Promise<void> {
    this.roomId = joined.roomId;
    this.roomCode = joined.roomCode ?? "";
    this.title = joined.title ?? "";
    this.version = joined.version;
    this.doc = normalizeStageMapDoc(joined.stage);
    this.you = {
      sessionId: "",
      userId: joined.you.userId,
      role: joined.you.role,
      name: joined.you.name,
    };
    this.ws = new WebSocket(this.wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("连接协作 WebSocket 超时")), timeoutMs);
      this.ws!.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws!.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("连接协作 WebSocket 失败"));
      });
    });
    this.ws.addEventListener("message", (event) => {
      let message: AssistantServerMessage;
      try {
        message = JSON.parse(String(event.data)) as AssistantServerMessage;
      } catch {
        return;
      }
      this.onMessage(message);
    });
    this.ws.addEventListener("close", () => {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      for (const waiter of this.waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error("协作连接已关闭"));
      }
      this.waiters.clear();
      this.closedResolver?.();
      this.closedResolver = null;
    });
    this.pingTimer = setInterval(() => {
      if (this.isConnected) this.send({ type: "ping" });
    }, 20_000);

    this.send({ type: "auth", token: this.config.token });
    await this.waitForMessage((msg) => msg.type === "auth_ok", timeoutMs);
    this.send({ type: "join", roomId: this.roomId });
    const serverJoined = await this.waitForMessage((msg) => msg.type === "joined", timeoutMs);
    this.version = Number(serverJoined.version ?? this.version);
    this.doc = normalizeStageMapDoc(serverJoined.stage as StageMapDoc);
    this.you.sessionId = String(serverJoined.you?.sessionId ?? "");
    this.you.role = String(serverJoined.you?.role ?? this.you.role);
    this.you.name = String(serverJoined.you?.name ?? this.you.name);
    this.presences = Array.isArray(serverJoined.presences) ? (serverJoined.presences as AssistantPresence[]) : [];
    this.locks = Array.isArray(serverJoined.locks) ? (serverJoined.locks as AssistantLock[]) : [];
  }

  private onMessage(message: AssistantServerMessage) {
    if (message.type === "presence") {
      const presence = message.presence as AssistantPresence;
      if (message.event === "join") {
        const index = this.presences.findIndex((item) => item.sessionId === presence.sessionId);
        if (index >= 0) this.presences[index] = presence;
        else this.presences.push(presence);
      } else if (message.event === "leave") {
        this.presences = this.presences.filter((item) => item.sessionId !== presence.sessionId);
      }
    } else if (message.type === "member_update") {
      const member = message.member as { userId?: string; role?: string; name?: string };
      if (member?.userId === this.you.userId) {
        if (member.role) this.you.role = member.role;
        if (member.name) this.you.name = member.name;
      }
    } else if (message.type === "lock_changed") {
      this.locks = Array.isArray(message.locks) ? (message.locks as AssistantLock[]) : [];
    } else if (message.type === "op") {
      const version = Number(message.version ?? 0);
      if (version > this.version) {
        try {
          this.doc = patchStageMap(this.doc, message.delta);
          this.version = version;
        } catch (error) {
          console.error("[assistant] 应用远端 op 失败，等待后续拒绝/刷新", error);
        }
      }
    }
    for (const waiter of [...this.waiters]) {
      if (waiter.predicate(message)) {
        this.waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(message);
        return;
      }
    }
    this.unconsumed.push(message);
  }

  send(message: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("协作 WebSocket 未连接");
    }
    this.ws.send(JSON.stringify(message));
  }

  waitForMessage(
    predicate: (msg: AssistantServerMessage) => boolean,
    timeoutMs = 15_000,
  ): Promise<AssistantServerMessage> {
    const index = this.unconsumed.findIndex(predicate);
    if (index >= 0) {
      const [message] = this.unconsumed.splice(index, 1);
      return Promise.resolve(message);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          reject(new Error("等待协作消息超时"));
        }, timeoutMs),
      };
      this.waiters.add(waiter);
    });
  }

  async waitUntil(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
      if (!this.isConnected) throw new Error("协作连接已断开");
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  async waitForOtherPresence(timeoutMs: number): Promise<void> {
    await this.waitUntil(() => this.otherPresences.length > 0, timeoutMs, "其他协作者上线");
  }

  async waitForEditor(timeoutMs: number): Promise<void> {
    await this.waitUntil(() => this.isEditor, timeoutMs, "助手获得编辑权限");
  }

  async requestEditPermission(message = "画布助手申请编辑权限") {
    return authJson<{ request?: { id?: string; status?: string }; id?: string; status?: string }>(
      `${this.config.collabBaseUrl}/api/collab/rooms/${this.roomId}/edit-requests`,
      { method: "POST", body: JSON.stringify({ message }) },
      this.config.token,
    );
  }

  async sendChat(text: string): Promise<void> {
    if (!text.trim()) return;
    this.send({ type: "chat", text: text.trim().slice(0, 2000) });
  }

  async applyDocChange(
    mutate: (doc: StageMapDoc) => StageMapDoc,
    timeoutMs = 15_000,
  ): Promise<{ changed: boolean; version: number }> {
    let lastReason = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      const candidate = normalizeStageMapDoc(mutate(cloneStageDoc(this.doc)));
      const dangling = findDanglingStageRefs(candidate);
      if (dangling.length > 0) throw new Error(`生成内容包含无效的对象引用：${dangling[0].uuid}`);
      const delta = diffStageMap(this.doc, candidate);
      if (!delta) return { changed: false, version: this.version };
      const opId = `assistant-${crypto.randomUUID()}`;
      const responsePromise = this.waitForMessage(
        (msg) => (msg.type === "op" && msg.opId === opId) || (msg.type === "reject" && msg.reasonKind !== "locked"),
        timeoutMs,
      );
      this.send({ type: "op", baseVersion: this.version, delta, opId });
      const response = await responsePromise;
      if (response.type === "op" && response.opId === opId) {
        return { changed: true, version: this.version };
      }
      if (response.type === "reject") {
        lastReason = String(response.reason ?? "操作被拒绝");
        if (response.stage && response.serverVersion !== undefined) {
          this.doc = normalizeStageMapDoc(response.stage as StageMapDoc);
          this.version = Number(response.serverVersion);
          continue;
        }
        throw new Error(`协作编辑被拒绝：${lastReason}`);
      }
    }
    throw new Error(`协作编辑多次冲突未完成：${lastReason}`);
  }

  async close(): Promise<void> {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    if (ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500);
      this.closedResolver = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.close();
    });
  }
}
