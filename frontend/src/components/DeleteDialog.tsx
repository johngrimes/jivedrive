/**
 * Delete confirmation dialog (T048, User Story 5): shows the file name, a
 * clear warning that deletion is permanent and cannot be undone, and
 * Cancel/Delete actions. Cancelling closes the dialog without any request;
 * confirming sends the DELETE request and reports the outcome. While the
 * request is in flight the buttons are disabled and a pending state is
 * shown (constitution V: visibility of system status).
 *
 * A Gambol confirmation: a native `gambol-dialog` with
 * `role="alertdialog"` (no close button, a `gambol-btn-danger` Delete),
 * which becomes a bottom sheet on a phone. Escape and the backdrop cancel.
 *
 * Author: John Grimes
 */
import { useLayoutEffect, useRef, useState } from "react";
import { deleteFile } from "../api/client";
import type { ApiClientError, FileEntry, Space } from "../api/client";
import { Icon } from "./icons";
import { ModalDialog } from "./ModalDialog";

/** Props for {@link DeleteDialog}. */
export interface DeleteDialogProps {
  /** The file being deleted. */
  file: FileEntry;
  /**
   * The space the file lives in: `own` or `shared:<shareId>`. The file
   * key is mount-relative in a shared space (R2); the server composes the
   * sharer's full key. Defaults to the caller's own space.
   */
  space?: Space;
  /** Called after a successful delete so the listing can refresh. */
  onDeleted: () => void;
  /** Close the dialog without further action. */
  onClose: () => void;
}

/**
 * Delete confirmation dialog.
 *
 * @param props - the file, the space it lives in, plus callbacks
 * @returns the delete dialog element
 */
export function DeleteDialog({
  file,
  space = "own",
  onDeleted,
  onClose,
}: DeleteDialogProps) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  // Focus starts on Cancel, the least destructive action, once the dialog
  // has opened (ModalDialog's layout effect calls showModal first).
  useLayoutEffect(() => {
    cancelButton.current?.focus();
  }, []);

  /**
   * Confirm the delete: send the DELETE request, then report the outcome.
   * On success the parent refreshes the listing (removing the row) and
   * closes the dialog; on failure a clear error is shown and the listing
   * stays unchanged.
   */
  async function handleDelete(): Promise<void> {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteFile(file.key, space);
      onDeleted();
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? `Could not delete "${file.name}".`);
      setDeleting(false);
    }
  }

  /** Cancel unless the delete is in flight. */
  function close(): void {
    if (!deleting) onClose();
  }

  return (
    <ModalDialog
      labelledBy="delete-dialog-title"
      role="alertdialog"
      onDismiss={close}
    >
      <div className="gambol-dialog-header">
        <h2
          id="delete-dialog-title"
          className="gambol-dialog-title jivedrive-break"
        >
          Delete {file.name}?
        </h2>
      </div>
      <div className="gambol-dialog-body">
        <p className="jivedrive-break">
          "{file.name}" will be permanently deleted from your space. This cannot
          be undone.
        </p>
        <div
          className={error ? "gambol-alert gambol-alert-danger" : undefined}
          role="alert"
        >
          {error && (
            <>
              <Icon name="circle-alert" />
              <div className="gambol-alert-body jivedrive-break">{error}</div>
            </>
          )}
        </div>
      </div>
      <div className="gambol-dialog-footer">
        <button
          ref={cancelButton}
          className="gambol-btn"
          type="button"
          onClick={close}
          disabled={deleting}
        >
          <Icon name="x" />
          Cancel
        </button>
        <button
          className="gambol-btn gambol-btn-danger"
          type="button"
          onClick={() => void handleDelete()}
          disabled={deleting}
          aria-busy={deleting || undefined}
        >
          <Icon name="trash-2" />
          {deleting ? "Deleting…" : "Delete"}
        </button>
      </div>
    </ModalDialog>
  );
}
