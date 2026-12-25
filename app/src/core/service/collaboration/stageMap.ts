import { create as createDiffPatcher, type Delta } from "jsondiffpatch";

/**
 * 协作协议层文档：uuid → 序列化对象。
 * 内部引用用 { $u: uuid }，避免数组路径 $ 引用在 map 中失效。
 */
export type StageMapDoc = {
  objects: Record<string, unknown>;
  order: string[];
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const diffPatcher = createDiffPatcher({
  objectHash: (obj: unknown) => {
    if (obj && typeof obj === "object" && "uuid" in obj && typeof (obj as { uuid: unknown }).uuid === "string") {
      return (obj as { uuid: string }).uuid;
    }
    return undefined;
  },
  arrays: { detectMove: true, includeValueOnMove: false },
});

export function isStageMapDoc(value: unknown): value is StageMapDoc {
  if (!value || typeof value !== "object") return false;
  const doc = value as StageMapDoc;
  return (
    typeof doc.objects === "object" &&
    doc.objects !== null &&
    !Array.isArray(doc.objects) &&
    Array.isArray(doc.order) &&
    doc.order.every((item) => typeof item === "string")
  );
}

export function emptyStageMap(): StageMapDoc {
  return { objects: {}, order: [] };
}

export function cloneStageMap(doc: StageMapDoc): StageMapDoc {
  return {
    objects: structuredClone(doc.objects),
    order: [...doc.order],
  };
}

export function diffStageMap(left: StageMapDoc, right: StageMapDoc): Delta | undefined {
  return diffPatcher.diff(left, right);
}

function sameStageValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => sameStageValue(item, right[index]));
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key) => key in right && sameStageValue(left[key], right[key]))
    );
  }
  return false;
}

export type StageMapApplyPlan = {
  added: string[];
  changed: string[];
  removed: string[];
  orderChanged: boolean;
  stageChanged: boolean;
};

export function planStageMapApply(
  prevApplied: StageMapDoc,
  doc: StageMapDoc,
  currentUuids: Iterable<string>,
): StageMapApplyPlan {
  const current = new Set(currentUuids);
  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  for (const uuid of doc.order) {
    const next = doc.objects[uuid];
    if (next === undefined) continue;
    if (!current.has(uuid)) {
      added.push(uuid);
      continue;
    }
    const prev = prevApplied.objects[uuid];
    if (prev !== undefined && !sameStageValue(prev, next)) {
      changed.push(uuid);
    }
  }
  for (const uuid of current) {
    if (!(uuid in doc.objects)) removed.push(uuid);
  }
  const orderChanged = !sameStageValue(prevApplied.order, doc.order);
  return {
    added,
    changed,
    removed,
    orderChanged,
    stageChanged: added.length > 0 || changed.length > 0 || removed.length > 0 || orderChanged,
  };
}

