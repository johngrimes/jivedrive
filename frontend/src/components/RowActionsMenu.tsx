/**
 * Per-row actions menu: one "⋯" trigger that discloses a row's actions
 * (file and folder actions, or admin user actions) so rows stay
 * uncluttered at every width. A Gambol popover menu (`gambol-anchor` +
 * `gambol-popover` + `gambol-menu`), which becomes a bottom sheet on a
 * phone, following the Gambol menu behaviour contract: opening moves
 * focus to the first item; Up and Down move between items (wrapping),
 * Home and End jump, a typed letter jumps to the next item starting
 * with it; Escape closes and returns focus to the trigger; Tab closes
 * from the trigger; a press or focus move outside closes it.
 *
 * Author: John Grimes
 */
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Icon } from "./icons";

/** One entry in a {@link RowActionsMenu}. */
export interface RowAction {
  /** Visible label, also the item's accessible name. */
  label: string;
  /** Decorative icon shown before the label. */
  icon: ReactNode;
  /** Runs when the item is chosen; the menu closes first. */
  onSelect: () => void;
  /** Prevents choosing the item while another operation is in flight. */
  disabled?: boolean;
  /** Draws the item in the danger colour (a destructive action). */
  danger?: boolean;
}

/** Props for {@link RowActionsMenu}. */
export interface RowActionsMenuProps {
  /** The row's name; names the trigger and the menu. */
  name: string;
  /** The row's actions, in display order. */
  actions: RowAction[];
}

/** Which item to focus when the menu opens. */
type OpenFocus = "first" | "last";

/**
 * Render a row's actions behind a single "⋯" trigger. Items render only
 * while open. Renders nothing when the row has no actions.
 *
 * @param props - component props
 * @param props.name - the row's file or folder name
 * @param props.actions - the row's actions, in display order
 * @returns the trigger and (when open) its menu, or null
 */
export function RowActionsMenu({ name, actions }: RowActionsMenuProps) {
  /** The item to focus once open, or null while closed. */
  const [open, setOpen] = useState<OpenFocus | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const items =
      menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    items?.[open === "first" ? 0 : items.length - 1]?.focus();
    // A menu opened near the bottom of the screen drops below the fold;
    // bring it fully on screen rather than leave items unreachable.
    menu.current?.scrollIntoView({ block: "nearest" });
    const closeOnOutsidePress = (event: PointerEvent): void => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(null);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () =>
      document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [open]);

  if (actions.length === 0) return null;

  /**
   * Close the menu and put focus back on its trigger.
   */
  function closeToTrigger(): void {
    trigger.current?.focus();
    setOpen(null);
  }

  /**
   * Keyboard handling for the trigger and the open menu, per the Gambol
   * menu contract.
   *
   * @param event - the keydown event
   */
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (!open) {
      if (event.target !== trigger.current) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setOpen(event.key === "ArrowDown" ? "first" : "last");
      }
      return;
    }
    if (event.key === "Escape") {
      closeToTrigger();
      return;
    }
    // Tab leaves from the trigger, so focus continues past the row's menu.
    if (event.key === "Tab") {
      closeToTrigger();
      return;
    }
    const items = Array.from(
      menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (event.key === "ArrowDown") next = (current + 1) % items.length;
    else if (event.key === "ArrowUp")
      next = (current - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key.length === 1 && /\S/.test(event.key)) {
      const letter = event.key.toLowerCase();
      for (let step = 1; step <= items.length; step += 1) {
        const index = (current + step) % items.length;
        const label = items[index]?.textContent?.trim().toLowerCase() ?? "";
        if (label.startsWith(letter)) {
          next = index;
          break;
        }
      }
    }
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  }

  const label = `Actions for ${name}`;
  return (
    <div
      ref={wrapper}
      className="gambol-anchor"
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        // Only a focus move to a known element outside closes the menu:
        // a null target is a press on a non-focusable spot (handled by
        // the pointerdown listener), and some browsers report null while
        // a click on an item is still in progress.
        const next = event.relatedTarget;
        if (next && !wrapper.current?.contains(next)) setOpen(null);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="gambol-btn gambol-btn-quiet gambol-btn-icon"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open !== null}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((wasOpen) => (wasOpen ? null : "first"))}
      >
        <Icon name="ellipsis" />
      </button>
      {open && (
        <div className="gambol-popover gambol-popover-end">
          <span className="gambol-sheet-handle"></span>
          <ul
            ref={menu}
            id={menuId}
            className="gambol-menu"
            role="menu"
            aria-label={label}
          >
            {actions.map((action) => (
              <li key={action.label} role="none">
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={action.disabled}
                  className={
                    action.danger
                      ? "gambol-menu-item gambol-menu-item-danger"
                      : "gambol-menu-item"
                  }
                  onClick={() => {
                    closeToTrigger();
                    action.onSelect();
                  }}
                >
                  {action.icon}
                  <span>{action.label}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
