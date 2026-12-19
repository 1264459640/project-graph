import { accountServiceBaseUrl } from "@/core/service/AuthClient";
import type { AuthUser } from "@/state";
import { createStore } from "@/utils/store";
import { Store } from "@tauri-apps/plugin-store";

export interface StoredSession {
  user: AuthUser;
  token: string;
  serverApiBaseUrl?: string;
}

export interface ServerConfig {
  apiBaseUrl: string;
  /** 留空时按 apiBaseUrl 自动推导（同主机 3100 端口或 collab 子域） */
  collabBaseUrl: string;
}

export const DEFAULT_SERVER_CONFIG: ServerConfig = {
  apiBaseUrl: accountServiceBaseUrl,
  collabBaseUrl: "",
};

export namespace UserState {
  let store: Store;

  export async function init() {
    store = await createStore("user.json");
  }

  async function ensureStore(): Promise<Store> {
    if (!store) store = await createStore("user.json");
    return store;
  }

  export async function getServerConfig(): Promise<ServerConfig> {
    const s = await ensureStore();
    const saved = await s.get<Partial<ServerConfig>>("server");
    const apiBaseUrl =
      typeof saved?.apiBaseUrl === "string" && saved.apiBaseUrl.trim()
        ? saved.apiBaseUrl.trim()
        : accountServiceBaseUrl;
    const collabBaseUrl = typeof saved?.collabBaseUrl === "string" ? saved.collabBaseUrl.trim() : "";
    return { apiBaseUrl, collabBaseUrl };
  }

  export async function setServerConfig(config: ServerConfig) {
    const s = await ensureStore();
    await s.set("server", {
      apiBaseUrl: config.apiBaseUrl.trim(),
      collabBaseUrl: config.collabBaseUrl.trim(),
    });
  }

  export async function getSession(): Promise<StoredSession | null> {
    const s = await ensureStore();
    return (await s.get<StoredSession>("session")) ?? null;
  }
  export async function setSession(session: StoredSession) {
    const s = await ensureStore();
    await s.set("session", session);
  }
  export async function clearSession() {
    const s = await ensureStore();
    await s.delete("session");
  }

  /** @deprecated 改用 getSession/setSession */
  export async function getToken() {
    const session = await getSession();
    return session?.token ?? "";
  }
  /** @deprecated 改用 setSession */
  export async function setToken(token: string) {
    const existing = await getSession();
    if (existing) {
      await setSession({ ...existing, token });
    } else {
      await setSession({
        user: { id: "", email: "", name: "", emailVerified: false, createdAt: new Date(), updatedAt: new Date() },
        token,
      });
    }
  }
}
