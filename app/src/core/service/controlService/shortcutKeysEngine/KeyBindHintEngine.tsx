import { Project, service } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import { matchSingleEmacsKey, parseSingleEmacsKey } from "@/utils/emacs";
import { Vector } from "@graphif/data-structures";
import { getTextSize } from "@/utils/font";
import { KeyBindsUI } from "./KeyBindsUI";
import { formatKeyBindSequenceToString } from "@/utils/keyDisplay";
import i18next from "i18next";

function scaledFontSize(base: number): number {
  return base * (Settings.uiScalePercent / 100);
}

interface ModifierState {
  control: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

interface HintBind {
  id: string;
  key: string;
  tokens: string[];
  title: string;
  order: number;
  usage: number;
  isContinuous: boolean;
  firstModifiers: ModifierState;
}

interface HintItem {
  id: string;
  displayKey: string;
  title: string;
}

interface PrefixHintCandidate {
  item: HintItem;
  usage: number;
  order: number;
  remainingLength: number;
}

/**
 * 快捷键提示引擎
 * 提示数据来自 KeyBindsUI 注册的真实快捷键与输入状态
 */
@service("keyBindHintEngine")
export class KeyBindHintEngine {
  constructor(private readonly project: Project) {}

  private readonly ITEMS_PER_PAGE = 10;

  private currentPage = 0;
  private currentModifierCombo = "";
  private lastModifierCombo = "";
  private hasModifierReleased = false;
  private pendingPageAdvance = false;

  private hintMode: "none" | "modifier" | "persistent" | "prefix" = "none";
  private items: HintItem[] = [];

  private activeBinds: HintBind[] = [];
  private lastActiveRefresh = 0;
  private lastInputRevision = -1;
  private lastModifierSnapshot = "";

  private getPressedModifiers(): ModifierState {
    const pressingKeys = this.project.controller.pressingKeySet;
    return {
      control: pressingKeys.has("control"),
      alt: pressingKeys.has("alt"),
      shift: pressingKeys.has("shift"),
      meta: pressingKeys.has("meta"),
    };
  }

  private isOnlyModifiersPressed(): boolean {
    const pressingKeys = this.project.controller.pressingKeySet;
    for (const key of pressingKeys) {
      if (!["control", "alt", "shift", "meta"].includes(key)) {
        return false;
      }
    }
    return true;
  }

  private getModifierSnapshot(modifiers: ModifierState): string {
    return [
      modifiers.control ? "C" : "",
      modifiers.alt ? "A" : "",
      modifiers.shift ? "S" : "",
      modifiers.meta ? "M" : "",
    ].join("");
  }

  private getKeyBindTitle(id: string): string {
    const translation = i18next.t(`${id}.title`, { ns: "keyBinds", defaultValue: "" });
    return translation || id;
  }

  private refreshActiveBinds(force: boolean) {
    const now = performance.now();
    if (!force && now - this.lastActiveRefresh < 200) return;
    this.lastActiveRefresh = now;

    const result: HintBind[] = [];
    const allUIKeyBinds = KeyBindsUI.getAllUIKeyBinds();
    let order = 0;

    for (const uiKeyBind of allUIKeyBinds) {
      if (!uiKeyBind.isEnabled || !uiKeyBind.key.trim()) continue;
      const whenResult = uiKeyBind.when(this.project);
      if (whenResult === false) continue;

      const tokens = uiKeyBind.key.trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) continue;

      const first = parseSingleEmacsKey(tokens[0]);
      result.push({
        id: uiKeyBind.id,
        key: uiKeyBind.key,
        tokens,
        title: this.getKeyBindTitle(uiKeyBind.id),
        order: order++,
        usage: KeyBindsUI.getKeyBindUsageCount(uiKeyBind.id),
        isContinuous: !!uiKeyBind.isContinuous,
        firstModifiers: {
          control: first.control,
          alt: first.alt,
          shift: first.shift,
          meta: first.meta,
        },
      });
    }

