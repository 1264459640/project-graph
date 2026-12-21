import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Project } from "@/core/Project";
import {
  conflictElementTypeLabel,
  conflictFieldLabel,
  conflictKindLabel,
  conflictReasonLabel,
  formatConflictLocal,
  formatConflictServer,
} from "@/core/service/collaboration/conflictFormat";
import type { MergeConflict } from "@/core/service/collaboration/CollabProtocol";
import { cn } from "@/utils/cn";
import { AlertTriangle, Check, Crosshair, Server, User } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

function ConflictValue({ label, value, tone }: { label: string; value: string; tone: "local" | "server" }) {
  return (
    <div
      className={cn(
        "min-w-0 flex-1 rounded-md border p-1.5 text-xs",
        tone === "local"
          ? "border-blue-400/50 bg-blue-50/50 dark:bg-blue-950/20"
          : "border-amber-400/50 bg-amber-50/50 dark:bg-amber-950/20",
      )}
    >
      <div className="text-muted-foreground mb-0.5 flex items-center gap-1">
        {tone === "local" ? <User className="size-3" /> : <Server className="size-3" />}
        {label}
      </div>
      <div className="break-words whitespace-pre-wrap">{value}</div>
    </div>
  );
}

export function CollabConflictPanel({
  project,
  conflicts,
  onResolved,
}: {
  project: Project;
  conflicts: MergeConflict[];
  onResolved?: () => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"overlay" | "local" | "server">(() =>
    project.collaboration.getConflictViewMode(),
  );
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!selectedKey) return;
    const element = listRef.current?.querySelector(`[data-conflict-key="${CSS.escape(selectedKey)}"]`);
    element?.scrollIntoView({ block: "nearest" });
  }, [selectedKey]);

  const changeViewMode = (mode: "overlay" | "local" | "server") => {
    project.collaboration.setConflictViewMode(mode);
    setViewMode(mode);
  };

  useEffect(() => {
    if (conflicts.length === 0) {
      setSelectedKey(null);
      return;
    }
    if (!selectedKey || !conflicts.some((item) => item.key === selectedKey)) {
      setSelectedKey(conflicts[0].key);
    }
  }, [conflicts, selectedKey]);

  useEffect(() => {
    const onFocus = (conflict: MergeConflict) => setSelectedKey(conflict.key);
    project.on("collab-conflict-focus", onFocus);
    return () => {
      project.off("collab-conflict-focus", onFocus);
    };
  }, [project]);

  const grouped = useMemo(() => {
    const map = new Map<string, MergeConflict[]>();
    for (const conflict of conflicts) {
      const groupId = conflict.entityId ?? `canvas:${conflict.path}`;
      const list = map.get(groupId) ?? [];
      list.push(conflict);
      map.set(groupId, list);
    }
    return [...map.entries()];
  }, [conflicts]);

  if (conflicts.length === 0) return null;

  const focusConflict = (conflict: MergeConflict) => {
    setSelectedKey(conflict.key);
    if (conflict.entityId) project.collaboration.focusObject(conflict.entityId);
  };

  const resolve = async (key: string, choice: "local" | "server") => {
    try {
      await project.collaboration.resolveConflict(key, choice);
      onResolved?.();
    } catch (error) {
      toast.error(`处理冲突失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const resolveAll = async (choice: "local" | "server") => {
    const ok = await Dialog.confirm(
      choice === "local" ? "全部采用我的版本" : "全部采用服务器版本",
      `将一次性处理 ${conflicts.length} 项冲突，是否继续？`,
      { destructive: choice === "local" },
    );
    if (!ok) return;
    try {
      await project.collaboration.resolveAllConflicts(choice);
      onResolved?.();
    } catch (error) {
      toast.error(`批量处理冲突失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <section className="rounded-md border border-amber-500/40">
      <div className="flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-2 py-1.5">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <AlertTriangle className="size-4 text-amber-500" />
          待处理冲突
          <Badge variant="secondary">{conflicts.length}</Badge>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => void resolveAll("local")}>
            全部采用我的
          </Button>
          <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => void resolveAll("server")}>
            全部采用服务器
          </Button>
        </div>
      </div>
      <div className="flex items-center gap-1 border-b border-amber-500/20 px-2 py-1 text-xs">
        <span className="text-muted-foreground">画布对比：</span>
        {(
          [
            ["overlay", "叠加对比"],
            ["local", "本地"],
            ["server", "服务器"],
          ] as const
        ).map(([mode, label]) => (
          <Button
            key={mode}
            size="sm"
            variant={viewMode === mode ? "default" : "outline"}
            className="h-5 px-1.5 text-[11px]"
            onClick={() => changeViewMode(mode)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div ref={listRef} className="max-h-72 space-y-2 overflow-auto p-2">
        {grouped.map(([groupId, items]) => (
          <div key={groupId} className="space-y-1">
            {items.map((conflict) => {
              const selected = conflict.key === selectedKey;
              return (
                <div
                  key={conflict.key}
                  data-conflict-key={conflict.key}
                  className={cn(
                    "cursor-pointer rounded-md border px-2 py-1.5 text-xs transition-colors",
                    selected ? "border-primary bg-primary/5" : "hover:border-muted-foreground/40",
                  )}
                  onClick={() => focusConflict(conflict)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {conflict.entityId && <Crosshair className="text-muted-foreground size-3 shrink-0" />}
                      <span className="truncate font-medium">{conflictFieldLabel(conflict)}</span>
                      <span className="text-muted-foreground shrink-0">{conflictElementTypeLabel(conflict)}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {conflict.reason && <Badge variant="outline">{conflictReasonLabel(conflict.reason)}</Badge>}
                      <Badge variant="outline">{conflictKindLabel(conflict.kind)}</Badge>
                    </div>
                  </div>
                  <div className="mt-1.5 flex gap-1.5">
                    <ConflictValue label="本地" value={formatConflictLocal(conflict)} tone="local" />
                    <ConflictValue label="服务器" value={formatConflictServer(conflict)} tone="server" />
                  </div>
                  <div className="mt-1.5 flex justify-end gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs"
                      onClick={(event) => {
                        event.stopPropagation();
                        void resolve(conflict.key, "local");
                      }}
                    >
                      <Check className="size-3" />
                      采用我的
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs"
                      onClick={(event) => {
                        event.stopPropagation();
                        void resolve(conflict.key, "server");
                      }}
                    >
                      <Server className="size-3" />
                      采用服务器
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
