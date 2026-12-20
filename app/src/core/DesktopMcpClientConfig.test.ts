import { describe, expect, it } from "vitest";
import { createDesktopMcpClientConfig, DESKTOP_MCP_DEFAULT_URL } from "./DesktopMcpClientConfig";

describe("desktop MCP client config", () => {
  it("builds a copyable Streamable HTTP client configuration", () => {
    expect(JSON.parse(createDesktopMcpClientConfig())).toEqual({
      mcpServers: {
        "project-graph": {
          type: "streamable-http",
          url: DESKTOP_MCP_DEFAULT_URL,
        },
      },
    });
  });

  it("uses the reported server URL when it differs from the default", () => {
    expect(JSON.parse(createDesktopMcpClientConfig("http://127.0.0.1:50000/mcp"))).toEqual({
      mcpServers: {
        "project-graph": {
          type: "streamable-http",
          url: "http://127.0.0.1:50000/mcp",
        },
      },
    });
  });
});
