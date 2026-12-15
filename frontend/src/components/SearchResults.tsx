/**
 * Search results list (007-file-search US1, T011): a flat, single-column
 * result list for one submitted query, replacing the folder listing while
 * a search is active (FR-001). Built on the same Gambol `gambol-list` rows
 * as the folder listing; mobile-first: the match badges and folder path
 * render as a meta line under the name (FR-015), a content match adds its
 * snippet, and the row's actions sit behind the same "⋯" RowActionsMenu as
 * the listing rows (FR-003). Folder matches (#13) render like listing
 * folder rows: a folder tile, and Share as the only action, offered in the
 * caller's own space only.
 *
 * Author: John Grimes
 */
import { useEffect, useRef, useState } from "react";
import { searchFiles } from "../api/client";
import type { ApiClientError, SearchResult } from "../api/client";
import { LoadingSkeleton, RowTile } from "./FileListing";
import { Icon } from "./icons";
import { RowActionsMenu } from "./RowActionsMenu";
import { fileRowActions } from "./fileRowActions";

/** Props for {@link SearchResults}. */
export interface SearchResultsProps {
  /** The submitted query (already trimmed and non-empty). */
  query: string;
  /** Open a result: a folder itself, or a file's containing folder. */
  onOpenResult: (result: SearchResult) => void;
  /** Start a download for a file result, issued against its space. */
  onDownload?: (result: SearchResult) => void;
  /** Open the share-link modal for a file result. */
  onShare?: (result: SearchResult) => void;
  /** Open the move dialog for a file result, within the result's space. */
  onMove?: (result: SearchResult) => void;
  /** Open the delete confirmation for a file result. */
  onDelete?: (result: SearchResult) => void;
  /**
   * Open the folder share dialog for an own-space folder result. Folders
   * from a shared mount never offer it: a recipient cannot re-share
   * (006 FR-015).
   */
  onShareFolder?: (result: SearchResult) => void;
  /** Called on 401 so the page can refresh the (expired) session. */
  onSessionExpired?: () => void;
}

/** What the results area is currently showing. Done and error states are
 * tagged with the query and retry key they belong to, so a newer query or
 * a retry renders as loading without a setState call inside the effect. */
type SearchState =
  | { status: "loading" }
  | {
      status: "done";
      query: string;
      retry: number;
      results: SearchResult[];
      capped: boolean;
    }
  | { status: "error"; query: string; retry: number; message: string };

/** Human-readable label per match type. */
const MATCH_LABELS: Record<SearchResult["match"], string> = {
  folder: "Folder",
  name: "Name match",
  content: "Content match",
};

/**
 * Render one content-match snippet (007-file-search US2, T017): the
 * server marks the matched text with literal `<mark>`/`</mark>` markers;
 * they are split out and re-emitted as real `<mark>` elements, while the
 * document text between them renders as plain text — never HTML — so a
 * hostile document cannot inject markup (FR-005).
 *
 * @param props - the server-provided snippet
 * @returns the snippet's inline elements
 */
function Snippet({ snippet }: { snippet: string }) {
  const parts = snippet.split(/(<\/?mark>)/);
  const nodes = [];
  let marked = false;
  for (const part of parts) {
    if (part === "<mark>") {
      marked = true;
    } else if (part === "</mark>") {
      marked = false;
    } else if (part !== "") {
      nodes.push(
        marked ? (
          <mark key={nodes.length}>{part}</mark>
        ) : (
          <span key={nodes.length}>{part}</span>
        ),
      );
    }
  }
  return nodes;
}

/**
 * Fetch and render the results of one file search (FR-002, FR-006).
 * Shows a searching state, an explicit no-results empty state, an error
 * with Retry, and a refine hint when the server capped the list.
 *
 * @param props - the query, navigation callback and row actions
 * @returns the results area element
 */