export function patchStageMap(doc: StageMapDoc, delta: unknown): StageMapDoc {
  const next = cloneStageMap(doc);
  const patched = diffPatcher.patch(next, delta as Delta) as StageMapDoc;
  if (!isStageMapDoc(patched)) {
    throw new Error("Invalid stage map after patch");
  }
  return patched;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSerializedObject(value: unknown): value is Record<string, unknown> & { _: string } {
  return isPlainObject(value) && typeof value._ === "string";
}

function getSerializedUuid(value: unknown): string | null {
  return isSerializedObject(value) && typeof value.uuid === "string" ? value.uuid : null;
}

function getByPath(root: unknown, path: string): unknown {
  const segments = path
    .slice(1)
    .split("/")
    .map((segment) => segment.replaceAll("~1", "/").replaceAll("~0", "~"));
  let result: unknown = root;
  for (const segment of segments) {
    if (result == null || typeof result !== "object" || !Object.hasOwn(result, segment)) {
      return undefined;
    }
    result = (result as Record<string, unknown>)[segment];
  }
  return result;
}

function indexPaths(value: unknown, path: string, pathToValue: Map<string, unknown>) {
  pathToValue.set(path || "/", value);
  if (Array.isArray(value)) {
    value.forEach((child, i) => indexPaths(child, `${path}/${i}`, pathToValue));
    return;
  }
  if (!isPlainObject(value)) return;
  if ("$" in value && Object.keys(value).length === 1) return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "_") continue;
    if (key === "customData" && value._ === "ExtensionEntity") continue;
    indexPaths(child, `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, pathToValue);
  }
}

/**
 * 将 serializer 输出的 stage 数组转为 map 文档，并把 { $: path } 换成 { $u: uuid }。
 */
export function stageArrayToMap(serializedStage: unknown[]): StageMapDoc {
  const objects: Record<string, unknown> = {};
  const order: string[] = [];
  const orderSet = new Set<string>();
  const pathToValue = new Map<string, unknown>();
  indexPaths(serializedStage, "", pathToValue);

  function resolveValueFromPath(path: string): unknown {
    const normalized = path.startsWith("/") ? path : `/${path}`;
    return pathToValue.get(normalized) ?? pathToValue.get(path) ?? getByPath(serializedStage, normalized);
  }

  for (const item of serializedStage) {
    const target = isPlainObject(item) && typeof item.$ === "string" ? resolveValueFromPath(item.$) : item;
    const uuid = getSerializedUuid(target);
    if (uuid && !orderSet.has(uuid)) {
      orderSet.add(uuid);
      order.push(uuid);
    }
  }

  const expandingReferences = new Set<string>();
  function rewrite(value: unknown, root = false): unknown {
    if (Array.isArray(value)) {
      return value.map((child) => rewrite(child));
    }
    if (!isPlainObject(value)) return value;
    if (!root && isSerializedObject(value) && typeof value.uuid === "string") return { $u: value.uuid };
    if ("$" in value && typeof value.$ === "string" && Object.keys(value).length === 1) {
      const target = resolveValueFromPath(value.$);
      const targetUuid = getSerializedUuid(target);
      if (targetUuid) return { $u: targetUuid };
      if (target === undefined || expandingReferences.has(value.$)) {
        throw new Error(`Invalid collaboration value reference: ${value.$}`);
      }
      // 无 uuid 的共享值对象不能保留数组路径，必须在重排前内联。
      expandingReferences.add(value.$);
      const result = rewrite(target);
      expandingReferences.delete(value.$);
      return result;
    }
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      result[key] = key === "customData" && value._ === "ExtensionEntity" ? structuredClone(child) : rewrite(child);
    }
    return result;
  }

  for (const item of pathToValue.values()) {
    if (!isSerializedObject(item) || typeof item.uuid !== "string") continue;
    if (!(item.uuid in objects)) objects[item.uuid] = rewrite(item, true);
  }
  for (const uuid of Object.keys(objects)) {
    if (UUID_RE.test(uuid) && !orderSet.has(uuid)) {
      orderSet.add(uuid);
      order.push(uuid);
    }
  }

  return { objects, order };
}

/**
 * 修复旧版 stageArrayToMap 丢弃顶层 `$` 引用造成的嵌套模型未入 objects/order 问题。
 */
export function normalizeStageMapDoc(input: StageMapDoc): StageMapDoc {
  const sourceObjects = isPlainObject(input.objects) ? input.objects : {};
  const order: string[] = [];
  const orderSet = new Set<string>();
  for (const uuid of input.order) {
    if (typeof uuid === "string" && !orderSet.has(uuid)) {
      orderSet.add(uuid);
      order.push(uuid);
    }
  }
  const objects: Record<string, unknown> = {};
  const inProgress = new Set<string>();

  function ensureOrder(uuid: string) {
    if (!orderSet.has(uuid)) {
      orderSet.add(uuid);
      order.push(uuid);
    }
  }

  function defineRoot(uuid: string, raw: unknown): unknown {
    if (uuid in objects) return objects[uuid];
    ensureOrder(uuid);
    if (inProgress.has(uuid)) return { $u: uuid };
    inProgress.add(uuid);
    const rewritten = rewriteValue(raw, true);
    inProgress.delete(uuid);
    objects[uuid] = rewritten;
    return rewritten;
  }

  function rewriteValue(value: unknown, root: boolean): unknown {
    if (Array.isArray(value)) return value.map((item) => rewriteValue(item, false));
    if (!isPlainObject(value)) return value;
    if ("$u" in value && typeof value.$u === "string" && Object.keys(value).length === 1) {
      return { $u: value.$u };
    }
    const modelUuid = getSerializedUuid(value);
    if (modelUuid) {
      if (!root) {
        if (!(modelUuid in objects)) defineRoot(modelUuid, value);
        else ensureOrder(modelUuid);
        return { $u: modelUuid };
      }
      const result: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(value)) {
        if (key === "customData" && value._ === "ExtensionEntity") {
          result[key] = structuredClone(child);
        } else if (key === "_" || key === "uuid") {
          result[key] = child;
        } else {
          result[key] = rewriteValue(child, false);
        }
      }
      return result;
    }
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      result[key] =
        key === "customData" && value._ === "ExtensionEntity" ? structuredClone(child) : rewriteValue(child, false);
    }
    return result;
  }

  for (const [key, value] of Object.entries(sourceObjects)) {
    defineRoot(getSerializedUuid(value) ?? key, value);
  }
  return { objects, order: order.filter((uuid) => uuid in objects) };
}

export interface DanglingStageRef {
  path: string;
  uuid: string;
}

export function findDanglingStageRefs(doc: StageMapDoc): DanglingStageRef[] {
  const dangling: DanglingStageRef[] = [];
  const objects = isPlainObject(doc.objects) ? doc.objects : {};
  const visit = (value: unknown, path: string) => {
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${path}/${index}`));
      return;
    }
    if (!isPlainObject(value)) return;
    if ("$u" in value && typeof value.$u === "string" && Object.keys(value).length === 1) {
      if (!(value.$u in objects)) dangling.push({ path, uuid: value.$u });
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === "customData" && value._ === "ExtensionEntity") continue;
      visit(child, `${path}/${key}`);
    }
  };
  for (const [uuid, value] of Object.entries(objects)) {
    visit(value, `objects/${uuid}`);
  }
  return dangling;
}

/**
 * 将 map 文档还原为 serializer 可反序列化的 stage 数组，
 * 并把 { $u: uuid } 换回 { $: /index } 路径引用。
 */
export function stageMapToArray(doc: StageMapDoc): unknown[] {
  const normalized = normalizeStageMapDoc(doc);
  const order = normalized.order.filter((uuid) => uuid in normalized.objects);
  for (const uuid of Object.keys(normalized.objects)) {
    if (!order.includes(uuid) && UUID_RE.test(uuid)) {
      order.push(uuid);
    }
  }

  const uuidToIndex = new Map<string, number>();
  order.forEach((uuid, index) => uuidToIndex.set(uuid, index));

  function rewrite(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map(rewrite);
    }
    if (!isPlainObject(value)) return value;
    if ("$u" in value && typeof value.$u === "string" && Object.keys(value).length === 1) {
      const index = uuidToIndex.get(value.$u);
      if (index === undefined) {
        throw new Error(`Unknown uuid reference: ${value.$u}`);
      }
      return { $: `/${index}` };
    }
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      result[key] = key === "customData" && value._ === "ExtensionEntity" ? structuredClone(child) : rewrite(child);
    }
    return result;
  }

  return order.map((uuid) => rewrite(structuredClone(normalized.objects[uuid])));
}
