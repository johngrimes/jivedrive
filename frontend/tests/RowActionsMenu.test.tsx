import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { RowActionsMenu } from "../src/components/RowActionsMenu";
import type { RowAction } from "../src/components/RowActionsMenu";

/**
 * Render a RowActionsMenu for "plan.txt" alongside an outside button.
 *
 * @param actions - the menu's actions
 * @returns the container holding the menu and the outside button
 */
function renderMenu(actions: RowAction[]): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  act(() => {
    createRoot(container).render(
      <>
        <RowActionsMenu name="plan.txt" actions={actions} />
        <button type="button">Outside</button>
      </>,
    );
  });
  return container;
}

/** The menu's trigger button. */
function trigger(container: HTMLElement): HTMLButtonElement {
  return container.querySelector(
    'button[aria-label="Actions for plan.txt"]',
  ) as HTMLButtonElement;
}

/** The labels of the currently rendered menu items. */
function itemLabels(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll(
      'ul[role="menu"][aria-label="Actions for plan.txt"] [role="menuitem"]',
    ),
  ).map((item) => item.textContent ?? "");
}

/** Find a rendered menu item by its label. */
function item(container: HTMLElement, label: string): HTMLButtonElement {
  return Array.from(
    container.querySelectorAll(
      'ul[role="menu"][aria-label="Actions for plan.txt"] [role="menuitem"]',
    ),
  ).find((button) => button.textContent === label) as HTMLButtonElement;
}

/** Two actions with spy handlers. */
function spyActions(): { actions: RowAction[]; download: () => void } {
  const download = vi.fn();
  return {
    download,
    actions: [
      { label: "Download", icon: null, onSelect: download },
      { label: "Delete", icon: null, onSelect: vi.fn() },
    ],
  };
}

/** Four actions, for keyboard navigation through the menu. */
function fourActions(): RowAction[] {
  return ["Download", "Share", "Move", "Delete"].map((label) => ({
    label,
    icon: null,
    onSelect: vi.fn(),
  }));
}

/**
 * Press a key on the currently focused element, as a browser would.
 *
 * @param key - the key name, e.g. "ArrowDown"
 * @param options - extra keyboard event options, e.g. shiftKey
 * @returns whether the event's default action was prevented
 */
function press(key: string, options: KeyboardEventInit = {}): boolean {
  const target = document.activeElement ?? document.body;
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("RowActionsMenu", () => {
  it("starts collapsed with no items, and opens to show every action in order", () => {
    const container = renderMenu(spyActions().actions);

    expect(trigger(container).getAttribute("aria-expanded")).toBe("false");
    expect(itemLabels(container)).toEqual([]);

    act(() => trigger(container).click());

    expect(trigger(container).getAttribute("aria-expanded")).toBe("true");
    expect(itemLabels(container)).toEqual(["Download", "Delete"]);
  });

  it("toggles closed when the trigger is clicked again", () => {
    const container = renderMenu(spyActions().actions);

    act(() => trigger(container).click());
    act(() => trigger(container).click());

    expect(trigger(container).getAttribute("aria-expanded")).toBe("false");
    expect(itemLabels(container)).toEqual([]);
  });

  it("runs the chosen action and closes", () => {
    const { actions, download } = spyActions();
    const container = renderMenu(actions);

    act(() => trigger(container).click());
    act(() => item(container, "Download").click());

    expect(download).toHaveBeenCalledTimes(1);
    expect(itemLabels(container)).toEqual([]);
  });

  it("closes on Escape and returns focus to the trigger", () => {
    const container = renderMenu(spyActions().actions);

    act(() => trigger(container).click());
    item(container, "Download").focus();
    act(() => {
      item(container, "Download").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    expect(itemLabels(container)).toEqual([]);
    expect(document.activeElement).toBe(trigger(container));
  });

  it("closes on a pointer press outside the menu", () => {
    const container = renderMenu(spyActions().actions);
    const outside = container.querySelector(
      "button:not([aria-label])",
    ) as HTMLButtonElement;

    act(() => trigger(container).click());
    act(() => {
      outside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });

    expect(itemLabels(container)).toEqual([]);
  });

  it("stays open on a pointer press inside the menu", () => {
    const container = renderMenu(spyActions().actions);

    act(() => trigger(container).click());
    act(() => {
      item(container, "Delete").dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true }),
      );
    });

    expect(itemLabels(container)).toEqual(["Download", "Delete"]);
  });

  it("closes when keyboard focus leaves the menu", () => {
    const container = renderMenu(spyActions().actions);
    const outside = container.querySelector(
      "button:not([aria-label])",
    ) as HTMLButtonElement;

    act(() => trigger(container).click());
    item(container, "Delete").focus();
    act(() => outside.focus());

    expect(itemLabels(container)).toEqual([]);
  });

  it("opens as an ARIA menu with focus on its first item", () => {
    const container = renderMenu(spyActions().actions);

    act(() => trigger(container).click());

    expect(trigger(container).getAttribute("aria-haspopup")).toBe("menu");
    expect(document.activeElement).toBe(item(container, "Download"));
  });

  it("moves focus through the items with the arrow keys, wrapping at the ends", () => {
    const container = renderMenu(fourActions());
    act(() => trigger(container).click());

    expect(press("ArrowDown")).toBe(true);
    expect(document.activeElement).toBe(item(container, "Share"));
    press("ArrowDown");
    press("ArrowDown");
    expect(document.activeElement).toBe(item(container, "Delete"));
    press("ArrowDown");
    expect(document.activeElement).toBe(item(container, "Download"));
    press("ArrowUp");
    expect(document.activeElement).toBe(item(container, "Delete"));
  });

  it("jumps to the first and last items with Home and End", () => {
    const container = renderMenu(fourActions());
    act(() => trigger(container).click());

    press("End");
    expect(document.activeElement).toBe(item(container, "Delete"));
    press("Home");
    expect(document.activeElement).toBe(item(container, "Download"));
  });

  it("jumps to the next item starting with a typed letter", () => {
    const container = renderMenu(fourActions());
    act(() => trigger(container).click());

    press("m");
    expect(document.activeElement).toBe(item(container, "Move"));
    press("D");
    expect(document.activeElement).toBe(item(container, "Delete"));
    press("d");
    expect(document.activeElement).toBe(item(container, "Download"));
  });

  it("closes on Tab, leaving focus on the trigger so Tab continues from it", () => {
    const container = renderMenu(spyActions().actions);
    act(() => trigger(container).click());

    expect(press("Tab")).toBe(false);

    expect(itemLabels(container)).toEqual([]);
    expect(document.activeElement).toBe(trigger(container));
  });

  it("opens from the keyboard with ArrowDown on the trigger", () => {
    const container = renderMenu(fourActions());
    trigger(container).focus();

    press("ArrowDown");

    expect(trigger(container).getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(item(container, "Download"));
  });

  it("opens from the keyboard with ArrowUp on the trigger, focusing the last item", () => {
    const container = renderMenu(fourActions());
    trigger(container).focus();

    press("ArrowUp");

    expect(document.activeElement).toBe(item(container, "Delete"));
  });

  it("renders a disabled action disabled and does not run it", () => {
    const onSelect = vi.fn();
    const container = renderMenu([
      { label: "Download", icon: null, onSelect: vi.fn() },
      { label: "Delete", icon: null, onSelect, disabled: true },
    ]);

    act(() => trigger(container).click());
    expect(item(container, "Delete").disabled).toBe(true);
    act(() => item(container, "Delete").click());

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("renders nothing when there are no actions", () => {
    const container = renderMenu([]);

    expect(trigger(container)).toBeNull();
  });
});
