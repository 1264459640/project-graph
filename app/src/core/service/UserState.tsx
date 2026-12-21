import { accountServiceBaseUrl } from "@/core/service/AuthClient";
import { AuthTokenStore } from "@/core/service/AuthTokenStore";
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

interface StoredSessionMeta {
  user: AuthUser;
  serverApiBaseUrl?: string;
  token?: string;
}

export namespace UserState {
  let store: Store;

  export async function init() {
    store = await createStore("user.json");
    await migrateLegacyPlaintextToken();
  }

  async function ensureStore(): Promise<Store> {
    if (!store) {
      store = await createStore("user.json");
      await migrateLegacyPlaintextToken();
    }
    return store;
  }

  async function migrateLegacyPlaintextToken() {
    const raw = await store.get<StoredSessionMeta>("session");
    if (!raw || typeof raw !== "object" || typeof raw.token !== "string" || !raw.token) return;
    const baseUrl = raw.serverApiBaseUrl || (await getServerConfig()).apiBaseUrl;
    try {
      await AuthTokenStore.set(baseUrl, raw.token);
      await store.set("session", { user: raw.user, serverApiBaseUrl: raw.serverApiBaseUrl });
      await store.save();
    } catch (error) {
      console.warn("[auth] 迁移登录凭据到系统凭据库失败，暂时保留旧格式", error);
    }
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
    await s.save();
  }

  export async function getSession(): Promise<StoredSession | null> {
    const s = await ensureStore();
    const raw = await s.get<StoredSessionMeta>("session");
    if (!raw || typeof raw !== "object" || !raw.user) return null;
    const baseUrl = raw.serverApiBaseUrl || (await getServerConfig()).apiBaseUrl;
    let storedToken = "";
    try {
      storedToken = await AuthTokenStore.get(baseUrl);
    } catch (error) {
      console.warn("[auth] 读取系统凭据库失败", error);
    }
    const token = storedToken || (typeof raw.token === "string" ? raw.token : "");
    if (!token) return null;
    return { user: raw.user, token, serverApiBaseUrl: raw.serverApiBaseUrl };
  }
  export async function setSession(session: StoredSession) {
    const s = await ensureStore();
    const baseUrl = session.serverApiBaseUrl || (await getServerConfig()).apiBaseUrl;
    await AuthTokenStore.set(baseUrl, session.token);
    await s.set("session", {
      user: session.user,
      serverApiBaseUrl: session.serverApiBaseUrl,
    });
    await s.save();
  }
  export async function clearSession() {
    const s = await ensureStore();
    const raw = await s.get<StoredSessionMeta>("session");
    const config = await getServerConfig();
    const baseUrls = new Set<string>([
      raw?.serverApiBaseUrl || "",
      config.apiBaseUrl || "",
      raw?.serverApiBaseUrl || config.apiBaseUrl || "",
    ]);
    for (const baseUrl of baseUrls) {
      if (!baseUrl) continue;
      try {
        await AuthTokenStore.clear(baseUrl);
      } catch (error) {
        console.warn("[auth] 清理系统凭据失败", error);
      }
    }
    await s.delete("session");
    await s.save();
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
