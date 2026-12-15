/**
 * A Gambol modal dialog: a native `<dialog class="gambol-dialog">` opened
 * with `showModal()` when it mounts, so it traps focus, makes the page
 * inert and becomes a bottom sheet on a phone. Render it only while the
 * dialog should be open; unmounting closes it, which returns focus to the
 * control that opened it.
 *
 * Escape (the native `cancel` event) and a click on the backdrop call
 * `onDismiss` instead of closing the dialog directly, so the owner's state
 * stays the single source of truth (and can refuse while a request runs).
 *
 * Author: John Grimes
 */
import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";

/** Props of {@link ModalDialog}. */
export interface ModalDialogProps {
  /** Id of the element (the dialog title) that names the dialog. */
  labelledBy: string;
  /** "alertdialog" for a confirmation: narrower, no close button. */
  role?: "alertdialog";
  /** Asks the owner to close the dialog (Escape or a backdrop click). */
  onDismiss: () => void;
  /** The dialog's parts: header, body and footer. */
  children: ReactNode;
}

/**
 * A native modal dialog styled by Gambol.
 *
 * @param props - see {@link ModalDialogProps}
 * @returns the dialog element
 */
export function ModalDialog({
  labelledBy,
  role,
  onDismiss,
  children,
}: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);

  // Layout effect: its cleanup runs before React removes the element, so
  // close() can still restore focus to the opener.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="gambol-dialog"
      role={role}
      aria-labelledby={labelledBy}
      onCancel={(event) => {
        event.preventDefault();
        onDismiss();
      }}
      onClick={(event) => {
        // Only the backdrop: clicks inside land on the dialog's parts.
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      <span className="gambol-sheet-handle"></span>
      {children}
    </dialog>
  );
}
