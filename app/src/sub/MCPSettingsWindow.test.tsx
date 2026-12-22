// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class Project {
    title = "mcp-demo.prg";
    isDraft = false;
  }
  return {
    Project,
    project: new Project(),
    setEnabled: vi.fn(),
    settingsEnabled: true,
    writeText: vi.fn(async () => {}),
    setDesktopMcpEnabled: vi.fn(async (enabled: boolean) => ({
      running: enabled,
      url: "http://127.0.0.1:47615/mcp",
      error: null as string | null,
    })),
    getDesktopMcpStatus: vi.fn(
      async (): Promise<{ running: boolean; url: string; error: string | null; errorCode?: string | null }> => ({
        running: true,
        url: "http://127.0.0.1:47615/mcp",
        error: null,
      }),
    ),
    toast: { success: vi.fn(), error: vi.fn() },
    t: vi.fn((key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0
        ? `mcpSettings:${key}:${JSON.stringify(options)}`
        : `mcpSettings:${key}`,
    ),
  };
});

vi.mock("@/core/DesktopMcpRuntime", () => ({
  getDesktopMcpStatus: mocks.getDesktopMcpStatus,
  getDesktopMcpStatusErrorKey: (status?: { error?: string | null; errorCode?: string | null }) => {
    if (!status?.error) return undefined;
    return status.errorCode === "PORT_CONFLICT"
      ? "errors.portConflict"
      : status.errorCode === "SERVER_STOPPED"
        ? "errors.serverStopped"
        : status.errorCode === "STATUS_UNAVAILABLE"
          ? "errors.statusUnavailable"
          : "errors.unknown";
  },
  setDesktopMcpEnabled: mocks.setDesktopMcpEnabled,
}));
vi.mock("@/core/Project", () => ({ Project: mocks.Project }));
vi.mock("@/state", () => ({ activeResourceTabAtom: {} }));
vi.mock("jotai", () => ({ useAtomValue: () => mocks.project }));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    use: () => [
      mocks.settingsEnabled,
      (enabled: boolean) => {
        mocks.settingsEnabled = enabled;
        mocks.setEnabled(enabled);
      },
    ],
  },
}));
vi.mock("@/core/service/dataManageService/aiEngine/DesktopMcpToolCatalog", () => ({
  createDesktopMcpToolList: () => Array.from({ length: 54 }, (_, index) => ({ name: `tool-${index}` })),
  customDesktopMcpToolCatalog: Array.from({ length: 25 }, (_, index) => ({ name: `custom-${index}` })),
}));
vi.mock("@/core/subWindowOpen", () => ({ createSubWindow: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: mocks.writeText }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t }),
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({ checked, onCheckedChange, ...props }: any) => (
    <button role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} {...props} />
  ),
}));

import MCPSettingsWindow from "./MCPSettingsWindow";

beforeEach(() => {
  mocks.settingsEnabled = true;
  mocks.setEnabled.mockReset();
  mocks.setDesktopMcpEnabled.mockReset();
  mocks.setDesktopMcpEnabled.mockImplementation(async (enabled: boolean) => ({
    running: enabled,
    url: "http://127.0.0.1:47615/mcp",
    error: null,
  }));
  mocks.getDesktopMcpStatus.mockReset();
  mocks.getDesktopMcpStatus.mockResolvedValue({
    running: true,
    url: "http://127.0.0.1:47615/mcp",
    error: null,
  });
  mocks.writeText.mockReset();
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
  mocks.t.mockClear();
});

it("shows the built-in desktop MCP status, localizes its copy, and copies its client configuration", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MCPSettingsWindow />));
    await vi.waitFor(() => expect(container.textContent).toContain("mcpSettings:status.running"));

    expect(container.textContent).toContain("mcpSettings:title");
    expect(container.textContent).toContain("mcpSettings:description");
    expect(container.querySelector('[title="mcpSettings:refreshStatus"]')).not.toBeNull();
    expect(container.textContent).toContain("mcpSettings:toggle.title");
    expect(container.textContent).toContain("mcpSettings:toggle.description");
    expect(container.textContent).toContain("mcpSettings:info.currentProject");
    expect(container.textContent).toContain("mcpSettings:info.focusedProject");
    expect(container.textContent).toContain('mcpSettings:info.toolCount:{"count":54}');
    expect(container.textContent).toContain('mcpSettings:info.toolBreakdown:{"builtIn":29,"custom":25}');
    expect(container.textContent).toContain("mcpSettings:info.transport");
    expect(container.textContent).toContain("mcpSettings:info.scope");
    expect(container.textContent).toContain("mcpSettings:connection.title");
    expect(container.textContent).toContain("mcpSettings:clientConfig.title");
    expect(container.textContent).toContain("mcpSettings:footer");
    expect(container.textContent).toContain("http://127.0.0.1:47615/mcp");
    expect(container.textContent).toContain('"project-graph"');
    expect(container.textContent).toContain('"type": "streamable-http"');
    expect(container.textContent).toContain("mcp-demo.prg");

    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-label")).toBe("mcpSettings:toggle.ariaLabel");
    await act(async () => toggle.click());
    expect(mocks.setDesktopMcpEnabled).toHaveBeenCalledWith(false);
    expect(mocks.setEnabled).toHaveBeenCalledWith(false);

    const copyJsonButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("mcpSettings:clientConfig.copyJson"),
    )!;
    await act(async () => copyJsonButton.click());
    expect(mocks.writeText).toHaveBeenCalledWith(expect.stringContaining('"url": "http://127.0.0.1:47615/mcp"'));
    expect(mocks.toast.success).toHaveBeenCalledWith("mcpSettings:clientConfig.copied");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows a retry action for an occupied port and starts the server again without restarting the app", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.getDesktopMcpStatus.mockResolvedValueOnce({
    running: false,
    url: "http://127.0.0.1:47615/mcp",
    error: "Desktop MCP could not bind 127.0.0.1:47615: address already in use",
    errorCode: "PORT_CONFLICT",
  });
  mocks.setDesktopMcpEnabled.mockResolvedValueOnce({
    running: true,
    url: "http://127.0.0.1:47615/mcp",
    error: null,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MCPSettingsWindow />));
    await vi.waitFor(() => expect(container.textContent).toContain("mcpSettings:errors.portConflict"));
    expect(container.textContent).not.toContain("Desktop MCP could not bind");

    const retryButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("mcpSettings:retryStart"),
    )!;
    expect(retryButton).toBeDefined();
    await act(async () => retryButton.click());

    expect(mocks.setDesktopMcpEnabled).toHaveBeenCalledWith(true);
    await vi.waitFor(() => expect(container.textContent).toContain("mcpSettings:status.running"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
