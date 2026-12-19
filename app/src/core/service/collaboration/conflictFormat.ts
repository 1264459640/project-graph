import type { MergeConflict } from "./CollabProtocol";

const TYPE_LABELS: Record<string, string> = {
  TextNode: "文本节点",
  Section: "分区",
  ImageNode: "图片节点",
  Edge: "连线",
  LineEdge: "直线",
  MultiTargetUndirectedEdge: "多目标连线",
  MultiTargetUndirectedEdge2: "多目标连线",
  Cube: "立方体",
  Sphere: "球体",
  Association: "关联",
};

const FIELD_LABELS: Record<string, string> = {
  location: "位置",
  "location/x": "位置 X",
  "location/y": "位置 Y",
  size: "尺寸",
  "size/x": "宽度",
  "size/y": "高度",
  text: "文本",
  color: "颜色",
  style: "样式",
  lineStyle: "线条样式",
  dash: "虚线样式",
  strokeWidth: "线宽",
  isDeleted: "删除状态",
  visibility: "显示属性",
  isSelected: "选中状态",
  attachmentId: "图片附件",
  associations: "关联",
  order: "图层顺序",
  tags: "标签",
  references: "引用",
};

export function conflictReasonLabel(reason?: MergeConflict["reason"]) {
  switch (reason) {
    case "owner":
      return "房主优先";
    case "first-come":
      return "先到先得";
    case "minimal":
      return "最小操作链";
    case "locked":
      return "元素锁定优先";
    default:
      return "";
  }
}

export function conflictKindLabel(kind: MergeConflict["kind"]) {
  switch (kind) {
    case "local-deleted":
      return "本地删除了该元素";
    case "server-deleted":
      return "服务器删除了该元素";
    case "both-added":
      return "双方同时新增";
    case "order":
      return "图层顺序冲突";
    case "locked":
      return "元素当前被锁定";
    default:
      return "字段内容冲突";
  }
}

export function conflictFieldLabel(conflict: MergeConflict) {
  const path = conflict.path;
  if (path === "order") return "图层顺序";
  if (path === "tags") return "画布标签";
  if (path === "references") return "画布引用";
  const entity = conflict.entityId;
  const relative = entity && path.startsWith(`${entity}/`) ? path.slice(entity.length + 1) : path;
  if (entity && relative === "") return "元素本身";
  return FIELD_LABELS[relative] ?? (relative.split("/").filter(Boolean).join(" / ") || "元素");
}

export function conflictElementTypeLabel(conflict: MergeConflict) {
  if (!conflict.entityId) {
    if (conflict.path === "order") return "画布";
    return "画布属性";
  }
  if (conflict.entityType) return TYPE_LABELS[conflict.entityType] ?? conflict.entityType;
  return "图元";
}

function formatValue(value: unknown): string {
  if (value === undefined) return "（已删除 / 不存在）";
  if (value === null) return "空";
  if (typeof value === "string") return value === "" ? "（空文本）" : value;
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(2);
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === "string" || typeof item === "number")) {
      return value.join(", ") || "（空）";
    }
    return compactJson(value);
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("x" in record && "y" in record && Object.keys(record).length === 2) {
      return `(${formatValue(record.x)}, ${formatValue(record.y)})`;
    }
    return compactJson(value);
  }
  return String(value);
}

function compactJson(value: unknown): string {
  const raw = JSON.stringify(value, null, 2);
  if (!raw) return "";
  return raw.length > 400 ? `${raw.slice(0, 400)}…` : raw;
}

export function formatConflictLocal(conflict: MergeConflict) {
  return formatValue(conflict.localValue);
}

export function formatConflictServer(conflict: MergeConflict) {
  return formatValue(conflict.serverValue);
}
