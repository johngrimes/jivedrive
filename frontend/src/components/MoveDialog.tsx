/**
 * Move dialog (issue #14): a modal folder browser for moving one file to
 * another folder of the same space. It opens at the file's current
 * folder, shows a breadcrumb of the destination and its subfolders, and
 * moves on "Move here". Destinations are existing folders (plus the
 * space root) only; "Move here" is disabled while the destination is the
 * file's own folder. A refused move (e.g. a name collision) is shown in
 * the dialog, which stays open (constitution V).
 *
 * A Gambol dialog (native `gambol-dialog`, a bottom sheet on a phone):
 * the destination is a `gambol-breadcrumbs` trail whose last crumb is the
 * current location, and the subfolders are `gambol-list` rows. Long
 * folder names truncate instead of widening the dialog. Escape, the
 * backdrop and the close button cancel, except while a move runs.
 *
 * Author: John Grimes
 */
import { useEffect, useState } from "react";
import { listFiles, moveFile } from "../api/client";
import type { ApiClientError, FileEntry, Space } from "../api/client";
import { Icon } from "./icons";
import { ModalDialog } from "./ModalDialog";

/** Props for {@link MoveDialog}. */
export interface MoveDialogProps {
  /** The file being moved. */
  file: FileEntry;
  /**
   * The space the file lives in: `own` or `shared:<shareId>`. Moves stay
   * within this space. Defaults to the caller's own space.
   */
  space?: Space;
  /**
   * The file's current folder relative to the space root ("" for the
   * root). The picker starts here.
   */
  folder: string;
  /** Label of the space root crumb ("Home", or the shared mount's name). */
  rootLabel: string;
  /**
   * Called after a successful move with the destination folder relative
   * to the space root ("" for the root, otherwise with a trailing slash).
   */
  onMoved: (folder: string) => void;
  /** Close the dialog without further action. */
  onClose: () => void;
}

/**
 * What the folder list is showing. Done and error states are tagged with
 * the folder and retry key they belong to, so navigating or retrying
 * renders as loading without a setState call inside the effect.
 */
type FolderState =
  | { status: "loading" }
  | {
      status: "done";
      folder: string;
      retry: number;
      folders: string[];
      nextCursor: string | null;
    }
  | { status: "error"; folder: string; retry: number; message: string };

/**
 * Normalise a folder path to the listing form: "" for the root, else
 * exactly one trailing slash.
 *
 * @param folder - a folder path, with or without a trailing slash
 * @returns the normalised folder
 */
function normaliseFolder(folder: string): string {
  const trimmed = folder.replace(/\/+$/, "");
  return trimmed === "" ? "" : `${trimmed}/`;
}

/**
 * Extract a readable message from an unknown error.
 *
 * @param err - the caught error
 * @param fallback - message used when the error carries none
 * @returns the message to show
 */
function messageOf(err: unknown, fallback: string): string {
  return (err as ApiClientError | undefined)?.message || fallback;
}

/**
 * Modal folder picker that moves a file within its space.
 *
 * @param props - the file, its space and folder, plus callbacks
 * @returns the move dialog element
 */
