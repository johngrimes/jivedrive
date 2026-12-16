/**
 * The file-row action set shared by the folder listing and search
 * results, so both views offer the same items in the same order.
 *
 * Author: John Grimes
 */
import type { RowAction } from "./RowActionsMenu";
import { Icon } from "./icons";
import type { IconName } from "./icons";

/** Handlers for one file row; an omitted handler omits its item. */
export interface FileRowHandlers {
  onDownload?: () => void;
  onShare?: () => void;
  onMove?: () => void;
  onDelete?: () => void;
}

/**
 * Build a file row's menu actions: Download, Share, Move, Delete, each
 * present only when its handler is given. Delete is drawn as a
 * destructive item.
 *
 * @param handlers - the row's bound action handlers
 * @returns the actions, in display order
 */
export function fileRowActions(handlers: FileRowHandlers): RowAction[] {
  const all: [string, IconName, (() => void) | undefined][] = [
    ["Download", "download", handlers.onDownload],
    ["Share", "share-2", handlers.onShare],
    ["Move", "folder-input", handlers.onMove],
    ["Delete", "trash-2", handlers.onDelete],
  ];
  return all.flatMap(([label, icon, onSelect]) =>
    onSelect
      ? [
          {
            label,
            icon: <Icon name={icon} />,
            onSelect,
            danger: label === "Delete",
          },
        ]
      : [],
  );
}
