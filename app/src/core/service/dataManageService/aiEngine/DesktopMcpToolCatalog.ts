import { builtInToolCatalog } from "./BuiltInToolRegistry";
import z from "zod/v4";

export type DesktopMcpToolAnnotations = Readonly<{
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}>;

type JsonSchema = Record<string, unknown>;

export type DesktopMcpWireTool = Readonly<{
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  annotations: DesktopMcpToolAnnotations;
}>;

const objectRefSchema = z
  .string()
  .regex(/^(?:n|e)[1-9]\d*$/)
  .describe("当前项目中的对象引用，例如 n1 或 e1");
const nodeRefSchema = z
  .string()
  .regex(/^n[1-9]\d*$/)
  .describe("当前项目中的节点引用，例如 n1");
const edgeRefSchema = z
  .string()
  .regex(/^e[1-9]\d*$/)
  .describe("当前项目中的连线引用，例如 e1");
const projectIdSchema = z.string().min(1).describe("由 get_current_project 或 list_open_projects 返回的稳定工程标识");

const pointSchema = z.object({ x: z.number(), y: z.number() });
const rectangleSchema = z.object({
  left: z.number(),
  top: z.number(),
  right: z.number(),
  bottom: z.number(),
  width: z.number(),
  height: z.number(),
  center: pointSchema,
});
const viewportSchema = z.object({
  camera: z.object({
    location: pointSchema,
    scale: z.number(),
  }),
  world: rectangleSchema,
  renderer: z.object({
    width: z.number(),
    height: z.number(),
  }),
});
const projectKindSchema = z.enum(["file", "draft", "collab", "other"]);
const projectStateSchema = z.enum(["saved", "unsaved", "stashed"]);
const projectSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  uri: z.string(),
  kind: projectKindSchema,
  projectState: projectStateSchema,
  isDirty: z.boolean(),
  isActive: z.boolean(),
  objectCount: z.number().int().nonnegative(),
});

const emptyInputSchema = z.object({}).strict();

const projectSummaryOutput = {
  project: projectSummarySchema.nullable(),
};
const projectViewportOutput = {
  projectId: z.string(),
  viewport: viewportSchema,
};
const projectSelectionOutput = {
  projectId: z.string(),
  selectedCount: z.number().int().nonnegative(),
};
const graphColorSchema = z
  .tuple([z.number().min(0).max(255), z.number().min(0).max(255), z.number().min(0).max(255), z.number().min(0).max(1)])
  .describe("[R,G,B,A]，RGB 为 0~255，A 为 0~1；省略时使用透明色");
