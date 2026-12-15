/**
 * Share dialog for a folder (R13, T019): a searchable recipient picker
 * (debounced GET /api/users), an add-recipient submit (createShare), and
 * the folder's live recipient list (outgoing shares filtered by folder)
 * with per-recipient share dates and a Revoke action (revokeShare via the
 * client, followed by a list refresh; the full revoke error-surfacing
 * e2e lands with User Story 4 in Phase 6, so the button is never dead).
 *
 * Duplicate shares (409 `already_shared`) and self-shares (400
 * `cannot_share_with_self`) surface visibly (constitution V). A Gambol
 * dialog (native `gambol-dialog`, a bottom sheet on a phone): search
 * results and recipients are `gambol-list` rows, Revoke is a quiet danger
 * row action, and focus starts in the recipient search.
 *
 * Author: John Grimes
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createShare, revokeShare, searchUsers } from "../api/client";
import type { ApiClientError, ShareOutgoing, UserSummary } from "../api/client";
import { Icon } from "./icons";
import { ModalDialog } from "./ModalDialog";

/** Debounce delay for the recipient search input, in milliseconds. */
const SEARCH_DEBOUNCE_MS = 300;

/** Props for {@link ShareDialog}. */
export interface ShareDialogProps {
  /** The folder being shared, normalised with a trailing slash ("projects/"). */
  folder: string;
  /** Base name shown in the title ("projects"). */
  folderName: string;
  /** All of the caller's outgoing shares; filtered to {@link folder}. */
  shares: ShareOutgoing[];
  /** Close the dialog. */
  onClose: () => void;
  /** Re-fetch the shares list after a successful add or revoke. */
  onSharesChanged: () => void;
}

/** Extract a readable message from an unknown error. */
function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "Something went wrong. Try again.";
}

/**
 * Share dialog: pick a recipient by username, add them, and manage the
 * folder's current recipients.
 *
 * @param props - folder, its outgoing shares, and close/refresh callbacks
 * @returns the share dialog element
 */
