import { builtInToolCatalog } from "./BuiltInToolRegistry";
import { getBuiltInToolCliEntries } from "./BuiltInToolCliAdapter";
import {
  createDesktopMcpToolList,
  customDesktopMcpToolCatalog,
  getCustomDesktopMcpTool,
} from "./DesktopMcpToolCatalog";
import { describe, expect, it } from "vitest";

const expectedCustomToolNames = [
  "get_current_project",
  "list_open_projects",
  "switch_project",
  "open_project",
  "save_project",
  "close_project",
  "get_viewport",
  "focus_objects",
  "zoom_to_fit",
  "reset_view",
  "undo",
  "redo",
  "select_all",
  "clear_selection",
  "create_section",
  "move_nodes",
  "delete_edges",
  "create_undirected_edge",
  "reverse_edges",
  "toggle_checkmark",
  "export_image",
  "export_tree_text",
  "create_graph",
  "layout_graph",
  "check_layout",
];

describe("Desktop MCP tool catalog", () => {
  it("exposes the 29 native built-in tools plus exactly 25 desktop-only tools", () => {
    const tools = createDesktopMcpToolList();
    expect(tools).toHaveLength(54);
    expect(tools.slice(0, 29).map(({ name }) => name)).toEqual(builtInToolCatalog.map(({ name }) => name));
    expect(tools.slice(29).map(({ name }) => name)).toEqual(expectedCustomToolNames);
    expect(customDesktopMcpToolCatalog.map(({ name }) => name)).toEqual(expectedCustomToolNames);
    expect(new Set(tools.map(({ name }) => name)).size).toBe(54);
  });

  it("keeps the existing chat and CLI catalogs at their native 29 tools", () => {
    expect(builtInToolCatalog).toHaveLength(29);
    expect(getBuiltInToolCliEntries()).toHaveLength(29);
    for (const name of expectedCustomToolNames) {
      expect(builtInToolCatalog.some((definition) => definition.name === name)).toBe(false);
      expect(getBuiltInToolCliEntries().some((definition) => definition.name === name)).toBe(false);
    }
  });

  it("gives every MCP tool descriptions, object schemas, titles, and complete safety annotations", () => {
    for (const tool of createDesktopMcpToolList()) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(tool.title.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema.type).toBe("object");
      expect(tool.annotations).toEqual({
        title: tool.title,
        readOnlyHint: expect.any(Boolean),
        destructiveHint: expect.any(Boolean),
        idempotentHint: expect.any(Boolean),
        openWorldHint: expect.any(Boolean),
      });
    }
  });

  it("marks read-only, destructive, idempotent, and open-world desktop tools accurately", () => {
    const annotationsFor = (name: string) => createDesktopMcpToolList().find((tool) => tool.name === name)!.annotations;

    expect(annotationsFor("get_current_project")).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(annotationsFor("open_project")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
    expect(annotationsFor("close_project")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
    expect(annotationsFor("save_project")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(annotationsFor("create_section")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(annotationsFor("move_nodes")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(annotationsFor("create_undirected_edge")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(annotationsFor("reverse_edges")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(annotationsFor("toggle_checkmark")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(annotationsFor("undo")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(annotationsFor("export_image")).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(annotationsFor("get_all_nodes")).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(annotationsFor("delete_all_nodes")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(annotationsFor("search_and_add_image_node")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
    expect(annotationsFor("sort_selected_nodes_by_y")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(annotationsFor("sort_selected_nodes_by_x")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect(annotationsFor("create_graph")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
    expect(annotationsFor("layout_graph")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
    expect(annotationsFor("check_layout")).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("validates strict desktop inputs without accepting project paths", () => {
    const openProject = getCustomDesktopMcpTool("open_project")!;
    expect(openProject.inputSchema.safeParse({ path: "D:/secret.prg" }).success).toBe(false);
    expect(openProject.inputSchema.safeParse({}).success).toBe(true);

    const switchProject = getCustomDesktopMcpTool("switch_project")!;
    expect(switchProject.inputSchema.safeParse({}).success).toBe(false);
    expect(switchProject.inputSchema.safeParse({ projectId: "tab-1" }).success).toBe(true);

    const moveNodes = getCustomDesktopMcpTool("move_nodes")!;
    expect(moveNodes.inputSchema.safeParse({ moves: [{ ref: "e1", dx: 1, dy: 2 }] }).success).toBe(false);
    expect(moveNodes.inputSchema.safeParse({ moves: [{ ref: "n1", dx: 1, dy: 2 }] }).success).toBe(true);

    const undirected = getCustomDesktopMcpTool("create_undirected_edge")!;
    expect(undirected.inputSchema.safeParse({ refs: ["n1", "n1"] }).success).toBe(false);
    expect(undirected.inputSchema.safeParse({ refs: ["n1", "n2"] }).success).toBe(true);

    const exportImage = getCustomDesktopMcpTool("export_image")!;
    expect(exportImage.inputSchema.parse({})).toEqual({
      format: "png",
      scope: "all",
      maxDimension: 1920,
    });

    const createGraph = getCustomDesktopMcpTool("create_graph")!;
    expect(
      createGraph.inputSchema.safeParse({
        nodes: [
          { key: "a", text: "A", color: [255, 0, 0, 1] },
          { key: "b", text: "B" },
        ],
        edges: [{ source: "a", target: "b", text: "连接" }],
        sectionTitle: "测试图",
      }).success,
    ).toBe(true);
    expect(
      createGraph.inputSchema.safeParse({
        nodes: [
          { key: "a", text: "A" },
          { key: "a", text: "B" },
        ],
      }).success,
    ).toBe(false);
    expect(createGraph.inputSchema.safeParse({ nodes: [{ key: "a", text: "A", color: [256, 0, 0, 1] }] }).success).toBe(
      false,
    );

    const layoutGraph = getCustomDesktopMcpTool("layout_graph")!;
    expect(layoutGraph.inputSchema.parse({ refs: ["n1", "n2"] })).toEqual({
      refs: ["n1", "n2"],
      strategy: "auto",
      direction: "horizontal",
    });
    expect(layoutGraph.inputSchema.safeParse({ refs: ["n1", "n1"] }).success).toBe(false);

    const checkLayout = getCustomDesktopMcpTool("check_layout")!;
    expect(checkLayout.inputSchema.safeParse({}).success).toBe(true);
    expect(checkLayout.inputSchema.safeParse({ refs: ["e1"] }).success).toBe(false);
  });
});
