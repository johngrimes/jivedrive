/**
 * New-folder control for the file browser toolbar (issue #11): a "New
 * folder" button opening a Gambol modal dialog (ModalDialog, as
 * DeleteDialog) with a name field. Creating sends one
 * request; while it is in flight the dialog shows a pending state, a
 * failure (e.g. the name is taken) is shown inside the dialog with the
 * name kept for correction, and success closes the dialog, reports the
 * created folder and asks the parent to refresh the listing
 * (constitution V: visibility of system status).
 *
 * The server trims the name and validates it; the control only requires
 * a non-blank name before enabling Create.
 *
 * The control renders as a fragment so its parts join the toolbar's
 * wrapping row: the button sits beside the other toolbar actions and the
 * success message (`jivedrive-toolbar-feedback`) takes a full-width line
 * below them instead of wedging between buttons on a narrow viewport.
 *
 * Author: John Grimes
 */
import { useId, useState } from "react";
import type { FormEvent } from "react";
import { createFolder } from "../api/client";
import type { ApiClientError, Space } from "../api/client";
import { Icon } from "./icons";
import { ModalDialog } from "./ModalDialog";

/** Props for {@link NewFolderControl}. */
export interface NewFolderControlProps {
  /** Parent folder relative to the space root ("" for the root). */
  folder: string;
  /**
   * The space to create in: `own` or `shared:<shareId>`. The server
   * composes the parent folder against the space's scope. Defaults to
   * the caller's own space.
   */
  space?: Space;
  /** Called after a successful create so the listing can refresh. */
  onCreated: () => void;
  /** Called when the session has expired (re-prompts sign-in). */
  onSessionExpired?: () => void;
}

/** The control's state machine. */
type NewFolderState =
  | { kind: "idle" }
  | { kind: "open"; name: string; pending: boolean; error: string | null }
  | { kind: "created"; name: string };

/**
 * New-folder control: toolbar button, name dialog, and success feedback.
 *
 * @param props - parent folder, space, refresh callback and optional
 *   session-expiry hook
 * @returns the new-folder control element
 */
export function NewFolderControl({
  folder,
  space = "own",
  onCreated,
  onSessionExpired,
}: NewFolderControlProps) {
  const [state, setState] = useState<NewFolderState>({ kind: "idle" });
  const formId = useId();
  const inputId = useId();

  /**
   * Submit the dialog: create the folder, then close and report success,
   * or keep the dialog open with the server's error.
   *
   * @param event - the form submit event
   */
  async function handleSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (state.kind !== "open" || state.pending || state.name.trim() === "") {
      return;
    }
    const { name } = state;
    setState({ kind: "open", name, pending: true, error: null });
    try {
      const created = await createFolder(folder, name, space);
      setState({ kind: "created", name: created.name });
      onCreated();
    } catch (err) {
      const apiError = err as ApiClientError;
      if (apiError.status === 401) onSessionExpired?.();
      setState({
        kind: "open",
        name,
        pending: false,
        error:
          apiError.status === 401
            ? "Your session has expired. Please sign in again."
            : apiError.message || "Could not create the folder.",
      });
    }
  }

  const pending = state.kind === "open" && state.pending;
  const close = () => {
    if (!pending) setState({ kind: "idle" });
  };

  return (
    <>
      <button
        className="gambol-btn"
        type="button"
        onClick={() =>
          setState({ kind: "open", name: "", pending: false, error: null })
        }
      >
        <Icon name="folder-plus" />
        New folder
      </button>

      {state.kind === "created" && (
        <div
          className="gambol-alert gambol-alert-success jivedrive-toolbar-feedback"
          role="status"
        >
          <Icon name="circle-check" />
          <div className="gambol-alert-body">Created folder "{state.name}"</div>
        </div>
      )}

      {state.kind === "open" && (
        <ModalDialog labelledBy="new-folder-title" onDismiss={close}>
          <div className="gambol-dialog-header">
            <h2 className="gambol-dialog-title" id="new-folder-title">
              New folder
            </h2>
          </div>
          <div className="gambol-dialog-body">
            <form
              id={formId}
              className="gambol-stack"
              onSubmit={(event) => void handleSubmit(event)}
            >
              <div className="gambol-field">
                <label className="gambol-label" htmlFor={inputId}>
                  Folder name
                </label>
                <input
                  className="gambol-input"
                  id={inputId}
                  type="text"
                  autoFocus
                  value={state.name}
                  disabled={state.pending}
                  aria-invalid={state.error !== null}
                  onChange={(event) =>
                    setState({ ...state, name: event.target.value })
                  }
                />
              </div>
              {state.error && (
                <div className="gambol-alert gambol-alert-danger" role="alert">
                  <Icon name="circle-alert" />
                  <div className="gambol-alert-body">{state.error}</div>
                </div>
              )}
            </form>
          </div>
          <div className="gambol-dialog-footer">
            <button
              className="gambol-btn"
              type="button"
              onClick={close}
              disabled={state.pending}
            >
              Cancel
            </button>
            <button
              className="gambol-btn gambol-btn-primary"
              type="submit"
              form={formId}
              disabled={state.pending || state.name.trim() === ""}
            >
              <Icon name="folder-plus" />
              {state.pending ? "Creating…" : "Create"}
            </button>
          </div>
        </ModalDialog>
      )}
    </>
  );
}
