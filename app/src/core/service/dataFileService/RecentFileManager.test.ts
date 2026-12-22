import { beforeEach, describe, expect, it, vi } from "vitest";
import { URI } from "vscode-uri";

const mocks = vi.hoisted(() => {
  const values = new Map<string, unknown>();
  const store = {
    get: vi.fn(async (key: string) => values.get(key)),
    set: vi.fn(async (key: string, value: unknown) => {
      values.set(key, structuredClone(value));
    }),
    save: vi.fn(async () => undefined),
  };
  return { values, store };
});

vi.mock("@/utils/store", () => ({
  createStore: vi.fn(async () => mocks.store),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({
  exists: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

import { exists } from "@tauri-apps/plugin-fs";
import { toast } from "sonner";
import { RecentFileManager } from "./RecentFileManager";

const existsMock = vi.mocked(exists);

describe("RecentFileManager validation", () => {
  beforeEach(async () => {
    mocks.values.clear();
    mocks.store.save.mockClear();
    existsMock.mockReset();
    vi.mocked(toast.error).mockClear();
    await RecentFileManager.init();
  });

  it("checks recent files by filesystem path and persists removal of missing entries", async () => {
    const existing = URI.file("/projects/existing.prg");
    const missing = URI.file("/projects/missing.prg");
    await mocks.store.set("recentFiles", [
      { uri: existing.toString(), time: 2 },
      { uri: missing.toString(), time: 1 },
    ]);
    existsMock.mockImplementation(async (path) => path === existing.fsPath);

    await RecentFileManager.validAndRefreshRecentFiles();

    expect(existsMock).toHaveBeenCalledWith(existing.fsPath);
    expect(existsMock).toHaveBeenCalledWith(missing.fsPath);
    expect(existsMock).not.toHaveBeenCalledWith(existing.toString());
    expect(mocks.store.save).toHaveBeenCalled();
    const stored = mocks.values.get("recentFiles") as { uri: string; time: number }[];
    expect(stored.map((item) => item.uri)).toEqual([existing.toString()]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("keeps entries that fail validation and notifies the user", async () => {
    const file = URI.file("/projects/unreadable.prg");
    await mocks.store.set("recentFiles", [{ uri: file.toString(), time: 1 }]);
    existsMock.mockRejectedValue(new Error("permission denied"));

    await RecentFileManager.validAndRefreshRecentFiles();

    const stored = mocks.values.get("recentFiles") as { uri: string }[];
    expect(stored.map((item) => item.uri)).toEqual([file.toString()]);
    expect(toast.error).toHaveBeenCalledOnce();
  });
});
