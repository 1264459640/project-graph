import { getCachedAuthToken } from "@/core/service/AuthTokenStore";
import { fetch } from "@tauri-apps/plugin-http";
import { createAuthClient } from "better-auth/client";

export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

// better-auth 要求绝对 URL，非法配置不能让模块加载同步抛错。
export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export const accountServiceBaseUrl = normalizeBaseUrl(
  (import.meta.env.LR_API_BASE_URL ?? "").trim() || "https://hub.graphif.dev",
);

export type AppAuthClient = ReturnType<typeof createAuthClient>;

const clientCache = new Map<string, AppAuthClient>();

export function createAuthClientFor(baseUrl: string): AppAuthClient | null {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!isValidHttpUrl(normalized)) return null;
  const cached = clientCache.get(normalized);
  if (cached) return cached;
  const client = createAuthClient({
    baseURL: `${normalized}/api/auth`,
    plugins: [],
    fetchOptions: {
      customFetchImpl: (input, init) => {
        const token = getCachedAuthToken(normalized);
        const headers = new Headers(init?.headers);
        if (token && !headers.has("authorization")) {
          headers.set("Authorization", `Bearer ${token}`);
        }
        return fetch(input as Parameters<typeof fetch>[0], { ...init, headers } as Parameters<typeof fetch>[1]);
      },
    },
  });
  clientCache.set(normalized, client);
  return client;
}

export const authClient = createAuthClientFor(accountServiceBaseUrl);