    this.activeBinds = result;
  }

  private hasSelectionContext(): boolean {
    return (
      this.project.stageManager.getSelectedStageObjects().length > 0 ||
      this.project.rectangleSelect.getRectangle() !== null
    );
  }

  private getModifierItems(modifiers: ModifierState): HintItem[] {
    return this.activeBinds
      .filter((bind) => {
        const first = bind.firstModifiers;
        return (
          first.control === modifiers.control &&
          first.alt === modifiers.alt &&
          first.shift === modifiers.shift &&
          first.meta === modifiers.meta
        );
      })
      .sort((a, b) => {
        if (b.usage !== a.usage) return b.usage - a.usage;
        if (a.tokens.length !== b.tokens.length) return a.tokens.length - b.tokens.length;
        return a.order - b.order;
      })
      .map((bind) => ({
        id: bind.id,
        displayKey: formatKeyBindSequenceToString(bind.key),
        title: bind.title,
      }));
  }

  private getPersistentItems(): HintItem[] {
    return this.activeBinds
      .filter((bind) => {
        if (bind.isContinuous || bind.tokens.length <= 1) return false;
        const first = bind.firstModifiers;
        return !first.control && !first.alt && !first.shift && !first.meta;
      })
      .sort((a, b) => {
        if (b.usage !== a.usage) return b.usage - a.usage;
        if (a.tokens.length !== b.tokens.length) return a.tokens.length - b.tokens.length;
        return a.order - b.order;
      })
      .map((bind) => ({
        id: bind.id,
        displayKey: formatKeyBindSequenceToString(bind.key),
        title: bind.title,
      }));
  }

  private getPrefixItems(events: readonly (KeyboardEvent | MouseEvent | WheelEvent)[]): HintItem[] {
    const candidates: PrefixHintCandidate[] = [];

    for (const bind of this.activeBinds) {
      if (bind.isContinuous) continue;
      const maxLength = Math.min(events.length, bind.tokens.length - 1);
      let matchedLength = 0;
      for (let length = maxLength; length >= 1; length--) {
        const eventStart = events.length - length;
        let matched = true;
        for (let i = 0; i < length; i++) {
          if (!matchSingleEmacsKey(bind.tokens[i], events[eventStart + i])) {
            matched = false;
            break;
          }
        }
        if (matched) {
          matchedLength = length;
          break;
        }
      }
      if (matchedLength === 0) continue;

      const remainingTokens = bind.tokens.slice(matchedLength);
      if (remainingTokens.length === 0) continue;

      candidates.push({
        item: {
          id: bind.id,
          displayKey: formatKeyBindSequenceToString(remainingTokens.join(" ")),
          title: bind.title,
        },
        usage: bind.usage,
        order: bind.order,
        remainingLength: remainingTokens.length,
      });
    }

    return candidates
      .sort((a, b) => {
        if (b.usage !== a.usage) return b.usage - a.usage;
        if (a.remainingLength !== b.remainingLength) return a.remainingLength - b.remainingLength;
        return a.order - b.order;
      })
      .map((candidate) => candidate.item);
  }

  private resetModifierPaging() {
    this.currentPage = 0;
    this.currentModifierCombo = "";
    this.lastModifierCombo = "";
    this.hasModifierReleased = false;
    this.pendingPageAdvance = false;
  }

