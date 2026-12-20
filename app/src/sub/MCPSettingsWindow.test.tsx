// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class Project {
    title = "mcp-demo.prg";
    isDraft = false;
  }
  return {
    Project,
    project: new Project(),
    setEnabled: vi.fn(),
    writeText: vi.fn(async () => {}),
    getDesktopMcpStatus: vi.fn(async () => ({
      running: true,
      url: "http://127.0.0.1:47615/mcp",
      error: null,
    })),
    toast: { success: vi.fn(), error: vi.fn() },
  };
});

vi.mock("@/core/DesktopMcpRuntime", () => ({ getDesktopMcpStatus: mocks.getDesktopMcpStatus }));
vi.mock("@/core/Project", () => ({ Project: mocks.Project }));
vi.mock("@/state", () => ({ activeResourceTabAtom: {} }));
vi.mock("jotai", () => ({ useAtomValue: () => mocks.project }));
vi.mock("@/core/service/Settings", () => ({
  Settings: { use: () => [true, mocks.setEnabled] },
}));
vi.mock("@/core/service/dataManageService/aiEngine/DesktopMcpToolCatalog", () => ({
  createDesktopMcpToolList: () => Array.from({ length: 54 }, (_, index) => ({ name: `tool-${index}` })),
  customDesktopMcpToolCatalog: Array.from({ length: 25 }, (_, index) => ({ name: `custom-${index}` })),
}));
vi.mock("@/core/subWindowOpen", () => ({ createSubWindow: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: mocks.writeText }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({ checked, onCheckedChange, ...props }: any) => (
    <button role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} {...props} />
  ),
}));

import MCPSettingsWindow from "./MCPSettingsWindow";

it("shows the built-in desktop MCP status and copies its client configuration", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<MCPSettingsWindow />));
    await vi.waitFor(() => expect(container.textContent).toContain("运行中"));

    expect(container.textContent).toContain("Project Graph MCP");
    expect(container.textContent).toContain("54 个");
    expect(container.textContent).toContain("29 个内置 + 25 个专用");
    expect(container.textContent).toContain("http://127.0.0.1:47615/mcp");
    expect(container.textContent).toContain('"project-graph"');
    expect(container.textContent).toContain('"type": "streamable-http"');
    expect(container.textContent).toContain("mcp-demo.prg");

    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => toggle.click());
    expect(mocks.setEnabled).toHaveBeenCalledWith(false);

    const copyJsonButton = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("复制 JSON"),
    )!;
    await act(async () => copyJsonButton.click());
    expect(mocks.writeText).toHaveBeenCalledWith(expect.stringContaining('"url": "http://127.0.0.1:47615/mcp"'));
    expect(mocks.toast.success).toHaveBeenCalledWith("MCP 客户端配置已复制");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
