import { describe, expect, it } from "vitest";
import {
  computeGraphLayout,
  evaluateGraphLayout,
  getGraphLayoutBounds,
  type GraphLayoutEdge,
  type GraphLayoutNode,
} from "./graphLayoutEngine";

const LABEL = { width: 64, height: 38.4 };

function labeledEdges(
  specs: Array<[string, string, string?]>,
  bidirectionalPairs: Array<[string, string]> = [],
): GraphLayoutEdge[] {
  const shiftByDirection = new Map<string, { shiftIndex: number; canonicalReversed: boolean }>();
  for (const [first, second] of bidirectionalPairs) {
    const firstToSecond = specs.find(([source, target]) => source === first && target === second);
    const secondToFirst = specs.find(([source, target]) => source === second && target === first);
    if (firstToSecond && secondToFirst) {
      shiftByDirection.set(`${first}→${second}`, { shiftIndex: -1, canonicalReversed: false });
      shiftByDirection.set(`${second}→${first}`, { shiftIndex: 1, canonicalReversed: true });
    }
  }
  return specs.map(([source, target, label], index) => {
    const shift = shiftByDirection.get(`${source}→${target}`);
    return {
      id: `e${index + 1}`,
      source,
      target,
      labelWidth: label ? LABEL.width : undefined,
      labelHeight: label ? LABEL.height : undefined,
      shiftIndex: shift?.shiftIndex,
      canonicalReversed: shift?.canonicalReversed,
    };
  });
}

const treeNodes: GraphLayoutNode[] = [
  { id: "root", width: 156, height: 76 },
  { id: "mcp", width: 319, height: 76 },
  { id: "desktop", width: 188, height: 76 },
  { id: "bridge", width: 220, height: 76 },
  { id: "live", width: 284, height: 76 },
  { id: "lifecycle", width: 316, height: 76 },
  { id: "builtin", width: 235, height: 76 },
  { id: "custom", width: 326, height: 76 },
];
const treeEdges: GraphLayoutEdge[] = [
  ["root", "mcp"],
  ["mcp", "desktop"],
  ["desktop", "live"],
  ["desktop", "lifecycle"],
  ["mcp", "bridge"],
  ["bridge", "builtin"],
  ["bridge", "custom"],
].map(([source, target], index) => ({ id: `e${index + 1}`, source, target }));

const meshNodes: GraphLayoutNode[] = [
  { id: "gateway", width: 92, height: 76 },
  { id: "auth", width: 156, height: 76 },
  { id: "order", width: 156, height: 76 },
  { id: "inventory", width: 156, height: 76 },
  { id: "payment", width: 156, height: 76 },
  { id: "queue", width: 156, height: 76 },
];
const meshEdges = labeledEdges(
  [
    ["gateway", "auth", "鉴权"],
    ["gateway", "order", "下单"],
    ["gateway", "inventory", "查询"],
    ["auth", "order", "身份"],
    ["order", "inventory", "扣减"],
    ["order", "payment", "支付"],
    ["payment", "queue", "事件"],
    ["inventory", "queue", "同步"],
    ["inventory", "order", "回滚"],
    ["queue", "auth", "通知"],
    ["auth", "payment", "风控"],
  ],
  [["order", "inventory"]],
);

const denseNodes: GraphLayoutNode[] = [
  { id: "user", width: 92, height: 76 },
  { id: "gateway", width: 156, height: 76 },
  { id: "auth", width: 156, height: 76 },
  { id: "order", width: 156, height: 76 },
  { id: "inventory", width: 156, height: 76 },
  { id: "payment", width: 156, height: 76 },
  { id: "notify", width: 156, height: 76 },
  { id: "report", width: 156, height: 76 },
];
const denseEdges = labeledEdges(
  [
    ["user", "gateway", "访问"],
    ["gateway", "auth", "校验"],
    ["gateway", "order", "转发"],
    ["auth", "order", "身份"],
    ["auth", "payment", "风控"],
    ["order", "inventory", "扣减"],
    ["order", "payment", "结算"],
    ["inventory", "order", "回滚"],
    ["inventory", "notify", "补货"],
    ["payment", "notify", "事件"],
    ["notify", "user", "回执"],
    ["order", "report", "汇总"],
    ["inventory", "report", "盘点"],
    ["auth", "report", "审计"],
  ],
  [["order", "inventory"]],
);

const samples = [
  { name: "tree", nodes: treeNodes, edges: treeEdges },
  { name: "mesh", nodes: meshNodes, edges: meshEdges },
  { name: "dense", nodes: denseNodes, edges: denseEdges },
];

const expected: Record<
  string,
  Record<
    "layered" | "circular" | "force" | "auto",
    { used: string; crossings: number; labelCrossings: number; width: number; height: number }
  >
