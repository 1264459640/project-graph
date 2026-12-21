// @vitest-environment jsdom

import { act } from "react";
import { Provider } from "jotai";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { URI } from "vscode-uri";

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
  return { settings, sound, toast };
});

vi.mock("@/core/service/Settings", () => ({ Settings: mocks.settings }));
vi.mock("@/core/service/feedbackService/SoundService", () => ({
  SoundService: { play: mocks.sound },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/core/Project", async () => {
  const { Tab } = await import("@/core/Tab");
  const ProjectState = {
    Saved: "saved",
    Stashed: "stashed",
    Unsaved: "unsaved",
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
import { ComponentTab } from "@/core/Tab";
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
  vi.stubGlobal(
    "ResizeObserver",
    class {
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

async function renderTabs(tabs: (ComponentTab | Project)[], activeTab: ComponentTab | Project | undefined) {
  const onTabClick = vi.fn();
  const onTabClose = vi.fn();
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

function mockTabLayout(tabs: ComponentTab[], clientWidth = 240) {
  const positions = new Map<string, { left: number; width: number }>(
    tabs.map((tab, index) => [tab.id, { left: index * 100, width: 100 }]),
  );
  const scroll = { clientWidth, scrollWidth: tabs.length * 100 };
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

  await act(async () => {
    inactiveTab.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
  });
  expect(inactiveTab.querySelector("[data-pg-tab-action]")).not.toBeNull();

  await act(async () => {
    inactiveTab.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  });
  expect(inactiveTab.querySelector("[data-pg-tab-action]")).toBeNull();

  const inactiveTitle = inactiveTab.querySelector<HTMLButtonElement>('[role="tab"]')!;
  await act(async () => inactiveTitle.focus());
  expect(inactiveTab.querySelector("[data-pg-tab-action]")).not.toBeNull();

  const close = inactiveTab.querySelector<HTMLButtonElement>("[data-pg-tab-action]")!;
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
  await act(async () => {
    unsavedElement.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
  });
  const unsavedAction = unsavedElement.querySelector<HTMLButtonElement>("[data-pg-tab-action]")!;
  expect(unsavedAction.getAttribute("aria-label")).toBe("保存 unsaved.prg");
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
  expect(mocks.toast.warning).toHaveBeenCalledWith("正在保存中，请勿擅自做多余的操作");
  expect(onTabClose).not.toHaveBeenCalledWith(saving);

  const stashedAction = container.querySelector<HTMLButtonElement>(
    `[data-pg-docked-tab-id="${stashed.id}"] [data-pg-tab-action]`,
  )!;
  await act(async () => stashedAction.click());
  expect(onTabClose).toHaveBeenCalledWith(stashed);
  expect(mocks.sound.cuttingLineRelease).toHaveBeenCalledTimes(4);
});

it("reveals an active tab after switching or reordering without resetting manual scroll on unrelated renders", async () => {
  const tabs = ["一", "二", "三", "四"].map((title) => new ComponentTab({ title, layout: "docked" }));
  const { positions } = mockTabLayout(tabs);

  await renderTabs(tabs, tabs[0]);
  const viewport = container.querySelector<HTMLElement>("[data-pg-tab-scroll]")!;
  expect(viewport.scrollLeft).toBe(0);

  await act(async () => {
    viewport.scrollLeft = 170;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await renderTabs([...tabs], tabs[0]);
  expect(viewport.scrollLeft).toBe(170);

  await act(async () => {
    viewport.scrollLeft = 0;
    viewport.dispatchEvent(new Event("scroll"));
  });
  await renderTabs([...tabs], tabs[3]);
  expect(viewport.scrollLeft).toBe(160);

  await act(async () => {
    viewport.scrollLeft = 0;
    viewport.dispatchEvent(new Event("scroll"));
  });
  const reordered = [tabs[0], tabs[2], tabs[3], tabs[1]];
  positions.clear();
  reordered.forEach((tab, index) => positions.set(tab.id, { left: index * 100, width: 100 }));
  await renderTabs(reordered, tabs[1]);
  expect(viewport.scrollLeft).toBe(160);
});

it("reveals keyboard-focused tabs, activates them from the keyboard, and marks cropped sides", async () => {
  const tabs = ["一", "二", "三", "四"].map((title) => new ComponentTab({ title, layout: "docked" }));
  mockTabLayout(tabs);
  const { onTabClick } = await renderTabs(tabs, tabs[0]);
  const viewport = container.querySelector<HTMLElement>("[data-pg-tab-scroll]")!;

  expect(
    Array.from(container.querySelectorAll<HTMLElement>("[data-pg-tab-fade]"), (fade) =>
      fade.getAttribute("data-pg-tab-fade"),
    ),
  ).toEqual(["right"]);

  const targetTab = container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tabs[2].id}"]`)!;
  const targetButton = targetTab.querySelector<HTMLButtonElement>('[role="tab"]')!;
  await act(async () => targetButton.focus());
  expect(viewport.scrollLeft).toBe(60);
  expect(onTabClick).not.toHaveBeenCalled();
  expect(
    Array.from(container.querySelectorAll<HTMLElement>("[data-pg-tab-fade]"), (fade) =>
      fade.getAttribute("data-pg-tab-fade"),
    ),
  ).toEqual(["left", "right"]);

  await act(async () =>
    targetButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
  );
  await act(async () =>
    targetButton.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })),
  );
  expect(onTabClick).toHaveBeenNthCalledWith(1, tabs[2]);
  expect(onTabClick).toHaveBeenNthCalledWith(2, tabs[2]);
});

it("keeps dividers only between tabs that are inactive, unhovered, and unfocused", async () => {
  const tabs = ["一", "二", "三", "四"].map((title) => new ComponentTab({ title, layout: "docked" }));
  await renderTabs(tabs, tabs[0]);
  const tabElements = tabs.map((tab) => container.querySelector<HTMLElement>(`[data-pg-docked-tab-id="${tab.id}"]`)!);

  expect(tabElements.map((tab) => tab.querySelectorAll("[data-pg-tab-divider]").length)).toEqual([0, 0, 1, 1]);

  await act(async () => {
    tabElements[2].dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
  });
  expect(tabElements.map((tab) => tab.querySelectorAll("[data-pg-tab-divider]").length)).toEqual([0, 0, 0, 0]);

  await act(async () => {
    tabElements[2].dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  });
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
