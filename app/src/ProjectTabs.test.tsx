// @vitest-environment jsdom

import { act } from "react";
import { Provider } from "jotai";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { URI } from "vscode-uri";

let resizeCallback: (() => void) | undefined;

const mocks = vi.hoisted(() => {
  const settings = {
    protectingPrivacy: false,
    protectingPrivacyMode: "secretWord",
    watch: vi.fn(() => () => {}),
  };
  const sound = {
    mouseClickButton: vi.fn(),
    mouseEnterButton: vi.fn(),
    cuttingLineRelease: vi.fn(),
  };
  const toast = {
    warning: vi.fn(),
  };
  const translations: Record<string, string> = {
    "actions.saving": "Saving",
    "actions.save": "Save",
    "actions.close": "Close",
    savingWarning: "Saving in progress.",
    unsavedWarning: "Unsaved!",
    noResource: "No project",
  };
  const translate = vi.fn((key: string, options?: { title?: string }) => {
    const text = translations[key] ?? key;
    return options?.title === undefined ? text : `${text} ${options.title}`;
  });
  const tabWorkspace = {
    getDropTarget: vi.fn(),
    clearDropPreview: vi.fn(),
    previewDrop: vi.fn(),
    moveTab: vi.fn(),
    float: vi.fn(),
    split: vi.fn(),
    dock: vi.fn(),
    close: vi.fn(),
  };
  return { settings, sound, toast, translate, tabWorkspace };
});

vi.mock("@/core/service/Settings", () => ({ Settings: mocks.settings }));
vi.mock("@/core/service/feedbackService/SoundService", () => ({
  SoundService: { play: mocks.sound },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.translate }) }));
vi.mock("@/core/TabWorkspace", () => ({ TabWorkspace: mocks.tabWorkspace }));
vi.mock("@/core/Project", async () => {
  const { Tab } = await import("@/core/Tab");
  const ProjectState = {
    Saved: 0,
    Stashed: 1,
    Unsaved: 2,
  } as const;

  class Project extends Tab {
    private _uri: URI;
    private _projectState: (typeof ProjectState)[keyof typeof ProjectState] = ProjectState.Unsaved;
    private _isSaving = false;

    constructor(uri: URI) {
      super({});
      this._uri = uri;
    }

    override get title() {
      return this._uri.path.split("/").pop() ?? "";
    }

    get uri() {
      return this._uri;
    }

    get isDraft() {
      return this._uri.scheme === "draft";
    }

    get projectState() {
      return this._projectState;
    }

    set projectState(state: (typeof ProjectState)[keyof typeof ProjectState]) {
      this._projectState = state;
    }

    get isSaving() {
      return this._isSaving;
    }

    set isSaving(isSaving: boolean) {
      this._isSaving = isSaving;
    }

    async save() {}

    getComponent() {
      return () => null;
    }
  }

  return { Project, ProjectState };
});

import { Project, ProjectState } from "@/core/Project";
import { ComponentTab, Tab } from "@/core/Tab";
import { activeTabAtom, store } from "@/state";
import { ProjectTabs } from "./ProjectTabs";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.settings.protectingPrivacy = false;
  mocks.settings.watch.mockClear();
  mocks.sound.mouseClickButton.mockClear();
  mocks.sound.mouseEnterButton.mockClear();
  mocks.sound.cuttingLineRelease.mockClear();
  mocks.toast.warning.mockClear();
  mocks.translate.mockClear();
  for (const method of Object.values(mocks.tabWorkspace)) method.mockReset();
  resizeCallback = undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resizeCallback = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  store.set(activeTabAtom, undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderTabs(
  tabs: (ComponentTab | Project)[],
  activeTab: ComponentTab | Project | undefined,
  callbacks: {
    onTabClick?: (tab: Tab) => void;
    onTabClose?: (tab: Tab) => void | Promise<void>;
  } = {},
) {
  const onTabClick = callbacks.onTabClick ?? vi.fn();
  const onTabClose = callbacks.onTabClose ?? vi.fn();
  await act(async () =>
    root.render(
      <Provider store={store}>
        <ProjectTabs
          groupId="main"
          tabs={tabs}
          activeTab={activeTab}
          onTabClick={onTabClick}
          onTabClose={onTabClose}
          isClassroomMode={false}
        />
      </Provider>,
    ),
  );
  return { onTabClick, onTabClose };
}

function layoutTabs(
  tabs: ComponentTab[],
  positions: Map<string, { left: number; width: number }>,
  scroll: { clientWidth: number; scrollWidth: number },
) {
  positions.clear();
  tabs.forEach((tab, index) => positions.set(tab.id, { left: index * 100, width: 100 }));
  scroll.scrollWidth = tabs.length * 100;
}

function mockTabLayout(tabs: ComponentTab[], clientWidth = 240) {
  const positions = new Map<string, { left: number; width: number }>();
  const scroll = { clientWidth, scrollWidth: tabs.length * 100 };
  layoutTabs(tabs, positions, scroll);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
    return positions.get(this.dataset.pgDockedTabId ?? "")?.left ?? 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return positions.get(this.dataset.pgDockedTabId ?? "")?.width ?? 0;
  });
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-pg-tab-scroll") ? scroll.clientWidth : 0;
  });
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-pg-tab-scroll") ? scroll.scrollWidth : 0;
  });
  return { positions, scroll };
}