> = {
  tree: {
    layered: { used: "layered", crossings: 0, labelCrossings: 0, width: 1471, height: 472 },
    circular: { used: "circular", crossings: 1, labelCrossings: 0, width: 1138, height: 1018 },
    force: { used: "force", crossings: 0, labelCrossings: 0, width: 1823, height: 773 },
    auto: { used: "layered", crossings: 0, labelCrossings: 0, width: 1329, height: 664 },
  },
  mesh: {
    layered: { used: "layered", crossings: 1, labelCrossings: 3, width: 1282, height: 344 },
    circular: { used: "circular", crossings: 3, labelCrossings: 2, width: 599, height: 600 },
    force: { used: "force", crossings: 1, labelCrossings: 0, width: 633, height: 596 },
    auto: { used: "circular", crossings: 3, labelCrossings: 2, width: 599, height: 600 },
  },
  dense: {
    layered: { used: "layered", crossings: 5, labelCrossings: 4, width: 1622, height: 428 },
    circular: { used: "circular", crossings: 6, labelCrossings: 5, width: 807, height: 707 },
    force: { used: "force", crossings: 1, labelCrossings: 0, width: 730, height: 802 },
    auto: { used: "force", crossings: 1, labelCrossings: 1, width: 730, height: 802 },
  },
};

describe("graph layout engine", () => {
  it("eliminates node and label overlaps for tree, cyclic mesh, and dense samples", () => {
    for (const sample of samples) {
      for (const strategy of ["layered", "circular", "force", "auto"] as const) {
        const result = computeGraphLayout(sample.nodes, sample.edges, {
          strategy,
          labelMode: "bezier",
          direction: "horizontal",
        });
        const expectation = expected[sample.name][strategy];
        expect(result.strategy, `${sample.name}/${strategy}`).toBe(expectation.used);
        expect(["horizontal", "vertical"], `${sample.name}/${strategy} direction`).toContain(result.direction);
        expect(result.metrics.nodeOverlapCount, `${sample.name}/${strategy} node overlaps`).toBe(0);
        expect(result.metrics.labelLabelOverlapCount, `${sample.name}/${strategy} label overlaps`).toBe(0);
        expect(result.metrics.labelNodeOverlapCount, `${sample.name}/${strategy} label-node overlaps`).toBe(0);
        expect(result.metrics.edgeNodeIntersectionCount, `${sample.name}/${strategy} edge-node intersections`).toBe(0);
        expect(result.metrics.edgeCrossingCount, `${sample.name}/${strategy} crossings`).toBe(expectation.crossings);
        expect(result.metrics.edgeLabelCrossingCount, `${sample.name}/${strategy} label crossings`).toBe(
          expectation.labelCrossings,
        );
        expect(result.metrics.width, `${sample.name}/${strategy} width`).toBeGreaterThan(0);
        expect(result.metrics.height, `${sample.name}/${strategy} height`).toBeGreaterThan(0);
        expect(result.metrics.area, `${sample.name}/${strategy} area`).toBeLessThan(4_000_000);
        expect(result.bounds.width).toBeCloseTo(result.metrics.width, 6);
        expect(result.bounds.height).toBeCloseTo(result.metrics.height, 6);
      }
    }
  }, 20_000);

  it("is deterministic for identical nodes, edges, and options", () => {
    for (const sample of samples) {
      const first = computeGraphLayout(sample.nodes, sample.edges, { strategy: "auto", labelMode: "bezier" });
      const second = computeGraphLayout(sample.nodes, sample.edges, { strategy: "auto", labelMode: "bezier" });
      expect(second.strategy).toBe(first.strategy);
      expect(second.positions).toEqual(first.positions);
      expect(second.metrics).toEqual(first.metrics);
      expect(second.bounds).toEqual(first.bounds);
    }
  });

  it("reports collisions with stable node and edge identifiers", () => {
    const positions = Object.fromEntries(meshNodes.map((node) => [node.id, { x: 0, y: 0 }]));
    const evaluation = evaluateGraphLayout(meshNodes, meshEdges, positions, {
      labelMode: "bezier",
    });
    expect(evaluation.nodeOverlapCount).toBe((meshNodes.length * (meshNodes.length - 1)) / 2);
    expect(evaluation.labelLabelOverlapCount).toBeGreaterThan(0);
    expect(evaluation.labelNodeOverlapCount).toBeGreaterThan(0);
    expect(evaluation.edgeLabelCrossingCount).toBeGreaterThan(0);
    expect(evaluation.edgeNodeIntersectionCount).toBeGreaterThan(0);
    expect(evaluation.nodeOverlaps[0]).toEqual(["gateway", "auth"]);
    expect(evaluation.labelLabelOverlaps[0]).toEqual(["e1", "e2"]);
    const bounds = getGraphLayoutBounds(meshNodes, meshEdges, positions, { labelMode: "bezier" });
    expect(bounds.x).toBeLessThanOrEqual(0);
    expect(bounds.y).toBeLessThanOrEqual(0);
    expect(bounds.width).toBeGreaterThan(0);
    expect(bounds.height).toBeGreaterThan(0);
  });
});
