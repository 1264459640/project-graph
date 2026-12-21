import type { ClientToServerMessage, ServerToClientMessage } from "./CollabProtocol";

export type CollabTransportHandlers = {
  onMessage: (msg: ServerToClientMessage) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onError?: (error: Event) => void;
};

let activeCollabHttpBase = "";

/** 由 CollaborationService 在连接前根据账户服务器配置设置协作服务地址 */
export function setActiveCollabHttpBase(base: string) {
  activeCollabHttpBase = base.trim().replace(/\/+$/, "");
}

export function deriveCollabHttpBase(apiBaseUrl: string, collabBaseUrl = ""): string {
  const explicitCollab = collabBaseUrl.trim().replace(/\/+$/, "");
  if (explicitCollab) return explicitCollab;
  const envCollab = (import.meta.env.LR_COLLAB_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (envCollab) return envCollab;
  const api = apiBaseUrl.trim().replace(/\/+$/, "");
  if (!api) return "";
  try {
    const url = new URL(api);
    if (url.port === "3000" || url.port === "3010") {
      url.port = "3100";
      return url.origin;
    }
    if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
      url.port = "3100";
      return url.origin;
    }
    if (url.hostname.startsWith("hub.") || url.hostname.startsWith("api.")) {
      url.hostname = url.hostname.replace(/^(hub|api)\./, "collab.");
      return url.origin;
    }
    return url.origin;
  } catch {
    return api;
  }
}

/**
 * 将账户服务地址转为协作服务地址。
 * 优先使用账户设置中的协作地址，其次 LR_COLLAB_BASE_URL，最后按 LR_API_BASE_URL 推导。
 */
export function resolveCollabHttpBase(): string {
  if (activeCollabHttpBase) return activeCollabHttpBase;
  const envCollab = (import.meta.env.LR_COLLAB_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (envCollab) return envCollab;
  const api = import.meta.env.LR_API_BASE_URL;
  if (!api) return "";
  return deriveCollabHttpBase(String(api));
}

export function resolveCollabWsUrl(token: string): string {
  const httpBase = resolveCollabHttpBase();
  if (!httpBase) throw new Error("COLLAB_BASE_URL_MISSING");
  const url = new URL(httpBase);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.searchParams.set("token", token);
  return url.toString();
}

/** 心跳间隔：需明显小于服务端 60s 超时 */
const HEARTBEAT_INTERVAL_MS = 20_000;

export class CollabTransport {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(token: string, handlers: CollabTransportHandlers) {
    this.disconnect();
    const url = resolveCollabWsUrl(token);
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.send({ type: "auth", token });
      // 立即发一次心跳，再按固定间隔持续发送
      this.send({ type: "ping" });
      this.pingTimer = setInterval(() => {
        this.send({ type: "ping" });
      }, HEARTBEAT_INTERVAL_MS);
      handlers.onOpen?.();
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as ServerToClientMessage;
        handlers.onMessage(msg);
      } catch {
        /* ignore */
      }
    };

    ws.onerror = (event) => {
      handlers.onError?.(event);
    };

    ws.onclose = () => {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      handlers.onClose?.();
    };
  }

  send(msg: ClientToServerMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  disconnect() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
      this.ws = null;
    }
  }
}