function fadeSides() {
  return Array.from(container.querySelectorAll<HTMLElement>("[data-pg-tab-fade]"), (fade) =>
    fade.getAttribute("data-pg-tab-fade"),
  );
}

async function hoverTab(element: HTMLElement, hovered: boolean) {
  await act(async () => {
    element.dispatchEvent(
      new MouseEvent(hovered ? "mouseover" : "mouseout", {
        bubbles: true,
        relatedTarget: document.body,
      }),
    );
  });
}

async function invokeContextMenuItem(element: HTMLElement, label: string) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
  });
  const item = Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((candidate) =>
    candidate.textContent?.includes(label),
  );
  if (!item) throw new Error(`Context menu item not found: ${label}`);
  await act(async () => {
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}

it("keeps each tab's icon, title, active state, and fixed tail slot", async () => {
  const Icon = () => <svg data-testid="tab-icon" />;
  const active = new ComponentTab({ title: "当前项目", icon: Icon, layout: "docked" });
  const inactive = new ComponentTab({ title: "另一个项目", icon: Icon, layout: "docked" });

  await renderTabs([active, inactive], active);

  const tabs = Array.from(container.querySelectorAll<HTMLElement>("[data-pg-docked-tab-id]"));
  expect(tabs).toHaveLength(2);
  expect(tabs.map((tab) => tab.querySelector('[role="tab"]')?.getAttribute("aria-selected"))).toEqual([
    "true",
    "false",
  ]);
  expect(tabs.map((tab) => tab.textContent)).toEqual(["当前项目", "另一个项目"]);
  expect(tabs.map((tab) => tab.querySelectorAll('[data-testid="tab-icon"]').length)).toEqual([1, 1]);
  expect(tabs.map((tab) => tab.querySelectorAll("[data-pg-tab-tail-slot]").length)).toEqual([1, 1]);
});

it("shows a saved tab's close control only when active, hovered, or keyboard focused", async () => {
  const active = new ComponentTab({ title: "当前项目", layout: "docked" });
  const inactive = new ComponentTab({ title: "另一个项目", layout: "docked" });
  const savedProject = new Project(URI.file("/saved.prg"));
  savedProject.projectState = ProjectState.Saved;
  const { onTabClose } = await renderTabs([active, inactive, savedProject], active);

  const activeTab = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${active.id}"]`)!;
  const inactiveTab = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${inactive.id}"]`)!;
  const savedProjectTab = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${savedProject.id}"]`)!;

  expect(activeTab.querySelector("[data-pg-tab-action]")).not.toBeNull();
  expect(inactiveTab.querySelector("[data-pg-tab-action]")).toBeNull();
  expect(savedProjectTab.querySelector("[data-pg-tab-action]")).toBeNull();
  expect(inactiveTab.querySelector("[data-pg-tab-tail-slot]")).not.toBeNull();

  await hoverTab(inactiveTab, true);
  expect(inactiveTab.querySelector("[data-pg-tab-action]")).not.toBeNull();

  await hoverTab(inactiveTab, false);
  expect(inactiveTab.querySelector("[data-pg-tab-action]")).toBeNull();

  const inactiveTitle = inactiveTab.querySelector<HTMLButtonElement>('[role="tab"]')!;
  await act(async () => inactiveTitle.focus());
  expect(inactiveTab.querySelector("[data-pg-tab-action]")).not.toBeNull();

  const close = inactiveTab.querySelector<HTMLButtonElement>("[data-pg-tab-action]")!;
  expect(close.getAttribute("aria-label")).toBe("Close 另一个项目");
  await act(async () => close.click());
  expect(onTabClose).toHaveBeenCalledWith(inactive);

  await act(async () => inactiveTitle.focus());
  await act(async () => inactiveTitle.blur());
  expect(inactiveTab.querySelector("[data-pg-tab-action]")).toBeNull();
});

it("keeps unsaved, saving, and stashed actions discoverable and routes them through existing behavior", async () => {
  const active = new ComponentTab({ title: "当前项目", layout: "docked" });
  const unsaved = new Project(URI.file("/unsaved.prg"));
  unsaved.projectState = ProjectState.Unsaved;
  const draft = new Project(URI.parse("draft:1"));
  draft.projectState = ProjectState.Unsaved;
  const saving = new Project(URI.file("/saving.prg"));
  saving.isSaving = true;
  const stashed = new Project(URI.file("/stashed.prg"));
  stashed.projectState = ProjectState.Stashed;
  const save = vi.spyOn(unsaved, "save").mockResolvedValue(undefined);
  const { onTabClose } = await renderTabs([active, unsaved, draft, saving, stashed], active);

  for (const tab of [unsaved, draft, saving, stashed]) {
    const element = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tab.id}"]`)!;
    expect(element.querySelector("[data-pg-tab-action]")).not.toBeNull();
  }

  const unsavedElement = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${unsaved.id}"]`)!;
  await hoverTab(unsavedElement, true);
  const unsavedAction = unsavedElement.querySelector<HTMLButtonElement>("[data-pg-tab-action]")!;
  expect(unsavedAction.getAttribute("aria-label")).toBe("Save unsaved.prg");
  expect(mocks.translate).toHaveBeenCalledWith("actions.save", { title: "unsaved.prg" });
  await act(async () => unsavedAction.click());
  expect(save).toHaveBeenCalledOnce();
  expect(onTabClose).not.toHaveBeenCalledWith(unsaved);

  const draftAction = container.querySelector<HTMLButtonElement>(
    `[data-pg-docked-tab-id="${draft.id}"] [data-pg-tab-action]`,
  )!;
  await act(async () => draftAction.click());
  expect(onTabClose).toHaveBeenCalledWith(draft);

  const savingAction = container.querySelector<HTMLButtonElement>(
    `[data-pg-docked-tab-id="${saving.id}"] [data-pg-tab-action]`,
  )!;
  await act(async () => savingAction.click());
  expect(mocks.toast.warning).toHaveBeenCalledWith("Saving in progress.");
  expect(mocks.translate).toHaveBeenCalledWith("savingWarning");
  expect(onTabClose).not.toHaveBeenCalledWith(saving);

  const stashedAction = container.querySelector<HTMLButtonElement>(
    `[data-pg-docked-tab-id="${stashed.id}"] [data-pg-tab-action]`,
  )!;
  await act(async () => stashedAction.click());
  expect(onTabClose).toHaveBeenCalledWith(stashed);
  expect(mocks.sound.cuttingLineRelease).toHaveBeenCalledTimes(4);
});

