import { describe, expect, it } from "vitest";
import { diffStageMapsAsConflicts, mergeStageMaps, setConflictLocalValue } from "./stageMerge";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

const doc = (objects: Record<string, unknown>, order = Object.keys(objects)) => ({ objects, order });

describe("client stageMerge", () => {
  it("merges non-conflicting fields from both sides", () => {
    const base = doc({ [A]: { _: "TextNode", uuid: A, text: "base", location: { x: 0, y: 0 } } });
    const local = doc({ [A]: { _: "TextNode", uuid: A, text: "local", location: { x: 0, y: 0 } } });
    const server = doc({ [A]: { _: "TextNode", uuid: A, text: "base", location: { x: 10, y: 0 } } });
    const result = mergeStageMaps(base, local, server);
    expect(result.conflicts).toEqual([]);
    expect(result.merged.objects[A]).toMatchObject({ text: "local", location: { x: 10, y: 0 } });
  });

  it("uses entity id as conflict key for whole-object conflicts and restores local object in view", () => {
    const base = doc({ [A]: { _: "TextNode", uuid: A, text: "base" } });
    const local = doc({});
    const server = doc({ [A]: { _: "TextNode", uuid: A, text: "server" } });
    const result = mergeStageMaps(base, local, server);
    expect(result.conflicts[0].key).toBe(A);
    expect(result.conflicts[0].path).toBe(A);
    const view = structuredClone(result.merged);
    setConflictLocalValue(view, result.conflicts[0]);
    expect(view.objects[A]).toBeUndefined();
  });

  it("reports same-field conflicts and can inject local value for view only", () => {
    const base = doc({ [A]: { _: "TextNode", uuid: A, text: "base" } });
    const local = doc({ [A]: { _: "TextNode", uuid: A, text: "local" } });
    const server = doc({ [A]: { _: "TextNode", uuid: A, text: "server" } });
    const result = mergeStageMaps(base, local, server);
    expect(result.conflicts[0]).toMatchObject({ key: `${A}/text`, localValue: "local", serverValue: "server" });
    expect((result.merged.objects[A] as { text: string }).text).toBe("server");
    const view = structuredClone(result.merged);
    setConflictLocalValue(view, result.conflicts[0]);
    expect((view.objects[A] as { text: string }).text).toBe("local");
  });

  it("marks blocked objects as locked conflicts", () => {
    const base = doc({ [A]: { _: "TextNode", uuid: A, text: "base" } });
    const local = doc({ [A]: { _: "TextNode", uuid: A, text: "local" } });
    const result = mergeStageMaps(base, local, base, { blockedObjectIds: new Set([A]) });
    expect(result.conflicts[0]).toMatchObject({ entityId: A, kind: "locked" });

    const server = doc({ [A]: { _: "TextNode", uuid: A, text: "server" } });
    const bothChanged = mergeStageMaps(base, local, server, { blockedObjectIds: new Set([A]) });
    expect(bothChanged.conflicts[0]).toMatchObject({ entityId: A, kind: "locked", serverValue: "server" });
    expect((bothChanged.merged.objects[A] as { text: string }).text).toBe("server");
  });

  it("keeps both additions and reports order conflict when relative order is unknown", () => {
    const base = doc({});
    const local = doc({ [A]: { _: "TextNode", uuid: A } }, [A]);
    const server = doc({ [B]: { _: "TextNode", uuid: B } }, [B]);
    const result = mergeStageMaps(base, local, server);
    expect(Object.keys(result.merged.objects).sort()).toEqual([A, B].sort());
    expect(result.conflicts.some((item) => item.kind === "order")).toBe(true);
  });
});

describe("two-way conflict mode", () => {
  it("lists every local-only, server-only, changed field and order difference as conflicts", () => {
    const local = doc(
      {
        [A]: { _: "TextNode", uuid: A, text: "local", onlyLocal: 1 },
        [B]: { _: "TextNode", uuid: B, text: "b" },
      },
      [A, B],
    );
    const server = doc(
      {
        [A]: { _: "TextNode", uuid: A, text: "server", onlyServer: 2 },
        [C]: { _: "TextNode", uuid: C, text: "c" },
      },
      [C, A],
    );
    const conflicts = diffStageMapsAsConflicts(local, server);
    expect(conflicts.find((item) => item.key === `${A}/text`)).toMatchObject({
      kind: "modified",
      localValue: "local",
      serverValue: "server",
    });
    expect(conflicts.find((item) => item.key === `${A}/onlyLocal`)).toMatchObject({ kind: "server-deleted" });
    expect(conflicts.find((item) => item.key === `${A}/onlyServer`)).toMatchObject({ kind: "local-deleted" });
    expect(conflicts.find((item) => item.key === B)).toMatchObject({ kind: "server-deleted" });
    expect(conflicts.find((item) => item.key === C)).toMatchObject({ kind: "local-deleted" });
    expect(conflicts.find((item) => item.key === "order")).toMatchObject({ kind: "order" });
    expect(conflicts.some((item) => item.key === `${A}/uuid`)).toBe(false);
  });

  it("returns no conflicts for identical documents", () => {
    const docA = doc({ [A]: { _: "TextNode", uuid: A, text: "same" } });
    expect(diffStageMapsAsConflicts(docA, structuredClone(docA))).toEqual([]);
  });

  it("can apply local-only two-way conflicts back into the server view", () => {
    const local = doc({ [A]: { _: "TextNode", uuid: A, text: "local" }, [B]: { _: "TextNode", uuid: B } });
    const server = doc({ [A]: { _: "TextNode", uuid: A, text: "server" } });
    const view = structuredClone(server);
    for (const conflict of diffStageMapsAsConflicts(local, server)) setConflictLocalValue(view, conflict);
    expect(view).toEqual(local);
  });
});
