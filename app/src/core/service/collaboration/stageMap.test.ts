import { describe, expect, it } from "vitest";
import {
  findDanglingStageRefs,
  normalizeStageMapDoc,
  planStageMapApply,
  stageArrayToMap,
  stageMapToArray,
  type StageMapDoc,
} from "./stageMap";

describe("serializer collaboration references", () => {
  it("inlines shared value objects before stage ordering changes", () => {
    const color = { _: "Color", r: 1, g: 2, b: 3, a: 1 };
    const wire = [
      { _: "TextNode", uuid: "first", color },
      { _: "TextNode", uuid: "second", color: { $: "/0/color" } },
      { _: "LineEdge", uuid: "edge", associationList: [{ $: "/0" }, { $: "/1" }] },
    ];
    const before = structuredClone(wire);
    const map = stageArrayToMap(wire);
    map.order.reverse();
    expect(stageMapToArray(map)).toEqual([
      { _: "LineEdge", uuid: "edge", associationList: [{ $: "/2" }, { $: "/1" }] },
      { _: "TextNode", uuid: "second", color },
      { _: "TextNode", uuid: "first", color },
    ]);
    expect(wire).toEqual(before);
  });

  it("preserves opaque extension fields that resemble either reference protocol", () => {
    const wire = [
      { _: "ExtensionEntity", uuid: "extension", customData: { a: { $: "/missing" }, b: { $u: "missing" } } },
    ];
    expect(stageMapToArray(stageArrayToMap(wire))).toEqual(wire);
  });

  it("indexes models first defined inside another model and keeps their top-level order", () => {
    const node = { _: "TextNode", uuid: "node", text: "nested" };
    const wire = [{ _: "Section", uuid: "group", children: [node] }, { $: "/0/children/0" }];
    const map = stageArrayToMap(wire);
    expect(map.order).toEqual(["group", "node"]);
    expect(map.objects.node).toEqual(node);
    expect(stageMapToArray(map)).toEqual([{ _: "Section", uuid: "group", children: [{ $: "/1" }] }, node]);
  });

  it("resolves chains of shared containers and escaped field names", () => {
    const wire = [
      { _: "TextNode", uuid: "first", "a/b": { value: 1 } },
      { _: "TextNode", uuid: "second", nested: { $: "/0/a~1b" } },
      { _: "TextNode", uuid: "third", nested: { $: "/1/nested" } },
    ];
    const result = stageArrayToMap(wire);
    expect(result.objects.third).toEqual({ _: "TextNode", uuid: "third", nested: { value: 1 } });
  });

  it("rejects missing and cyclic value references", () => {
    expect(() => stageArrayToMap([{ _: "TextNode", uuid: "a", color: { $: "/missing" } }])).toThrow(
      /Invalid collaboration/,
    );
    expect(() => stageArrayToMap([{ _: "TextNode", uuid: "a", color: { $: "/0/color" } }])).toThrow(
      /Invalid collaboration/,
    );
  });

  it("keeps self-loop edges when the node is serialized after the edge", () => {
    const node = { _: "TextNode", uuid: "node", text: "A" };
    const wire = [
      { _: "LineEdge", uuid: "edge", associationList: [node, { $: "/0/associationList/0" }] },
      { $: "/0/associationList/0" },
    ];
    const map = stageArrayToMap(wire);
    expect(map.order).toEqual(["edge", "node"]);
    expect(map.objects.edge).toEqual({
      _: "LineEdge",
      uuid: "edge",
      associationList: [{ $u: "node" }, { $u: "node" }],
    });
    expect(map.objects.node).toEqual(node);
    expect(stageMapToArray(map)).toEqual([
      { _: "LineEdge", uuid: "edge", associationList: [{ $: "/1" }, { $: "/1" }] },
      node,
    ]);
    expect(findDanglingStageRefs(map)).toEqual([]);
  });

  it("normalizes legacy documents with inline nested models and dangling references", () => {
    const broken = {
      objects: {
        section: {
          _: "Section",
          uuid: "section",
          children: [{ _: "TextNode", uuid: "child", text: "inside" }],
        },
        edge: {
          _: "LineEdge",
          uuid: "edge",
          associationList: [{ $u: "child" }, { $u: "child" }],
        },
      },
      order: ["section", "edge"],
    };
    expect(findDanglingStageRefs(broken).map((item) => item.uuid)).toEqual(["child", "child"]);
    const normalized = normalizeStageMapDoc(broken);
    expect(normalized.order).toEqual(["section", "edge", "child"]);
    expect(normalized.objects.child).toEqual({ _: "TextNode", uuid: "child", text: "inside" });
    expect(normalized.objects.section).toEqual({
      _: "Section",
      uuid: "section",
      children: [{ $u: "child" }],
    });
    expect(findDanglingStageRefs(normalized)).toEqual([]);
    expect(stageMapToArray(normalized)).toHaveLength(3);
  });
});

describe("planStageMapApply", () => {
  const doc: StageMapDoc = {
    objects: {
      a: { _: "TextNode", uuid: "a", text: "A" },
      b: { _: "TextNode", uuid: "b", text: "B" },
    },
    order: ["a", "b"],
  };

  it("restores an object that was deleted locally while still present in the target doc", () => {
    const plan = planStageMapApply(doc, doc, ["b"]);
    expect(plan.added).toEqual(["a"]);
    expect(plan.removed).toEqual([]);
    expect(plan.stageChanged).toBe(true);
  });

  it("detects remote additions, changes, removals and order updates", () => {
    const prev: StageMapDoc = {
      objects: {
        a: { _: "TextNode", uuid: "a", text: "old" },
        c: { _: "TextNode", uuid: "c", text: "C" },
      },
      order: ["c", "a"],
    };
    const plan = planStageMapApply(prev, doc, ["a", "c"]);
    expect(plan.added).toEqual(["b"]);
    expect(plan.changed).toEqual(["a"]);
    expect(plan.removed).toEqual(["c"]);
    expect(plan.orderChanged).toBe(true);
    expect(plan.stageChanged).toBe(true);
  });

  it("does not report changes when only local order differs from applied order", () => {
    const sameOrder: StageMapDoc = { objects: doc.objects, order: ["b", "a"] };
    const plan = planStageMapApply(doc, doc, ["b", "a"]);
    expect(plan.added).toEqual([]);
    expect(plan.changed).toEqual([]);
    expect(plan.removed).toEqual([]);
    expect(plan.orderChanged).toBe(false);
    expect(plan.stageChanged).toBe(false);

    const reordered = planStageMapApply(doc, sameOrder, ["a", "b"]);
    expect(reordered.orderChanged).toBe(true);
    expect(reordered.stageChanged).toBe(true);
  });
});