const graphLabelModeSchema = z.enum(["bezier", "straight"]);
const graphLayoutStrategySchema = z.enum(["auto", "layered", "circular", "force"]);
const graphLayoutResolvedStrategySchema = z.enum(["layered", "circular", "force"]);
const graphLayoutDirectionSchema = z.enum(["horizontal", "vertical"]);
const graphLineStyleSchema = z.enum(["straight", "bezier", "vertical"]);
const graphLayoutMetricsSchema = z.object({
  nodeOverlapCount: z.number().int().nonnegative(),
  labelLabelOverlapCount: z.number().int().nonnegative(),
  labelNodeOverlapCount: z.number().int().nonnegative(),
  edgeCrossingCount: z.number().int().nonnegative(),
  edgeLabelCrossingCount: z.number().int().nonnegative(),
  edgeNodeIntersectionCount: z.number().int().nonnegative(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  area: z.number().nonnegative(),
});
const graphLayoutBoundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
const graphLayoutConflictsSchema = z.object({
  nodeOverlaps: z.array(z.tuple([nodeRefSchema, nodeRefSchema])),
  labelLabelOverlaps: z.array(z.tuple([edgeRefSchema, edgeRefSchema])),
  labelNodeOverlaps: z.array(z.tuple([edgeRefSchema, nodeRefSchema])),
  edgeCrossings: z.array(z.tuple([edgeRefSchema, edgeRefSchema])),
  edgeLabelCrossings: z.array(z.tuple([edgeRefSchema, edgeRefSchema])),
  edgeNodeIntersections: z.array(z.tuple([edgeRefSchema, nodeRefSchema])),
});

export type CustomDesktopMcpToolDefinition = Readonly<{
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodObject;
  outputSchema: z.ZodType;
  annotations: DesktopMcpToolAnnotations;
  requiresActiveProject: boolean;
}>;

function defineCustomTool<TInput extends z.ZodObject, TOutput extends z.ZodType>(definition: {
  name: string;
  title: string;
  description: string;
  inputSchema: TInput;
  outputSchema: TOutput;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
  requiresActiveProject?: boolean;
}): CustomDesktopMcpToolDefinition {
  return Object.freeze({
    name: definition.name,
    title: definition.title,
    description: definition.description,
    inputSchema: definition.inputSchema,
    outputSchema: definition.outputSchema,
    annotations: Object.freeze({
      title: definition.title,
      readOnlyHint: definition.readOnlyHint,
      destructiveHint: definition.destructiveHint,
      idempotentHint: definition.idempotentHint,
      openWorldHint: definition.openWorldHint,
    }),
    requiresActiveProject: definition.requiresActiveProject ?? true,
  });
}

export const customDesktopMcpToolCatalog: readonly CustomDesktopMcpToolDefinition[] = Object.freeze([
  defineCustomTool({
    name: "get_current_project",
    title: "获取当前工程",
    description:
      "返回当前聚焦工程标签页的稳定标识、名称、URI、类型、保存状态和对象数量；没有打开工程时 project 为 null，不会创建工程。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object(projectSummaryOutput),
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    requiresActiveProject: false,
  }),
  defineCustomTool({
    name: "list_open_projects",
    title: "列出已打开工程",
    description: "列出桌面端所有仍处于打开状态的工程标签页及其稳定标识，并指出当前聚焦工程。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object({
      projects: z.array(projectSummarySchema),
      activeProjectId: z.string().nullable(),
    }),
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    requiresActiveProject: false,
  }),
  defineCustomTool({
    name: "switch_project",
    title: "切换工程",
    description: "按稳定工程标识聚焦一个已经打开的工程标签页；后续工程工具将以该聚焦工程为目标。",
    inputSchema: z
      .object({
        projectId: projectIdSchema,
      })
      .strict(),
    outputSchema: z.object({
      project: projectSummarySchema,
    }),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
    requiresActiveProject: false,
  }),
  defineCustomTool({
    name: "open_project",
    title: "打开工程",
    description: "打开桌面端原生 .prg 文件选择器，由用户在界面中选择工程；不接收文件路径，不会静默创建工程。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object({
      opened: z.boolean(),
      cancelled: z.boolean(),
      project: projectSummarySchema.nullable(),
    }),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
    requiresActiveProject: false,
  }),
  defineCustomTool({
    name: "save_project",
    title: "保存当前工程",
    description: "保存当前聚焦工程；草稿或协作工程会打开桌面端原生保存对话框。用户取消保存时返回 cancelled=true。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object({
      saved: z.boolean(),
      cancelled: z.boolean(),
      project: projectSummarySchema,
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  }),
  defineCustomTool({
    name: "close_project",
    title: "关闭当前工程",
    description:
      "关闭当前聚焦工程，并沿用桌面端的未保存内容保护：未保存工程会显示原生保存/不保存/取消对话框。用户取消时工程保持打开。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object({
      closed: z.boolean(),
      cancelled: z.boolean(),
      projectId: z.string(),
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  }),
  defineCustomTool({
    name: "get_viewport",
    title: "获取视口",
    description: "读取当前聚焦工程的相机位置、缩放比例、渲染器尺寸和可见世界坐标范围。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object(projectViewportOutput),
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "focus_objects",
    title: "聚焦对象",
    description: "将当前工程视口聚焦到指定项目引用的节点或连线集合，并返回聚焦后的视口状态。",
    inputSchema: z
      .object({
        refs: z.array(objectRefSchema).min(1).max(2000).describe("要聚焦的对象引用"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      focusedCount: z.number().int().nonnegative(),
      viewport: viewportSchema,
    }),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "zoom_to_fit",
    title: "适应全部对象",
    description: "将当前工程视口缩放并居中到所有舞台对象的外接范围；空舞台时使用工程的原生重置视野行为。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object({
      projectId: z.string(),
      objectCount: z.number().int().nonnegative(),
      viewport: viewportSchema,
    }),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "reset_view",
    title: "重置视口",
    description: "调用当前工程的原生相机重置行为，恢复默认居中视野。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object(projectViewportOutput),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "undo",
    title: "撤销",
    description: "撤销当前工程最近一次舞台历史操作，并返回撤销后的舞台对象数量。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object({
      projectId: z.string(),
      objectCount: z.number().int().nonnegative(),
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "redo",
    title: "重做",
    description: "重做当前工程最近一次被撤销的舞台操作，并返回重做后的舞台对象数量。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object({
      projectId: z.string(),
      objectCount: z.number().int().nonnegative(),
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "select_all",
    title: "全选",
    description: "选中当前工程舞台上的全部对象，并返回选中数量。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object(projectSelectionOutput),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "clear_selection",
    title: "清除选择",
    description: "清除当前工程舞台上的全部选择状态。",
    inputSchema: emptyInputSchema,
    outputSchema: z.object(projectSelectionOutput),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "create_section",
    title: "创建分组",
    description:
      "调用原生分组打包能力，将指定节点引用或当前选中节点装入新 Section；可设置分组标题。所选节点必须处于同一层级。",
    inputSchema: z
      .object({
        refs: z
          .array(nodeRefSchema)
          .min(1)
          .max(2000)
          .refine((refs) => new Set(refs).size === refs.length, "节点引用不能重复")
          .optional()
          .describe("要装入分组的节点引用；省略时使用当前选中节点"),
        title: z.string().max(500).optional().describe("分组标题；省略时沿用原生自动命名"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      sectionRef: nodeRefSchema,
      title: z.string(),
      childRefs: z.array(nodeRefSchema),
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "move_nodes",
    title: "移动节点",
    description:
      "按世界坐标增量移动一个或多个节点/Section，并沿用原生分组边界自动调整；所有目标会先校验，锁定对象不会产生部分移动。",
    inputSchema: z
      .object({
        moves: z
          .array(
            z
              .object({
                ref: nodeRefSchema,
                dx: z.number().min(-1_000_000).max(1_000_000),
                dy: z.number().min(-1_000_000).max(1_000_000),
              })
              .strict(),
          )
          .min(1)
          .max(2000)
          .refine((moves) => new Set(moves.map(({ ref }) => ref)).size === moves.length, "节点引用不能重复"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      moved: z.array(
        z.object({
          ref: nodeRefSchema,
          x: z.number(),
          y: z.number(),
        }),
      ),
      movedCount: z.number().int().nonnegative(),
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "delete_edges",
    title: "删除连线",
    description: "按项目引用删除一条或多条连线；所有引用会在删除前完成校验，失败时不会留下部分删除。",
    inputSchema: z
      .object({
        refs: z
          .array(edgeRefSchema)
          .min(1)
          .max(2000)
          .refine((refs) => new Set(refs).size === refs.length, "连线引用不能重复")
          .describe("要删除的连线引用"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      deletedRefs: z.array(edgeRefSchema),
      deletedCount: z.number().int().nonnegative(),
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "create_undirected_edge",
    title: "创建无向连线",
    description: "使用原生多目标无向连线 API 连接两个或更多可连接节点，返回新连线引用。",
    inputSchema: z
      .object({
        refs: z
          .array(nodeRefSchema)
          .min(2)
          .max(200)
          .refine((refs) => new Set(refs).size === refs.length, "节点引用不能重复")
          .describe("要连接的可连接节点引用"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      edgeRef: edgeRefSchema,
      nodeRefs: z.array(nodeRefSchema),
    }),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "reverse_edges",
    title: "反转有向连线",
    description: "使用原生反向连线 API 反转一条或多条有向 LineEdge 的源节点与目标节点。",
    inputSchema: z
      .object({
        refs: z
          .array(edgeRefSchema)
          .min(1)
          .max(2000)
          .refine((refs) => new Set(refs).size === refs.length, "连线引用不能重复")
          .describe("要反转的有向连线引用"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      reversedRefs: z.array(edgeRefSchema),
      reversedCount: z.number().int().nonnegative(),
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "toggle_checkmark",
    title: "切换文本勾选标记",
    description:
      "通过 TextNode.rename 与工程历史切换文本开头的可逆勾选标记：已勾选使用“☑ ”，未勾选使用“☐ ”。不传 checked 时在两种状态间切换；普通文本会变为已勾选。",
    inputSchema: z
      .object({
        ref: nodeRefSchema,
        checked: z.boolean().optional().describe("指定目标勾选状态；省略时切换当前状态"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      ref: nodeRefSchema,
      checked: z.boolean(),
      changed: z.boolean(),
      text: z.string(),
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "export_image",
    title: "导出图像",
    description:
      "使用原生导出引擎导出当前工程的 PNG 或 SVG。PNG 作为 MCP image 内容返回，SVG 作为 text 内容返回；structuredContent 仅包含格式与尺寸元数据。",
    inputSchema: z
      .object({
        format: z.enum(["png", "svg"]).default("png").describe("导出格式"),
        scope: z.enum(["all", "selection"]).default("all").describe("all 导出整个舞台，selection 导出当前选中对象"),
        maxDimension: z.number().int().min(256).max(8192).default(1920).describe("PNG 最大边长；SVG 忽略此参数"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      format: z.enum(["png", "svg"]),
      scope: z.enum(["all", "selection"]),
      mimeType: z.string(),
      byteLength: z.number().int().nonnegative().optional(),
      width: z.number().int().nonnegative().optional(),
      height: z.number().int().nonnegative().optional(),
      characterLength: z.number().int().nonnegative().optional(),
    }),
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "export_tree_text",
    title: "导出树文本",
    description:
      "从指定 TextNode 或当前唯一选中的 TextNode 出发，调用原生树导出器生成缩进文本或 Markdown，并返回结构校验问题数量。",
    inputSchema: z
      .object({
        format: z.enum(["indent", "markdown"]).default("indent").describe("树文本格式"),
        rootRef: nodeRefSchema.optional().describe("树根节点引用；省略时要求当前恰好选中一个 TextNode"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      format: z.enum(["indent", "markdown"]),
      rootRef: nodeRefSchema,
      text: z.string(),
      valid: z.boolean(),
      issueCount: z.number().int().nonnegative(),
    }),
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "create_graph",
    title: "创建并自动布局图结构",
    description:
      "一次调用创建 TextNode 与带标签的有向连线，并直接按真实文字尺寸、贝塞尔标签位置与多重边偏移计算布局。strategy=auto 会对比横向/纵向分层、环形与确定性力导向：对不超过 12 个节点的带环图，若环形排布不存在重叠与标签压线且交叉数接近最优，则优先保留规整的环形结构；其余情况优先消除重叠与压线，再减少边交叉与面积。新图自动放在当前视野中心并避开既有对象。默认使用与背景高对比的连线与标签颜色。可附带 Section 标题把整张图打包为一个原生分组。",
    inputSchema: z
      .object({
        nodes: z
          .array(
            z
              .object({
                key: z.string().min(1).max(80).describe("本次调用内唯一的节点键，用于连线引用"),
                text: z.string().min(1).max(500).describe("节点文字"),
                color: graphColorSchema.optional(),
              })
              .strict(),
          )
          .min(1)
          .max(200)
          .refine((nodes) => new Set(nodes.map(({ key }) => key)).size === nodes.length, "节点 key 不能重复"),
        edges: z
          .array(
            z
              .object({
                source: z.string().min(1).max(80).describe("源节点 key"),
                target: z.string().min(1).max(80).describe("目标节点 key"),
                text: z.string().max(200).optional().describe("边标签文字；省略或空字符串表示无标签"),
              })
              .strict(),
          )
          .max(2000)
          .default([]),
        strategy: graphLayoutStrategySchema
          .default("auto")
          .describe("auto 自动比较横纵分层、环形和力导向；layered 分层；circular 环形；force 确定性力导向"),
        direction: graphLayoutDirectionSchema.default("horizontal").describe("分层布局方向，其他策略忽略此参数"),
        edgeColor: graphColorSchema.optional().describe("连线与边标签颜色；省略时按当前背景自动选择高对比颜色"),
        sectionTitle: z.string().min(1).max(500).optional().describe("提供时把新图打包为一个 Section 并命名"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      requestedStrategy: graphLayoutStrategySchema,
      strategy: graphLayoutResolvedStrategySchema,
      direction: graphLayoutDirectionSchema,
      labelMode: graphLabelModeSchema,
      nodes: z.array(
        z.object({
          key: z.string(),
          ref: nodeRefSchema,
          x: z.number(),
          y: z.number(),
          width: z.number().nonnegative(),
          height: z.number().nonnegative(),
        }),
      ),
      edges: z.array(
        z.object({
          ref: edgeRefSchema,
          sourceKey: z.string(),
          targetKey: z.string(),
          text: z.string(),
        }),
      ),
      sectionRef: nodeRefSchema.nullable(),
      metrics: graphLayoutMetricsSchema,
      bounds: graphLayoutBoundsSchema,
    }),
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "layout_graph",
    title: "自动重排图结构",
    description:
      "对同一层级的一组现有节点及两端都在范围内的 LineEdge 重新计算布局，沿用当前线型、真实节点尺寸、边标签尺寸与多重边偏移，并把整组放到当前视野中避免与相邻对象重叠的位置。auto 会同时比较横向与纵向分层、环形与确定性力导向：对不超过 12 个节点的带环图，若环形排布不存在重叠与标签压线且交叉数接近最优，则优先保留规整的环形结构。只记录一个撤销步骤；锁定分组中的对象、Section 或跨分组节点会被拒绝。",
    inputSchema: z
      .object({
        refs: z
          .array(nodeRefSchema)
          .min(1)
          .max(200)
          .refine((refs) => new Set(refs).size === refs.length, "节点引用不能重复")
          .describe("要重排的节点引用；节点必须位于同一直属 Section 层级"),
        strategy: graphLayoutStrategySchema.default("auto").describe("布局策略；默认自动比较三种策略"),
        direction: graphLayoutDirectionSchema.default("horizontal").describe("分层布局方向，其他策略忽略此参数"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      requestedStrategy: graphLayoutStrategySchema,
      strategy: graphLayoutResolvedStrategySchema,
      direction: graphLayoutDirectionSchema,
      labelMode: graphLabelModeSchema,
      nodeCount: z.number().int().nonnegative(),
      edgeCount: z.number().int().nonnegative(),
      ignoredSelfLoopCount: z.number().int().nonnegative(),
      movedCount: z.number().int().nonnegative(),
      before: graphLayoutMetricsSchema,
      after: graphLayoutMetricsSchema,
      bounds: graphLayoutBoundsSchema,
    }),
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  }),
  defineCustomTool({
    name: "check_layout",
    title: "检查布局几何质量",
    description:
      "只读检查一组节点及内部 LineEdge 的实时布局质量：按当前 lineStyle 采样真实连线路径，计算标签中心（bezier 使用对称贝塞尔中点，straight/vertical 使用线段或偏移中点），并为标签预留 12px 安全边距。返回节点重叠、标签-标签重叠、标签-节点重叠、标签压到其他连线、连线穿过无关节点、边交叉与包围框指标及冲突引用；省略 refs 时检查全工程非 Section 节点。",
    inputSchema: z
      .object({
        refs: z
          .array(nodeRefSchema)
          .min(1)
          .max(200)
          .refine((refs) => new Set(refs).size === refs.length, "节点引用不能重复")
          .optional()
          .describe("要检查的节点引用；省略时检查全工程所有非 Section 节点"),
      })
      .strict(),
    outputSchema: z.object({
      projectId: z.string(),
      scope: z.enum(["all", "refs"]),
      lineStyle: graphLineStyleSchema,
      labelMode: graphLabelModeSchema,
      nodeCount: z.number().int().nonnegative(),
      edgeCount: z.number().int().nonnegative(),
      labelCount: z.number().int().nonnegative(),
      ignoredSelfLoopCount: z.number().int().nonnegative(),
      metrics: graphLayoutMetricsSchema,
      conflicts: graphLayoutConflictsSchema,
    }),
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  }),
]);

const readOnlyBuiltInTools = new Set([
  "get_all_nodes",
  "search_text_nodes_by_regex",
  "get_children",
  "get_parents",
  "get_object_details",
  "check_connections",
  "get_selected_nodes",
  "get_nodes_in_viewport",
  "get_selected_refs",
  "recognize_image",
]);

const destructiveBuiltInTools = new Set([
  "delete_node",
  "delete_nodes",
  "delete_selected_nodes",
  "delete_all_nodes",
  "edit_text_node",
  "edit_image_node",
  "auto_layout_dag",
  "batch_change_color",
  "change_edge_text",
  "sort_selected_nodes_by_y",
  "sort_selected_nodes_by_x",
]);

const nonIdempotentBuiltInTools = new Set([
  "create_text_node",
  "generate_node_tree_by_text",
  "expand_node_tree_from_node",
  "create_edges",
  "breadth_expand_node",
  "depth_expand_node",
  "search_and_add_image_node",
  "sort_selected_nodes_by_y",
  "sort_selected_nodes_by_x",
]);

const openWorldBuiltInTools = new Set(["search_and_add_image_node", "recognize_image"]);

const builtInOutputSchema: JsonSchema = {
  type: "object",
  properties: {
    result: {
      description: "原生内置工具执行器的返回值；undefined 会表示为 null。",
    },
  },
  required: ["result"],
  additionalProperties: false,
};

function toWireTool(
  name: string,
  title: string,
  description: string,
  inputSchema: z.ZodType,
  outputSchema: z.ZodType,
  annotations: DesktopMcpToolAnnotations,
): DesktopMcpWireTool {
  return Object.freeze({
    name,
    title,
    description,
    inputSchema: z.toJSONSchema(inputSchema),
    outputSchema: z.toJSONSchema(outputSchema),
    annotations,
  });
}

export function createDesktopMcpToolList(): DesktopMcpWireTool[] {
  const builtInTools = builtInToolCatalog.map((definition) =>
    Object.freeze({
      name: definition.name,
      title: definition.name,
      description: definition.description,
      inputSchema: z.toJSONSchema(definition.inputSchema),
      outputSchema: builtInOutputSchema,
      annotations: Object.freeze({
        title: definition.name,
        readOnlyHint: readOnlyBuiltInTools.has(definition.name),
        destructiveHint: destructiveBuiltInTools.has(definition.name),
        idempotentHint: readOnlyBuiltInTools.has(definition.name) || !nonIdempotentBuiltInTools.has(definition.name),
        openWorldHint: openWorldBuiltInTools.has(definition.name),
      }),
    }),
  );
  const customTools = customDesktopMcpToolCatalog.map((definition) =>
    toWireTool(
      definition.name,
      definition.title,
      definition.description,
      definition.inputSchema,
      definition.outputSchema,
      definition.annotations,
    ),
  );
  return [...builtInTools, ...customTools];
}

export function getCustomDesktopMcpTool(name: string): CustomDesktopMcpToolDefinition | undefined {
  return customDesktopMcpToolCatalog.find((definition) => definition.name === name);
}
