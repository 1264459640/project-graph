import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-store", () => ({
  LazyStore: class {
    async init() {}
    async entries() {
      return [];
    }
    async set() {}
    async save() {}
  },
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: {
    confirm: vi.fn(),
    buttons: vi.fn(),
  },
}));

vi.mock("@/utils/platform", () => ({
  isMac: false,
}));

describe("desktop MCP settings", () => {
  it("keeps the desktop MCP server disabled by default", async () => {
    const { settingsSchema } = await import("./Settings");

    expect(settingsSchema.parse({}).aiDesktopMcpEnabled).toBe(false);
  });
});