export function ShareDialog({
  folder,
  folderName,
  shares,
  onClose,
  onSharesChanged,
}: ShareDialogProps) {
  const [query, setQuery] = useState("");
  /** Search results; null when no search is pending or shown. */
  const [results, setResults] = useState<UserSummary[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  /** The recipient picked from the search results (the Add target). */
  const [selected, setSelected] = useState<UserSummary | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  /** The share id whose revoke is in flight, or null. */
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  // Focus the first field once the dialog has opened (ModalDialog's own
  // layout effect, which calls showModal, runs before this one).
  useLayoutEffect(() => {
    searchInput.current?.focus();
  }, []);

  /**
   * The query whose search state (results/searching/error) is shown. When
   * the input changes, the old state no longer applies and is cleared
   * during render (the adjust-during-render pattern Files.tsx uses for
   * listing state), so a stale result list never lingers while the new
   * search is pending.
   */
  const [shownQuery, setShownQuery] = useState("");
  if (shownQuery !== query) {
    setShownQuery(query);
    setResults(null);
    setSearching(false);
    setSearchError(null);
  }

  // Debounced user search (R13): 300ms after the last keystroke, query
  // /api/users. An empty query, or one that still matches the selected
  // recipient, shows no results (the input holds the picked username).
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === "" || selected?.username === trimmed) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      setSearching(true);
      setSearchError(null);
      setResults(null);
      searchUsers(trimmed)
        .then(({ users }) => {
          if (!cancelled) setResults(users);
        })
        .catch((err: unknown) => {
          if (!cancelled) setSearchError(messageOf(err));
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, selected]);

  /** The recipient list shown for this folder (R5/R13). */
  const folderShares = shares.filter((share) => share.folder === folder);

  /** Pick a search result: fill the input and clear the results. */
  function selectUser(user: UserSummary): void {
    setSelected(user);
    setQuery(user.username);
    setResults(null);
    setAddError(null);
  }

  /** Share the folder with the selected recipient (createShare). */
  async function handleAdd(): Promise<void> {
    if (!selected || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      await createShare(folder, selected.username);
      // The parent re-fetches the shares list; this dialog re-renders
      // with the new recipient (visibility of system status).
      setSelected(null);
      setQuery("");
      onSharesChanged();
    } catch (err) {
      const apiError = err as ApiClientError;
      setAddError(
        apiError?.message ??
          `Could not share "${folderName}" with ${selected.username}.`,
      );
    } finally {
      setAdding(false);
    }
  }

  /** Revoke the share with the given id (owner-only, via the client). */
  async function handleRevoke(id: string): Promise<void> {
    if (revokingId !== null) return;
    setRevokingId(id);
    setRevokeError(null);
    try {
      await revokeShare(id);
      onSharesChanged();
    } catch (err) {
      setRevokeError(messageOf(err));
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <ModalDialog labelledBy="share-folder-dialog-title" onDismiss={onClose}>
      <div className="gambol-dialog-header">
        <h2
          id="share-folder-dialog-title"
          className="gambol-dialog-title jivedrive-break"
        >
          Share {folderName}
        </h2>
        <button
          className="gambol-btn gambol-btn-quiet gambol-btn-icon"
          type="button"
          aria-label="Close"
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </div>
      <div className="gambol-dialog-body">
        <div className="gambol-field">
          <label className="gambol-label" htmlFor="share-recipient-search">
            Search users
          </label>
          <input
            ref={searchInput}
            id="share-recipient-search"
            className="gambol-input"
            type="text"
            value={query}
            placeholder="Type a username…"
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(null);
              setAddError(null);
            }}
          />
          {searching && (
            <div className="gambol-row gambol-muted" role="status">
              <span className="gambol-spinner" aria-hidden="true"></span>
              Searching…
            </div>
          )}
          {searchError && (
            <div className="gambol-alert gambol-alert-danger" role="alert">
              <Icon name="circle-alert" />
              <div className="gambol-alert-body">{searchError}</div>
            </div>
          )}
          {results !== null && results.length > 0 && (
            <ul
              className="gambol-list jivedrive-dialog-list"
              aria-label="Search results"
            >
              {results.map((user) => (
                <li
                  className="gambol-list-item gambol-list-item-link"
                  key={user.id}
                >
                  <span className="gambol-list-lead">
                    <Icon name="user" />
                  </span>
                  <div className="gambol-list-body">
                    <button
                      className="gambol-list-title jivedrive-list-button"
                      type="button"
                      onClick={() => selectUser(user)}
                    >
                      {user.username}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {results !== null && results.length === 0 && (
            <p className="gambol-hint" role="status">
              No users found
            </p>
          )}
        </div>

        <section
          className="gambol-stack gambol-gap-sm"
          aria-labelledby="share-folder-recipients"
        >
          <h3 className="gambol-section-label" id="share-folder-recipients">
            Recipients
          </h3>
          {folderShares.length === 0 ? (
            <p className="gambol-muted" role="status">
              No recipients yet. Search for a user above to share this folder.
            </p>
          ) : (
            <ul
              className="gambol-list jivedrive-dialog-list"
              aria-label={`Recipients of ${folderName}`}
            >
              {folderShares.map((share) => (
                <li className="gambol-list-item" key={share.id}>
                  <span className="gambol-list-lead">
                    <Icon name="user" />
                  </span>
                  <div className="gambol-list-body">
                    <span className="gambol-list-title">
                      {share.recipient.username}
                    </span>
                    <span className="gambol-list-meta">
                      Shared {new Date(share.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="gambol-list-actions">
                    <button
                      type="button"
                      className="gambol-btn gambol-btn-danger-quiet"
                      aria-label={`Revoke share for ${share.recipient.username}`}
                      disabled={revokingId === share.id}
                      aria-busy={revokingId === share.id || undefined}
                      onClick={() => void handleRevoke(share.id)}
                    >
                      <Icon name="trash-2" />
                      <span className="gambol-hide-narrow">Revoke</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div
            className={
              revokeError ? "gambol-alert gambol-alert-danger" : undefined
            }
            role="alert"
          >
            {revokeError && (
              <>
                <Icon name="circle-alert" />
                <div className="gambol-alert-body">{revokeError}</div>
              </>
            )}
          </div>
        </section>

        <div
          className={addError ? "gambol-alert gambol-alert-danger" : undefined}
          role="alert"
        >
          {addError && (
            <>
              <Icon name="circle-alert" />
              <div className="gambol-alert-body jivedrive-break">
                {addError}
              </div>
            </>
          )}
        </div>

        <p className="gambol-muted">
          Recipients get full read/write access to this folder until you revoke
          it.
        </p>
      </div>
      <div className="gambol-dialog-footer">
        <button className="gambol-btn" type="button" onClick={onClose}>
          Done
        </button>
        <button
          className="gambol-btn gambol-btn-primary"
          type="button"
          onClick={() => void handleAdd()}
          disabled={selected === null || adding}
          aria-busy={adding || undefined}
        >
          <Icon name="user-plus" />
          {adding ? "Adding…" : "Add"}
        </button>
      </div>
    </ModalDialog>
  );
}