it("reveals an active tab after switching, dragging it, or opening it", async () => {
  const tabs = ["一", "二", "三", "四"].map((title) => new ComponentTab({ title, layout: "docked" }));
  const { positions, scroll } = mockTabLayout(tabs);

  await renderTabs(tabs, tabs[0]);
  const viewport = container.querySelector<HTMLElement>("[data-pg-tab-scroll]")!;
  expect(viewport.scrollLeft).toBe(0);

  await act(async () => {
    viewport.scrollLeft = 0;
  });
  await renderTabs([...tabs], tabs[2]);
  expect(viewport.scrollLeft).toBe(80);
  const middleTab = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tabs[2].id}"]`)!;
  expect(viewport.scrollLeft + viewport.clientWidth - (middleTab.offsetLeft + middleTab.offsetWidth)).toBe(20);

  await act(async () => {
    viewport.scrollLeft = 0;
  });
  const active = tabs[3];
  await renderTabs([...tabs], active);
  expect(viewport.scrollLeft).toBe(160);

  await act(async () => {
    viewport.scrollLeft = 100;
    viewport.dispatchEvent(new Event("scroll"));
  });
  mocks.tabWorkspace.getDropTarget.mockReturnValue({ groupId: "main", index: 1 });
  mocks.tabWorkspace.moveTab.mockReturnValue(true);
  const activeElement = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${active.id}"]`)!;
  const reordered = [tabs[0], tabs[3], tabs[1], tabs[2]];
  await act(async () => {
    activeElement.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 300, clientY: 20, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 320, clientY: 20, bubbles: true }));
    layoutTabs(reordered, positions, scroll);
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 120, clientY: 20, bubbles: true }));
  });
  await renderTabs(reordered, active);
  expect(viewport.scrollLeft).toBe(80);
  expect(mocks.tabWorkspace.moveTab).toHaveBeenCalledWith(active.id, { groupId: "main", index: 1 });

  const opened = new ComponentTab({ title: "五", layout: "docked" });
  const withOpened = [...reordered, opened];
  layoutTabs(withOpened, positions, scroll);
  await renderTabs(withOpened, opened);
  expect(viewport.scrollLeft).toBe(260);
  expect(viewport.scrollLeft).toBe(scroll.scrollWidth - scroll.clientWidth);
});

