import { invoke } from "@tauri-apps/api/core";

const memoryTokens = new Map<string, string>();

function normalizeBaseUrl(baseUrl: string) {
  return baseUrl.trim().replace(/\/+$/, "");
}

function accountKey(baseUrl: string) {
  return `session-token:${normalizeBaseUrl(baseUrl)}`;
}

function isTauriRuntime() {
  return (
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI_OS_PLUGIN_INTERNALS__" in window)
  );
}

function webStorageKey(baseUrl: string) {
  return `pg_auth_token:${normalizeBaseUrl(baseUrl)}`;
}

export function getCachedAuthToken(baseUrl: string): string {
  return memoryTokens.get(normalizeBaseUrl(baseUrl)) ?? "";
}

export namespace AuthTokenStore {
  export async function get(baseUrl: string): Promise<string> {
    const normalized = normalizeBaseUrl(baseUrl);
    const cached = memoryTokens.get(normalized);
    if (cached !== undefined) return cached;
    if (!isTauriRuntime()) {
      const value = typeof localStorage !== "undefined" ? (localStorage.getItem(webStorageKey(normalized)) ?? "") : "";
      memoryTokens.set(normalized, value);
      return value;
    }
    const secret = await invoke<string | null>("auth_secret_get", { account: accountKey(normalized) });
    const value = typeof secret === "string" ? secret : "";
    memoryTokens.set(normalized, value);
    return value;
  }

  export async function set(baseUrl: string, token: string): Promise<void> {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized) throw new Error("账户服务器地址为空，无法保存登录凭据");
    memoryTokens.set(normalized, token);
    if (!isTauriRuntime()) {
      if (typeof localStorage !== "undefined") localStorage.setItem(webStorageKey(normalized), token);
      return;
    }
    await invoke("auth_secret_set", { account: accountKey(normalized), secret: token });
  }

  export async function clear(baseUrl: string): Promise<void> {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized) return;
    memoryTokens.delete(normalized);
    if (!isTauriRuntime()) {
      if (typeof localStorage !== "undefined") localStorage.removeItem(webStorageKey(normalized));
      return;
    }
    await invoke("auth_secret_delete", { account: accountKey(normalized) });
  }
}
