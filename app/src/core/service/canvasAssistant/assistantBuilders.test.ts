import { describe, expect, it } from "vitest";
import { appendPenStrokes, buildEmojiStrokes, buildMindMap, computeCornerAnchor } from "./assistantBuilders";
import { findDanglingStageRefs, type StageMapDoc } from "@/core/service/collaboration/stageMap";

const emptyDoc: StageMapDoc = { objects: {}, order: [] };

describe("canvas assistant builders", () => {
  it("builds serializable pen strokes for emoji presets", () => {
    const strokes = buildEmojiStrokes({ preset: "tongue", center: [100, 100], size: 180 });
    expect(strokes.length).toBeGreaterThanOrEqual(6);
    const { nextDoc, strokes: created } = appendPenStrokes(emptyDoc, strokes);
    expect(created).toHaveLength(strokes.length);
    expect(nextDoc.order).toHaveLength(strokes.length);
    expect(findDanglingStageRefs(nextDoc)).toEqual([]);
    const first = nextDoc.objects[created[0].uuid] as Record<string, any>;
    expect(first._).toBe("PenStroke");
    expect(Array.isArray(first.segments)).toBe(true);
    expect(first.segments[0]._).toBe("PenStrokeSegment");
    expect(first.color._).toBe("Color");
    expect(first.color.a).toBe(0);
    expect(first.segments[0].location._).toBe("Vector");
  });

  it("builds a mind map tree with text nodes and line edges", () => {
    const built = buildMindMap(emptyDoc, {
      root: {
        id: "root",
        text: "肿瘤早筛 AI 技术路线",
        children: [
          {
            id: "data",
            text: "数据采集与多组学",
            children: [{ id: "biomarker", text: "生物标志物与影像组学" }],
          },
          {
            id: "model",
            text: "算法模型",
            children: [{ id: "multimodal", text: "多模态融合与可解释性" }],
          },
        ],
      },
      anchor: [100, 200],
      extraEdges: [{ from: "biomarker", to: "model", text: "特征输入" }],
    });
    expect(built.nodes).toHaveLength(5);
    expect(built.edges).toHaveLength(5);
    expect(built.bounds.x).toBe(100);
    expect(built.bounds.y).toBe(200);
    expect(findDanglingStageRefs(built.nextDoc)).toEqual([]);
    const textObjects = built.nodes.map((node) => built.nextDoc.objects[node.uuid] as Record<string, any>);
    expect(textObjects.every((object) => object._ === "TextNode")).toBe(true);
    const edges = built.edges.map((edge) => built.nextDoc.objects[edge.uuid] as Record<string, any>);
    expect(edges.every((object) => object._ === "LineEdge")).toBe(true);
    expect(edges[0].associationList).toHaveLength(2);
    expect(edges[0].associationList[0].$u).toBe(built.nodes[0].uuid);
  });

  it("places corner anchors around existing content bounds", () => {
    const doc = buildMindMap(emptyDoc, { root: { id: "root", text: "root" } }).nextDoc;
    const topLeft = computeCornerAnchor(doc, 180, 180, "top-left", 220);
    expect(topLeft[1]).toBeLessThan(-180);
    const bottomRight = computeCornerAnchor(doc, 180, 180, "bottom-right", 220);
    expect(bottomRight[1]).toBeGreaterThan(0);
  });
});