it("retries an active-tab reveal when the tab strip later receives width", async () => {
  const tabs = ["一", "二", "三", "四"].map((title) => new ComponentTab({ title, layout: "docked" }));
  const { scroll } = mockTabLayout(tabs, 0);
  await renderTabs(tabs, tabs[3]);
  const viewport = container.querySelector<HTMLElement>("[data-pg-tab-scroll]")!;

  expect(viewport.scrollLeft).toBe(0);
  await act(async () => {
    scroll.clientWidth = 240;
    resizeCallback?.();
  });
  expect(viewport.scrollLeft).toBe(160);
});

it.each([true, false])("handles a same-position drag when moveTab returns %s", async (moved) => {
  const tabs = ["一", "二", "三", "四"].map((title) => new ComponentTab({ title, layout: "docked" }));
  mockTabLayout(tabs);
  await renderTabs(tabs, tabs[1]);
  const viewport = container.querySelector<HTMLElement>("[data-pg-tab-scroll]")!;
  const activeElement = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tabs[1].id}"]`)!;
  mocks.tabWorkspace.getDropTarget.mockReturnValue({ groupId: "main", index: 1 });
  mocks.tabWorkspace.moveTab.mockReturnValue(moved);

  await act(async () => {
    activeElement.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 100, clientY: 20, bubbles: true }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 120, clientY: 20, bubbles: true }));
  });
  await act(async () => {
    viewport.scrollLeft = 160;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await act(async () => {
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 120, clientY: 20, bubbles: true }));
  });
  expect(viewport.scrollLeft).toBe(moved ? 80 : 160);

  await act(async () => {
    viewport.scrollLeft = 160;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await act(async () => resizeCallback?.());

  expect(mocks.tabWorkspace.moveTab).toHaveBeenCalledWith(tabs[1].id, { groupId: "main", index: 1 });
  expect(viewport.scrollLeft).toBe(160);
});