export function MoveDialog({
  file,
  space = "own",
  folder,
  rootLabel,
  onMoved,
  onClose,
}: MoveDialogProps) {
  const sourceFolder = normaliseFolder(folder);
  const [destination, setDestination] = useState(sourceFolder);
  const [retryKey, setRetryKey] = useState(0);
  const [fetched, setFetched] = useState<FolderState>({ status: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The list shows loading while the fetched page belongs to an older
  // destination or retry than the one currently requested.
  const state =
    fetched.status !== "loading" &&
    (fetched.folder !== destination || fetched.retry !== retryKey)
      ? ({ status: "loading" } as const)
      : fetched;

  useEffect(() => {
    let cancelled = false;
    listFiles(destination, space)
      .then((page) => {
        if (cancelled) return;
        setFetched({
          status: "done",
          folder: destination,
          retry: retryKey,
          folders: page.folders,
          nextCursor: page.nextCursor,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFetched({
          status: "error",
          folder: destination,
          retry: retryKey,
          message: messageOf(err, "Could not load folders."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [destination, space, retryKey]);

  /**
   * Show another folder's subfolders as the destination.
   *
   * @param next - the folder relative to the space root ("" for the root)
   */
  function browse(next: string): void {
    setError(null);
    setDestination(next);
  }

  /**
   * Append the next page of subfolders of the current destination. A
   * failure turns the list into its error state, whose Retry reloads it.
   * A page or failure that lands after the user navigated elsewhere (or
   * retried) is dropped, so it never clobbers the newer listing.
   */
  async function loadMore(): Promise<void> {
    if (state.status !== "done" || !state.nextCursor || loadingMore) return;
    const { folder: pageFolder, retry, nextCursor } = state;
    const isSamePage = (prev: FolderState): boolean =>
      prev.status === "done" &&
      prev.folder === pageFolder &&
      prev.retry === retry &&
      prev.nextCursor === nextCursor;
    setLoadingMore(true);
    try {
      const page = await listFiles(pageFolder, space, nextCursor);
      setFetched((prev) =>
        prev.status === "done" && isSamePage(prev)
          ? {
              ...prev,
              folders: [...prev.folders, ...page.folders],
              nextCursor: page.nextCursor,
            }
          : prev,
      );
    } catch (err) {
      setFetched((prev) =>
        isSamePage(prev)
          ? {
              status: "error",
              folder: pageFolder,
              retry,
              message: messageOf(err, "Could not load folders."),
            }
          : prev,
      );
    } finally {
      setLoadingMore(false);
    }
  }

  /**
   * Confirm the move into the current destination. On success the parent
   * closes the dialog and refreshes; on failure the server's error is
   * shown and the dialog stays open.
   */
  async function handleMove(): Promise<void> {
    if (moving || destination === sourceFolder) return;
    setMoving(true);
    setError(null);
    try {
      await moveFile(file.key, destination, space);
      onMoved(destination);
    } catch (err) {
      setError(messageOf(err, `Could not move "${file.name}".`));
      setMoving(false);
    }
  }

  /** Close unless a move is in flight. */
  function close(): void {
    if (!moving) onClose();
  }

  const segments = destination.split("/").filter((segment) => segment !== "");
  const crumbButtonClass = "gambol-btn gambol-btn-quiet gambol-btn-sm";
  const rootContent = (
    <>
      {space === "own" && <Icon name="house" />}
      {rootLabel}
    </>
  );

  return (
    <ModalDialog labelledBy="move-dialog-title" onDismiss={close}>
      <div className="gambol-dialog-header">
        <h2
          id="move-dialog-title"
          className="gambol-dialog-title jivedrive-break"
        >
          Move {file.name}
        </h2>
        <button
          className="gambol-btn gambol-btn-quiet gambol-btn-icon"
          type="button"
          aria-label="Close"
          onClick={close}
          disabled={moving}
        >
          <Icon name="x" />
        </button>
      </div>
      <div className="gambol-dialog-body">
        <p className="gambol-muted">Choose a destination folder.</p>

        <nav
          className="gambol-breadcrumbs jivedrive-move-crumbs"
          aria-label="Destination folder"
        >
          <ol>
            <li>
              {segments.length === 0 ? (
                <span aria-current="location">{rootContent}</span>
              ) : (
                <button
                  type="button"
                  className={crumbButtonClass}
                  onClick={() => browse("")}
                  disabled={moving}
                >
                  {rootContent}
                </button>
              )}
            </li>
            {segments.map((segment, index) => {
              const target = segments.slice(0, index + 1).join("/") + "/";
              return (
                <li key={target}>
                  {index === segments.length - 1 ? (
                    <span aria-current="location">{segment}</span>
                  ) : (
                    <button
                      type="button"
                      className={crumbButtonClass}
                      onClick={() => browse(target)}
                      disabled={moving}
                    >
                      {segment}
                    </button>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        {state.status === "loading" && (
          <div className="gambol-row gambol-muted" role="status">
            <span className="gambol-spinner" aria-hidden="true"></span>
            Loading folders…
          </div>
        )}

        {state.status === "error" && (
          <div className="gambol-alert gambol-alert-danger" role="alert">
            <Icon name="circle-alert" />
            <div className="gambol-alert-body">
              {state.message}
              <div className="gambol-alert-actions">
                <button
                  className="gambol-btn gambol-btn-sm"
                  type="button"
                  onClick={() => setRetryKey((key) => key + 1)}
                >
                  <Icon name="refresh-cw" />
                  Retry
                </button>
              </div>
            </div>
          </div>
        )}

        {state.status === "done" &&
          state.folders.length === 0 &&
          !state.nextCursor && (
            <p className="gambol-muted">No subfolders here.</p>
          )}

        {state.status === "done" && state.folders.length > 0 && (
          <ul
            className="gambol-list jivedrive-dialog-list"
            aria-label="Folders"
          >
            {state.folders.map((name) => (
              <li className="gambol-list-item gambol-list-item-link" key={name}>
                <span className="gambol-list-lead">
                  <Icon name="folder" />
                </span>
                <div className="gambol-list-body">
                  <button
                    type="button"
                    className="gambol-list-title jivedrive-list-button"
                    onClick={() => browse(`${destination}${name}/`)}
                    disabled={moving}
                  >
                    {name}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {state.status === "done" && state.nextCursor && (
          <div className="gambol-cluster jivedrive-centred">
            <button
              className="gambol-btn"
              type="button"
              onClick={() => void loadMore()}
              disabled={loadingMore || moving}
              aria-busy={loadingMore || undefined}
            >
              {loadingMore ? "Loading…" : "Load more folders"}
            </button>
          </div>
        )}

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
          className="gambol-btn"
          type="button"
          onClick={close}
          disabled={moving}
        >
          <Icon name="x" />
          Cancel
        </button>
        <button
          className="gambol-btn gambol-btn-primary"
          type="button"
          onClick={() => void handleMove()}
          disabled={moving || destination === sourceFolder}
          aria-busy={moving || undefined}
        >
          <Icon name="folder-input" />
          {moving ? "Moving…" : "Move here"}
        </button>
      </div>
    </ModalDialog>
  );
}
