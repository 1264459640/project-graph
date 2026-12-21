import { Vector } from "@graphif/data-structures";
import { cn } from "@udecode/cn";
import { useAtomValue } from "jotai";
import { CircleAlert, CloudUpload, X } from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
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

const TAB_FADE_WIDTH = 20;

type TabAction = "saving" | "save" | "close";

function getTabAction(project: Project | null): TabAction {
  if (project?.isSaving) return "saving";
  if (project?.projectState === ProjectState.Unsaved && !project.isDraft) return "save";
  return "close";
}

function reportActionError(error: unknown) {
  window.dispatchEvent(new ErrorEvent("error", { error }));
}

function runReportedAction(action: () => void | Promise<void>): Promise<void> {
  try {
    return Promise.resolve(action()).catch(reportActionError);
  } catch (error) {
    reportActionError(error);
    return Promise.resolve();
  }
}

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
  onTabClose: (tab: Tab) => void | Promise<void>;
  isClassroomMode: boolean;
}) {
  const tabsContainerRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  const initializedRef = useRef(false);
  const previousActiveTabIdRef = useRef<string | undefined>(undefined);
  const pendingRevealTabIdRef = useRef<string | null>(null);
  const activeTabIdRef = useRef(activeTab?.id);
  const [protectingPrivacy, setProtectingPrivacy] = useState(Settings.protectingPrivacy);
  const [hoveredTabId, setHoveredTabId] = useState<string | null>(null);
  const [focusedTabId, setFocusedTabId] = useState<string | null>(null);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const [revealTick, setRevealTick] = useState(0);
  const activeResourceTab = useAtomValue(activeResourceTabAtom);
  const { t } = useTranslation("projectTabs");
  activeTabIdRef.current = activeTab?.id;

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
      if (!container || !tabElement || container.clientWidth <= 0) return false;

      const tabLeft = tabElement.offsetLeft;
      const tabRight = tabLeft + tabElement.offsetWidth;
      const viewportLeft = container.scrollLeft;
      const viewportRight = viewportLeft + container.clientWidth;
      const edgeInset = Math.min(TAB_FADE_WIDTH, container.clientWidth / 2);
      let nextScrollLeft = viewportLeft;

      if (tabLeft < viewportLeft + edgeInset) {
        nextScrollLeft = tabLeft - edgeInset;
      } else if (tabRight > viewportRight - edgeInset) {
        nextScrollLeft = tabRight - container.clientWidth + edgeInset;
      }

      const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
      const clampedScrollLeft = Math.min(maxScrollLeft, Math.max(0, nextScrollLeft));
      if (clampedScrollLeft !== viewportLeft) {
        container.scrollLeft = clampedScrollLeft;
      }
      updateOverflow();
      return true;
    },
    [updateOverflow],
  );

  const flushPendingReveal = useCallback(() => {
    const tabId = pendingRevealTabIdRef.current;
    if (!tabId) return;
    if (!tabRefs.current.has(tabId)) {
      pendingRevealTabIdRef.current = null;
      return;
    }
    if (revealTab(tabId)) {
      pendingRevealTabIdRef.current = null;
    }
  }, [revealTab]);

  const requestReveal = useCallback((tabId: string) => {
    pendingRevealTabIdRef.current = tabId;
    setRevealTick((value) => value + 1);
  }, []);

  const tabOrderKey = tabs.map((tab) => tab.id).join("\u0000");

  useLayoutEffect(() => {
    const activeTabId = activeTab?.id;
    if (!initializedRef.current) {
      initializedRef.current = true;
      previousActiveTabIdRef.current = activeTabId;
      if (activeTabId) pendingRevealTabIdRef.current = activeTabId;
    } else if (activeTabId !== previousActiveTabIdRef.current) {
      previousActiveTabIdRef.current = activeTabId;
      pendingRevealTabIdRef.current = activeTabId ?? null;
    }
    flushPendingReveal();
    updateOverflow();
  }, [activeTab?.id, flushPendingReveal, revealTick, tabOrderKey, updateOverflow]);

  useEffect(() => {
    const container = tabsContainerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => {
      flushPendingReveal();
      updateOverflow();
    });
    observer.observe(container);
    for (const tabElement of tabRefs.current.values()) observer.observe(tabElement);
    return () => observer.disconnect();
  }, [flushPendingReveal, tabOrderKey, updateOverflow]);

  const handleTabClick = useCallback(
    (tab: Tab) => {
      requestReveal(tab.id);
      onTabClick(tab);
    },
    [onTabClick, requestReveal],
  );

  const closeTab = useCallback((tab: Tab) => runReportedAction(() => onTabClose(tab)), [onTabClose]);

  return (
    <div
      data-pg-tab-bar
      data-pg-tab-group-bar-id={groupId}
      className={cn(
        "border-border/60 bg-background pointer-events-auto relative z-10 h-8 w-full overflow-hidden rounded-full border-b [corner-shape:round] sm:h-10",
        isClassroomMode && "opacity-0",
      )}
    >
      <div
        ref={tabsContainerRef}
        data-pg-tab-scroll
        className="scrollbar-hide relative flex h-full w-full items-center overflow-x-auto px-2 whitespace-nowrap"
        onScroll={updateOverflow}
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
          const action = getTabAction(project);
          const isEngaged = (candidate: Tab | undefined) =>
            candidate !== undefined &&
            (activeTab?.id === candidate.id || hoveredTabId === candidate.id || focusedTabId === candidate.id);
          const hasPersistentStatus =
            project !== null && (project.isSaving || project.projectState !== ProjectState.Saved);
          const showAction = hasPersistentStatus || isEngaged(tab);
          const previousTab = tabs[index - 1];
          const showDivider = index > 0 && !isEngaged(tab) && !isEngaged(previousTab);
          const actionLabel =
            action === "saving"
              ? t("actions.saving", { title })
              : action === "save"
                ? t("actions.save", { title })
                : t("actions.close", { title });
          return (
            <TabContextMenu key={tab.id} tab={tab} onClose={closeTab}>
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
                      const wasActive = tab.id === activeTabIdRef.current;
                      if (target) {
                        const moved = TabWorkspace.moveTab(tab.id, target);
                        if (moved && wasActive && target.groupId === groupId && !target.edge) {
                          requestReveal(tab.id);
                        }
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
                    closeTab(tab);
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
                  requestReveal(tab.id);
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
                  <span className="min-w-8 flex-1 truncate">{title}</span>
                  {hasResourceContext && (
                    <span className="max-w-24 min-w-0 shrink truncate opacity-70">
                      → {activeResourceTab?.title ?? t("noResource")}
                    </span>
                  )}
                </button>
                <span data-pg-tab-tail-slot className="flex size-4 shrink-0 items-center justify-center">
                  {showAction ? (
                    <button
                      type="button"
                      data-pg-tab-action
                      aria-label={actionLabel}
                      className="hover:bg-foreground/10 focus-visible:ring-ring/50 flex size-4 cursor-pointer items-center justify-center rounded-sm bg-transparent outline-none focus-visible:ring-2"
                      onClick={(e) => {
                        if (action === "saving") {
                          toast.warning(t("savingWarning"));
                        } else if (action === "save" && project) {
                          runReportedAction(() => project.save());
                        } else {
                          e.stopPropagation();
                          closeTab(tab);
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
                          <TooltipContent>{t("unsavedWarning")}</TooltipContent>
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
      {(["left", "right"] as const).map(
        (side) =>
          overflow[side] && (
            <span
              key={side}
              aria-hidden="true"
              data-pg-tab-fade={side}
              style={{ width: TAB_FADE_WIDTH }}
              className={cn(
                "from-background via-background/65 pointer-events-none absolute inset-y-0 z-10 to-transparent",
                side === "left" ? "left-0 bg-gradient-to-r" : "right-0 bg-gradient-to-l",
              )}
            />
          ),
      )}
    </div>
  );
});