it("preserves manual scroll when inactive tabs are resized, reordered, or closed", async () => {
  const tabs = ["一", "二", "三", "四", "五", "六", "七"].map((title) => new ComponentTab({ title, layout: "docked" }));
  const { positions, scroll } = mockTabLayout(tabs);
  const onTabClose = vi.fn();
  await renderTabs(tabs, tabs[0], { onTabClose });
  const viewport = container.querySelector<HTMLElement>("[data-pg-tab-scroll]")!;

  await act(async () => {
    viewport.scrollLeft = 220;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await act(async () => resizeCallback?.());
  expect(viewport.scrollLeft).toBe(220);

  const reordered = [tabs[6], tabs[0], tabs[1], tabs[2], tabs[3], tabs[4], tabs[5]];
  layoutTabs(reordered, positions, scroll);
  await renderTabs(reordered, tabs[0], { onTabClose });
  expect(viewport.scrollLeft).toBe(220);

  const closeTab = reordered[6];
  const closeElement = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${closeTab.id}"]`)!;
  await invokeContextMenuItem(closeElement, "关闭");
  expect(onTabClose).toHaveBeenCalledWith(closeTab);
  expect(mocks.tabWorkspace.close).not.toHaveBeenCalled();
  const afterClose = reordered.filter((tab) => tab !== closeTab);
  layoutTabs(afterClose, positions, scroll);
  await renderTabs(afterClose, tabs[0], { onTabClose });
  expect(viewport.scrollLeft).toBe(220);

  const middleClickTab = afterClose[5];
  const middleClickElement = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${middleClickTab.id}"]`)!;
  await act(async () => {
    middleClickElement.dispatchEvent(new MouseEvent("mousedown", { button: 1, bubbles: true, cancelable: true }));
  });
  expect(onTabClose).toHaveBeenCalledWith(middleClickTab);
  const afterMiddleClick = afterClose.filter((tab) => tab !== middleClickTab);
  layoutTabs(afterMiddleClick, positions, scroll);
  await renderTabs(afterMiddleClick, tabs[0], { onTabClose });
  expect(viewport.scrollLeft).toBe(220);
});

it("reveals keyboard-focused tabs, activates them from the keyboard, and marks cropped sides", async () => {
  const tabs = ["一", "二", "三", "四"].map((title) => new ComponentTab({ title, layout: "docked" }));
  mockTabLayout(tabs);
  const { onTabClick } = await renderTabs(tabs, tabs[0]);
  const viewport = container.querySelector<HTMLElement>("[data-pg-tab-scroll]")!;

  expect(fadeSides()).toEqual(["right"]);

  const targetTab = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tabs[2].id}"]`)!;
  const targetButton = targetTab.querySelector<HTMLButtonElement>('[role="tab"]')!;
  await act(async () => targetButton.focus());
  expect(viewport.scrollLeft).toBe(80);
  expect(viewport.scrollLeft + viewport.clientWidth - (targetTab.offsetLeft + targetTab.offsetWidth)).toBe(20);
  expect(onTabClick).not.toHaveBeenCalled();
  expect(fadeSides()).toEqual(["left", "right"]);

  await act(async () =>
    targetButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
  );
  await act(async () =>
    targetButton.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })),
  );
  expect(onTabClick).toHaveBeenNthCalledWith(1, tabs[2]);
  expect(onTabClick).toHaveBeenNthCalledWith(2, tabs[2]);

  await act(async () => {
    viewport.scrollLeft = 160;
    viewport.dispatchEvent(new Event("scroll"));
  });
  const leftTarget = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tabs[1].id}"]`)!;
  await act(async () => leftTarget.querySelector<HTMLButtonElement>('[role="tab"]')!.focus());
  expect(viewport.scrollLeft).toBe(80);
  expect(leftTarget.offsetLeft - viewport.scrollLeft).toBe(20);

  await act(async () => {
    viewport.scrollLeft = 0;
    viewport.dispatchEvent(new Event("scroll"));
    targetButton.focus();
  });
  await renderTabs([...tabs], tabs[0]);
  expect(viewport.scrollLeft).toBe(80);
});

it("keeps dividers only between tabs that are inactive, unhovered, and unfocused", async () => {
  const tabs = ["一", "二", "三", "四"].map((title) => new ComponentTab({ title, layout: "docked" }));
  await renderTabs(tabs, tabs[0]);
  const tabElements = tabs.map((tab) => container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tab.id}"]`)!);

  expect(tabElements.map((tab) => tab.querySelectorAll("[data-pg-tab-divider]").length)).toEqual([0, 0, 1, 1]);

  await hoverTab(tabElements[2], true);
  expect(tabElements.map((tab) => tab.querySelectorAll("[data-pg-tab-divider]").length)).toEqual([0, 0, 0, 0]);

  await hoverTab(tabElements[2], false);
  const title = tabElements[2].querySelector<HTMLButtonElement>('[role="tab"]')!;
  await act(async () => title.focus());
  expect(tabElements.map((tab) => tab.querySelectorAll("[data-pg-tab-divider]").length)).toEqual([0, 0, 0, 0]);
});

