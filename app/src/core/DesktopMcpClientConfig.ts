export const DESKTOP_MCP_DEFAULT_URL = "http://127.0.0.1:47615/mcp";

export function createDesktopMcpClientConfig(url = DESKTOP_MCP_DEFAULT_URL): string {
  return JSON.stringify(
    {
      mcpServers: {
        "project-graph": {
          type: "streamable-http",
          url,
        },
      },
    },
    null,
    2,
  );
}