  /**
   * 更新提示状态
   * 在主渲染循环中调用
   */
  update() {
    const inputState = KeyBindsUI.getKeyBindHintInputState();
    const inputRevision = KeyBindsUI.getKeyBindHintStateRevision();
    const modifiers = this.getPressedModifiers();
    const modifierSnapshot = this.getModifierSnapshot(modifiers);

    const forceRefresh = inputRevision !== this.lastInputRevision || modifierSnapshot !== this.lastModifierSnapshot;
    this.refreshActiveBinds(forceRefresh);
    this.lastInputRevision = inputRevision;
    this.lastModifierSnapshot = modifierSnapshot;

    if (inputState.kind === "prefix") {
      this.resetModifierPaging();
      this.items = this.getPrefixItems(inputState.events);
      this.hintMode = this.items.length > 0 ? "prefix" : "none";
      return;
    }

    if (inputState.kind === "unmatched") {
      this.resetModifierPaging();
      this.items = [];
      this.hintMode = "none";
      return;
    }

    if (!this.isOnlyModifiersPressed()) {
      if (this.lastModifierCombo) {
        this.lastModifierCombo = "";
        this.hasModifierReleased = true;
      }
      this.items = [];
      this.hintMode = "none";
      return;
    }

    const modifierCombo = modifierSnapshot;
    if (modifierCombo) {
      if (modifierCombo !== this.lastModifierCombo) {
        if (modifierCombo === this.currentModifierCombo && this.hasModifierReleased) {
          this.pendingPageAdvance = true;
        } else if (modifierCombo !== this.currentModifierCombo) {
          this.currentPage = 0;
          this.currentModifierCombo = modifierCombo;
        }
        this.hasModifierReleased = false;
        this.lastModifierCombo = modifierCombo;
      }

      this.items = this.getModifierItems(modifiers);
      if (this.pendingPageAdvance) {
        const totalPages = Math.max(1, Math.ceil(this.items.length / this.ITEMS_PER_PAGE));
        this.currentPage = (this.currentPage + 1) % totalPages;
        this.pendingPageAdvance = false;
      }
      this.hintMode = this.items.length > 0 ? "modifier" : "none";
      return;
    }

    if (this.lastModifierCombo) {
      this.lastModifierCombo = "";
      this.hasModifierReleased = true;
    }
    this.pendingPageAdvance = false;

    if (!this.hasSelectionContext()) {
      this.items = [];
      this.hintMode = "none";
      return;
    }

    this.items = this.getPersistentItems();
    this.hintMode = this.items.length > 0 ? "persistent" : "none";
  }

  /**
   * 渲染快捷键提示
   */
  render() {
    if (!Settings.showKeyBindHint || this.hintMode === "none" || this.items.length === 0) {
      return;
    }

    const totalPages = Math.ceil(this.items.length / this.ITEMS_PER_PAGE);
    const actualPage = this.hintMode === "modifier" ? Math.min(this.currentPage, totalPages - 1) : 0;

    const startIndex = actualPage * this.ITEMS_PER_PAGE;
    const endIndex = Math.min(startIndex + this.ITEMS_PER_PAGE, this.items.length);
    const pageItems = this.items.slice(startIndex, endIndex);

    const scale = Settings.uiScalePercent / 100;

    const margin = 10 * scale;
    const lineHeight = 28 * scale;
    const startY = this.project.renderer.h - 140 * scale - pageItems.length * lineHeight;

    for (let i = 0; i < pageItems.length; i++) {
      const item = pageItems[i];
      const y = startY + i * lineHeight;

      let currentX = margin;

      const keyFontSize = scaledFontSize(16);
      this.project.textRenderer.renderText(
        item.displayKey,
        new Vector(currentX, y),
        keyFontSize,
        this.project.stageStyleManager.currentStyle.effects.flash,
      );
      currentX += getTextSize(item.displayKey, keyFontSize).x;

      const titleFontSize = scaledFontSize(12);
      this.project.textRenderer.renderText(
        item.title,
        new Vector(currentX + 15 * scale, y + 2 * scale),
        titleFontSize,
        this.project.stageStyleManager.currentStyle.DetailsDebugText,
      );
    }

    if (this.hintMode === "modifier" && totalPages > 1) {
      const pageIndicator = `${actualPage + 1}/${totalPages}`;
      this.project.textRenderer.renderText(
        pageIndicator,
        new Vector(margin, startY - 20 * scale),
        scaledFontSize(12),
        this.project.stageStyleManager.currentStyle.DetailsDebugText,
      );
    }
  }
}