it("keeps privacy-protected titles inside the tab", async () => {
  mocks.settings.protectingPrivacy = true;
  const secret = new ComponentTab({ title: "Secret 123", layout: "docked" });
  await renderTabs([secret], secret);
  expect(container.querySelector('[role="tab"]')?.textContent).toBe("Aaaaaa 666");
});

it("keeps associated-resource context inside the tab", async () => {
  const resource = Object.assign(new ComponentTab({ title: "资源项目", layout: "docked" }), {
    uri: URI.file("/resource.prg"),
  });
  const tool = new ComponentTab({
    title: "工具",
    contextTarget: "activeResourceTab",
    layout: "docked",
  });
  store.set(activeTabAtom, resource);
  await renderTabs([resource, tool], resource);
  expect(container.querySelector(`[data-pg-docked-tab-id="${tool.id}"]`)?.textContent).toContain("→ 资源项目");
});

it("preserves middle-click close and its sound feedback", async () => {
  const tab = new ComponentTab({ title: "项目", layout: "docked" });
  const { onTabClose } = await renderTabs([tab], tab);
  const element = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tab.id}"]`)!;

  await act(async () => {
    element.dispatchEvent(new MouseEvent("mousedown", { button: 1, bubbles: true, cancelable: true }));
  });

  expect(onTabClose).toHaveBeenCalledWith(tab);
  expect(mocks.sound.cuttingLineRelease).toHaveBeenCalledOnce();
});

it("routes context-menu close through the provided close handler without closing the workspace directly", async () => {
  const active = new ComponentTab({ title: "当前项目", layout: "docked" });
  const unsaved = new Project(URI.file("/unsaved.prg"));
  unsaved.projectState = ProjectState.Unsaved;
  const onTabClose = vi.fn().mockResolvedValue(undefined);
  await renderTabs([active, unsaved], active, { onTabClose });

  const element = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${unsaved.id}"]`)!;
  await invokeContextMenuItem(element, "关闭");

  expect(onTabClose).toHaveBeenCalledWith(unsaved);
  expect(mocks.tabWorkspace.close).not.toHaveBeenCalled();
});

it("reports save and close failures through the DOM error event", async () => {
  const onError = vi.fn((event: ErrorEvent) => event.preventDefault());
  window.addEventListener("error", onError);
  try {
    const active = new ComponentTab({ title: "当前项目", layout: "docked" });
    const unsaved = new Project(URI.file("/unsaved.prg"));
    unsaved.projectState = ProjectState.Unsaved;
    const saveError = new Error("save failed");
    const save = vi.spyOn(unsaved, "save").mockRejectedValue(saveError);
    await renderTabs([active, unsaved], active);

    const saveAction = container.querySelector<HTMLButtonElement>(
      `[data-pg-docked-tab-id="${unsaved.id}"] [data-pg-tab-action]`,
    )!;
    await act(async () => {
      saveAction.click();
      await Promise.resolve();
    });
    expect(save).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].error).toBe(saveError);

    const closeTarget = new ComponentTab({ title: "关闭项目", layout: "docked" });
    const closeError = new Error("close failed");
    const onTabClose = vi.fn().mockRejectedValue(closeError);
    await renderTabs([active, closeTarget], active, { onTabClose });
    const closeElement = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${closeTarget.id}"]`)!;
    await hoverTab(closeElement, true);
    await act(async () => {
      closeElement.querySelector<HTMLButtonElement>("[data-pg-tab-action]")!.click();
      await Promise.resolve();
    });
    expect(onTabClose).toHaveBeenCalledWith(closeTarget);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError.mock.calls[1][0].error).toBe(closeError);
  } finally {
    window.removeEventListener("error", onError);
  }
});
