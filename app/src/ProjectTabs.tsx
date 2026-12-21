import { Vector } from "@graphif/data-structures";
import { cn } from "@udecode/cn";
import { useAtomValue } from "jotai";
import { CircleAlert, CloudUpload, X } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import TabContextMenu from "./components/tab-context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "./components/ui/tooltip";
import { Project, ProjectState } from "./core/Project";
import { SoundService } from "./core/service/feedbackService/SoundService";
import { Settings } from "./core/service/Settings";
import { ComponentTab, Tab } from "./core/Tab";
import { TabWorkspace } from "./core/TabWorkspace";
import { activeResourceTabAtom } from "./state";
import { replaceTextWhenProtect } from "./utils/font";

// 将 ProjectTabs 移出 App 组件，作为独立组件
export const ProjectTabs = memo(function ProjectTabs({
  groupId,
  tabs,
  activeTab,
  onTabClick,
  onTabClose,
  isClassroomMode,
}: {
  groupId: string;
  tabs: Tab[];
  activeTab: Tab | undefined;
  onTabClick: (tab: Tab) => void;
  onTabClose: (tab: Tab) => void;
  isClassroomMode: boolean;
}) {
  const tabsContainerRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  const [protectingPrivacy, setProtectingPrivacy] = useState(Settings.protectingPrivacy);
  const [hoveredTabId, setHoveredTabId] = useState<string | null>(null);
  const [focusedTabId, setFocusedTabId] = useState<string | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const activeResourceTab = useAtomValue(activeResourceTabAtom);

  useEffect(() => {
    const unwatch = Settings.watch("protectingPrivacy", setProtectingPrivacy);
    return unwatch;
  }, []);

  const updateOverflow = useCallback(() => {
    const container = tabsContainerRef.current;
    if (!container) return;
    const left = container.scrollLeft > 0.5;
    const right = container.scrollLeft + container.clientWidth < container.scrollWidth - 0.5;
    setOverflow((current) => (current.left === left && current.right === right ? current : { left, right }));
  }, []);

  const revealTab = useCallback(
    (tabId: string) => {
      const container = tabsContainerRef.current;
      const tabElement = tabRefs.current.get(tabId);
      if (!container || !tabElement || container.clientWidth <= 0) return;

      const tabLeft = tabElement.offsetLeft;
      const tabRight = tabLeft + tabElement.offsetWidth;
      const viewportLeft = container.scrollLeft;
      const viewportRight = viewportLeft + container.clientWidth;
      let nextScrollLeft = viewportLeft;

      if (tabLeft < viewportLeft) {
        nextScrollLeft = tabLeft;
      } else if (tabRight > viewportRight) {
        nextScrollLeft = tabRight - container.clientWidth;
      }

      if (nextScrollLeft !== viewportLeft) {
        container.scrollLeft = Math.max(0, nextScrollLeft);
      }
      updateOverflow();
    },
    [updateOverflow],
  );

  const tabOrderKey = tabs.map((tab) => tab.id).join("\u0000");

  useLayoutEffect(() => {
    if (activeTab) revealTab(activeTab.id);
    updateOverflow();
  }, [activeTab?.id, revealTab, tabOrderKey, updateOverflow]);

  useEffect(() => {
    const container = tabsContainerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => {
      if (activeTab) revealTab(activeTab.id);
      updateOverflow();
    });
    observer.observe(container);
    for (const tabElement of tabRefs.current.values()) observer.observe(tabElement);
    return () => observer.disconnect();
  }, [activeTab?.id, revealTab, tabOrderKey, updateOverflow]);

  const handleTabClick = useCallback(
    (tab: Tab) => {
      revealTab(tab.id);
      onTabClick(tab);
    },
    [onTabClick, revealTab],
  );

  const handleTabClose = useCallback(
    async (tab: Tab, e: React.MouseEvent) => {
      e.stopPropagation();
      await onTabClose(tab);
    },
    [onTabClose],
  );

  const handleScroll = useCallback(() => {
    updateOverflow();
  }, [updateOverflow]);

  return (
    <div
      data-pg-tab-bar
      data-pg-tab-group-bar-id={groupId}
      className={cn(
        "border-border/60 bg-card pointer-events-auto relative z-10 h-8 w-full overflow-hidden border-b",
        isClassroomMode && "opacity-0",
      )}
    >
      <div
        ref={tabsContainerRef}
        data-pg-tab-scroll
        className="scrollbar-hide relative flex h-full w-full items-center overflow-x-auto px-2 whitespace-nowrap"
        onScroll={handleScroll}
        onWheel={(event) => {
          if (event.shiftKey || event.ctrlKey || event.deltaX !== 0) return;
          event.currentTarget.scrollLeft += event.deltaY;
        }}
      >
        {tabs.map((tab, index) => {
          const isActive = activeTab?.id === tab.id;
          const title = protectingPrivacy ? replaceTextWhenProtect(tab.title ?? "") : tab.title;
          const hasResourceContext = tab instanceof ComponentTab && tab.contextTarget === "activeResourceTab";
          const project = tab instanceof Project ? tab : null;
          const actionKind = project?.isSaving
            ? "saving"
            : project?.projectState === ProjectState.Unsaved && project.uri.scheme !== "draft"
              ? "save"
              : "close";
          const hasPersistentState =
            project !== null && (project.isSaving || project.projectState !== ProjectState.Saved);
          const showAction = hasPersistentState || isActive || hoveredTabId === tab.id || focusedTabId === tab.id;
          const previousTab = tabs[index - 1];
          const isEngaged = isActive || hoveredTabId === tab.id || focusedTabId === tab.id;
          const previousEngaged =
            previousTab !== undefined &&
            (activeTab?.id === previousTab.id || hoveredTabId === previousTab.id || focusedTabId === previousTab.id);
          const showDivider = index > 0 && !isEngaged && !previousEngaged;
          return (
            <TabContextMenu key={tab.id} tab={tab} onClose={onTabClose}>
              <div
                ref={(element) => {
                  if (element) tabRefs.current.set(tab.id, element);
                  else tabRefs.current.delete(tab.id);
                }}
                data-pg-docked-tab-id={tab.id}
                className={cn(
                  "has-[[data-pg-tab-title]:focus-visible]:ring-ring/50 relative flex h-7 w-max max-w-[220px] min-w-24 flex-[0_1_auto] cursor-pointer items-center rounded-sm pr-1.5 pl-2 transition-colors has-[[data-pg-tab-title]:focus-visible]:ring-2",
                  isActive
                    ? "bg-muted/80 text-foreground hover:bg-muted/90"
                    : "text-muted-foreground hover:bg-muted/45 hover:text-foreground",
                )}
                onMouseDown={(e) => {
                  if (e.button === 0) {
                    SoundService.play.mouseClickButton();
                    handleTabClick(tab);
                    if ((e.target as Element).closest("[data-pg-tab-action]")) return;
                    const start = new Vector(e.clientX, e.clientY);
                    let dragged = false;
                    const onMouseUp = (event: MouseEvent) => {
                      window.removeEventListener("mousemove", onMouseMove);
                      window.removeEventListener("mouseup", onMouseUp);
                      const target = TabWorkspace.getDropTarget(event.clientX, event.clientY);
                      TabWorkspace.clearDropPreview();
                      if (!dragged) return;
                      if (target) {
                        TabWorkspace.moveTab(tab.id, target);
                      } else {
                        TabWorkspace.float(tab.id, new Vector(event.clientX - 80, event.clientY - 12));
                      }
                    };
                    const onMouseMove = (event: MouseEvent) => {
                      if (new Vector(event.clientX, event.clientY).subtract(start).magnitude() < 8) return;
                      dragged = true;
                      TabWorkspace.previewDrop(event.clientX, event.clientY);
                    };
                    window.addEventListener("mousemove", onMouseMove);
                    window.addEventListener("mouseup", onMouseUp);
                  } else if (e.button === 1) {
                    e.preventDefault();
                    onTabClose(tab);
                    SoundService.play.cuttingLineRelease();
                  }
                }}
                onMouseEnter={() => {
                  setHoveredTabId(tab.id);
                  SoundService.play.mouseEnterButton();
                }}
                onMouseLeave={() => {
                  setHoveredTabId((current) => (current === tab.id ? null : current));
                }}
                onFocusCapture={() => {
                  setFocusedTabId(tab.id);
                  revealTab(tab.id);
                }}
                onBlurCapture={(event) => {
                  const nextTarget = event.relatedTarget;
                  if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
                  setFocusedTabId((current) => (current === tab.id ? null : current));
                }}
              >
                {showDivider && (
                  <span
                    aria-hidden="true"
                    data-pg-tab-divider
                    className="bg-border/80 pointer-events-none absolute inset-y-2 left-0 w-px"
                  />
                )}
                <button
                  type="button"
                  role="tab"
                  data-pg-tab-title
                  aria-selected={isActive}
                  tabIndex={0}
                  className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm bg-transparent text-left text-xs outline-none"
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    handleTabClick(tab);
                  }}
                >
                  {tab.icon && <tab.icon className="size-3 shrink-0" />}
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  {hasResourceContext && (
                    <span className="max-w-24 min-w-0 shrink truncate opacity-70">
                      → {activeResourceTab?.title ?? "无项目"}
                    </span>
                  )}
                </button>
                <span data-pg-tab-tail-slot className="flex size-4 shrink-0 items-center justify-center">
                  {showAction ? (
                    <button
                      type="button"
                      data-pg-tab-action
                      aria-label={
                        actionKind === "saving"
                          ? `正在保存 ${title}`
                          : actionKind === "save"
                            ? `保存 ${title}`
                            : `关闭 ${title}`
                      }
                      className="hover:bg-foreground/10 focus-visible:ring-ring/50 flex size-4 cursor-pointer items-center justify-center rounded-sm bg-transparent outline-none focus-visible:ring-2"
                      onClick={(e) => {
                        if (actionKind === "saving") {
                          toast.warning("正在保存中，请勿擅自做多余的操作");
                        } else if (actionKind === "save" && project) {
                          project.save();
                        } else {
                          handleTabClose(tab, e);
                        }
                        SoundService.play.cuttingLineRelease();
                      }}
                    >
                      {project?.isSaving ? (
                        <span className="grid size-3.5 animate-spin grid-cols-2">
                          <span className="border-accent-foreground w-full animate-pulse rounded-full border-1 p-0.5"></span>
                          <span className="border-accent-foreground w-full rounded-full border-1 p-0.5"></span>
                          <span className="border-accent-foreground w-full rounded-full border-1 p-0.5"></span>
                          <span className="border-accent-foreground w-full animate-pulse rounded-full border-1 p-0.5"></span>
                        </span>
                      ) : project?.projectState === ProjectState.Saved ? (
                        <X className="size-4 scale-75 opacity-75" />
                      ) : project?.projectState === ProjectState.Stashed ? (
                        <CloudUpload className="size-4" />
                      ) : project ? (
                        <Tooltip>
                          {/* 醒目提醒用户，崩溃了丢了文件别怪开发者提醒不到位 */}
                          <TooltipTrigger>
                            <span className="flex size-4 items-center justify-center">
                              <CircleAlert className="*:text-destructive! text-destructive! size-4" />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>未保存！</TooltipContent>
                        </Tooltip>
                      ) : (
                        <X className="size-4 scale-75 opacity-75" />
                      )}
                    </button>
                  ) : (
                    <span aria-hidden="true" className="size-4" />
                  )}
                </span>
              </div>
            </TabContextMenu>
          );
        })}
      </div>
      {overflow.left && (
        <span
          aria-hidden="true"
          data-pg-tab-fade="left"
          className="from-card via-card/65 pointer-events-none absolute inset-y-0 left-0 z-10 w-5 bg-gradient-to-r to-transparent"
        />
      )}
      {overflow.right && (
        <span
          aria-hidden="true"
          data-pg-tab-fade="right"
          className="from-card via-card/65 pointer-events-none absolute inset-y-0 right-0 z-10 w-5 bg-gradient-to-l to-transparent"
        />
      )}
    </div>
  );
});