export function SearchResults({
  query,
  onOpenResult,
  onDownload,
  onShare,
  onMove,
  onDelete,
  onSessionExpired,
  onShareFolder,
}: SearchResultsProps) {
  const [fetched, setFetched] = useState<SearchState>({ status: "loading" });
  const [retryKey, setRetryKey] = useState(0);
  // The session-expiry callback lives in a ref: a fresh inline callback
  // from the parent must never retrigger the effect (and a new request).
  const sessionExpiredRef = useRef(onSessionExpired);
  useEffect(() => {
    sessionExpiredRef.current = onSessionExpired;
  }, [onSessionExpired]);
  // What the area shows: the fetch result, or loading while it belongs
  // to an older query/retry than the one currently requested.
  const state =
    fetched.status !== "loading" &&
    (fetched.query !== query || fetched.retry !== retryKey)
      ? ({ status: "loading" } as const)
      : fetched;

  useEffect(() => {
    let cancelled = false;
    searchFiles(query)
      .then((body) => {
        if (!cancelled) {
          setFetched({
            status: "done",
            query,
            retry: retryKey,
            results: body.results,
            capped: body.capped,
          });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const apiError = err as ApiClientError;
        // Session expired mid-search: the next request re-prompts for
        // sign-in, mirroring the folder-listing behaviour.
        if (apiError.status === 401) {
          sessionExpiredRef.current?.();
          return;
        }
        setFetched({
          status: "error",
          query,
          retry: retryKey,
          message: apiError?.message ?? "Something went wrong. Try again.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [query, retryKey]);

  return (
    <div className="gambol-stack">
      <p className="gambol-muted" role="status">
        {state.status === "loading"
          ? `Searching for “${query}”…`
          : state.status === "error"
            ? ""
            : `${state.results.length} ${
                state.results.length === 1 ? "result" : "results"
              } for “${query}”`}
      </p>

      {state.status === "loading" && <LoadingSkeleton />}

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
                Retry
              </button>
            </div>
          </div>
        </div>
      )}

      {state.status === "done" && state.results.length === 0 && (
        <div className="gambol-empty">
          <div className="gambol-empty-icon">
            <Icon name="search" />
          </div>
          <p className="gambol-empty-title">
            No files or folders match “{query}”
          </p>
          <p className="gambol-empty-text">
            Try a different name, or check the spelling.
          </p>
        </div>
      )}

      {state.status === "done" && state.results.length > 0 && (
        <>
          <ul
            className="gambol-list jivedrive-listing"
            aria-label="Search results"
          >
            {state.results.map((result) => {
              const actions =
                result.match === "folder"
                  ? result.space === "own" && onShareFolder
                    ? [
                        {
                          label: "Share",
                          icon: <Icon name="users" />,
                          onSelect: () => onShareFolder(result),
                        },
                      ]
                    : []
                  : fileRowActions({
                      onDownload: onDownload && (() => onDownload(result)),
                      onShare: onShare && (() => onShare(result)),
                      onMove: onMove && (() => onMove(result)),
                      onDelete: onDelete && (() => onDelete(result)),
                    });
              return (
                <li
                  className="gambol-list-item"
                  key={`${result.space}:${result.key}`}
                >
                  <RowTile
                    icon={result.match === "folder" ? "folder" : "file"}
                  />
                  <div className="gambol-list-body">
                    <a
                      className="gambol-list-title"
                      href="#"
                      onClick={(event) => {
                        event.preventDefault();
                        onOpenResult(result);
                      }}
                    >
                      {result.name}
                    </a>
                    {/* Match type, the sharer's label on shared mounts (US3,
                        FR-010) and the containing folder (FR-003) as a
                        breadcrumb-style path, "Home" at the space root.
                        The line wraps; a long label or path truncates. */}
                    <div className="gambol-list-meta">
                      <span className="gambol-badge">
                        {MATCH_LABELS[result.match]}
                      </span>
                      {result.sharedBy && (
                        <span className="gambol-badge gambol-badge-accent">
                          <span className="gambol-truncate">
                            Shared by {result.sharedBy}
                          </span>
                        </span>
                      )}
                      <p className="gambol-truncate">
                        {result.path === ""
                          ? "Home"
                          : result.path.split("/").join(" / ")}
                      </p>
                    </div>
                    {/* Content match snippet (FR-005): the document text
                        around the match, matched text marked. */}
                    {result.match === "content" && result.snippet && (
                      <p className="gambol-result-snippet">
                        <Snippet snippet={result.snippet} />
                      </p>
                    )}
                  </div>
                  {actions.length > 0 && (
                    <div className="gambol-list-actions">
                      <RowActionsMenu name={result.name} actions={actions} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {state.capped && (
            <div className="gambol-alert gambol-alert-warning" role="status">
              <Icon name="triangle-alert" />
              <div className="gambol-alert-body">
                Showing the first 50 results — refine your query to narrow them
                down.
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
