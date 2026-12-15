/**
 * Admin user management page (T052, User Story 6): the add-user form and
 * the users table with sign-in status, sign-in reset and removal.
 *
 * Accessible to admins only (FR-015): a signed-in non-admin sees a clear
 * access-denied message; a signed-out visitor is redirected to sign in.
 *
 * Admins create each user with their storage bucket and prefix. The user
 * then signs in at the OpenID provider (Signet) using the same username, and
 * their first sign-in links their account; the table shows whether that
 * has happened. Resetting a user's sign-in unlinks their account so their
 * next sign-in links again.
 *
 * Every action surfaces explicit success or failure feedback (constitution
 * V), and resets and removals require a confirm dialog before any request.
 *
 * Gambol table page: a page header, the add-user form card, then the scan
 * status and users tables in `gambol-table-wrap`s with status badges.
 * Resets and removals confirm in native modal dialogs. Navigation lives in
 * the AppShell header.
 *
 * Mobile-first (US3, FR-006/007): below 48rem the secondary columns (role
 * and sign-in; bucket/prefix and created) collapse into muted lines under
 * the username (`gambol-hide-wide`) instead of scrolling sideways; row
 * actions are icon buttons whose text hides below 48rem, keeping the
 * accessible name on the button (`aria-label` identical to the visible
 * label).
 *
 * Author: John Grimes
 */
import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import {
  createAdminUser,
  getScanStatus,
  listAdminUsers,
  reindexUser,
  removeAdminUser,
  resetUserSignIn,
} from "../api/client";
import { useProviderName } from "../auth/providerName";
import type { AdminUser, ApiClientError, ScanStatus } from "../api/client";
import { useSession } from "../auth/sessionContext";
import { formatDate } from "../lib/format";
import { Icon } from "../components/icons";
import { ModalDialog } from "../components/ModalDialog";

/** A user pending a confirmation (removal or sign-in reset). */
interface PendingUser {
  id: string;
  username: string;
}

/** The user whose search index is currently being rebuilt (busy state). */
interface ReindexingUser {
  id: string;
}

/** Extract a readable message from an unknown error. */
function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return "Something went wrong. Try again.";
}

/** Role label for the users table. */
function roleLabel(isAdmin: boolean): string {
  return isAdmin ? "Admin" : "Member";
}

/** Sign-in status label for the users table. */
function signInLabel(linked: boolean): string {
  return linked ? "Linked" : "Not signed in yet";
}

/** Gambol badge tone for a scan status (idle/running/ok/error). */
function scanBadgeClass(state: ScanStatus["state"]): string {
  switch (state) {
    case "running":
      return "gambol-badge-info";
    case "ok":
      return "gambol-badge-success";
    case "error":
      return "gambol-badge-danger";
    default:
      return "";
  }
}

/** When a user's last scan ran: never, a finished range, or since when. */
function scanLastRun(scan: ScanStatus): string {
  if (scan.state === "idle") return "Never";
  if (scan.finishedAt) {
    return `${formatDate(scan.startedAt ?? "")} → ${formatDate(scan.finishedAt)}`;
  }
  return `since ${formatDate(scan.startedAt ?? "")}`;
}

/**
 * Admin user management page.
 *
 * @returns the user management element
 */
export function AdminUsersPage() {
  const { user, loading: sessionLoading } = useSession();
  // The provider's display name for the help text, notices and dialogs;
  // null (generic wording) while loading or when it has none.
  const providerName = useProviderName();

  // Add-user form state.
  const [username, setUsername] = useState("");
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [creating, setCreating] = useState(false);

  // Server data.
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Action state.
  const [removal, setRemoval] = useState<PendingUser | null>(null);
  const [removing, setRemoving] = useState(false);
  const [reset, setReset] = useState<PendingUser | null>(null);
  const [resetting, setResetting] = useState(false);
  /** The user pending a search-index rebuild (busy state). */
  const [reindexing, setReindexing] = useState<ReindexingUser | null>(null);
  // Latest recorded scan per user (null until the first poll lands).
  const [scanStatuses, setScanStatuses] = useState<ScanStatus[] | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  /**
   * Load the users table.
   */
  async function loadData(): Promise<void> {
    setError(null);
    try {
      setUsers((await listAdminUsers()).users);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setLoading(false);
    }
  }

  // Initial load follows the promise pattern (no synchronous setState in
  // the effect body), matching the Files page.
  useEffect(() => {
    let cancelled = false;
    listAdminUsers()
      .then((body) => {
        if (!cancelled) setUsers(body.users);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(messageOf(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Scan status polling: fetch immediately, then every 5 seconds while
  // the page is open, so a triggered rebuild is observed live as it
  // moves running → ok/error. Failures surface in the card; stale data
  // stays visible rather than blanking the table. Admins only: a
  // non-admin stuck on the access-denied screen must not poll an
  // endpoint that will only answer 403 forever.
  const isSessionAdmin = user?.isAdmin === true;
  useEffect(() => {
    if (!isSessionAdmin) return;
    let cancelled = false;
    async function poll(): Promise<void> {
      try {
        const body = await getScanStatus();
        if (cancelled) return;
        setScanStatuses(body.scans);
        setScanError(null);
      } catch (err) {
        if (!cancelled) setScanError(messageOf(err));
      }
    }
    void poll();
    const timer = setInterval(() => void poll(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isSessionAdmin]);

  if (sessionLoading) {
    return (
      <div className="gambol-page">
        <div className="gambol-row gambol-muted" role="status">
          <span className="gambol-spinner" aria-hidden="true"></span>
          Loading…
        </div>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/" replace />;
  }
  if (!user.isAdmin) {
    return (
      <div className="gambol-page gambol-page-narrow">
        <div className="gambol-alert gambol-alert-danger" role="alert">
          <Icon name="circle-alert" />
          <div className="gambol-alert-body">
            <h1 className="gambol-alert-title">Access denied</h1>
            Admin access required. Only admins can manage users.
            <div className="gambol-alert-actions">
              <Link className="gambol-btn gambol-btn-sm" to="/files">
                Back to files
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  /**
   * Add a user with their storage scope (US6 scenario 1).
   *
   * @param event - the form submit event
   */
  async function handleCreate(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const body = await createAdminUser({
        username,
        bucket,
        prefix,
        isAdmin,
      });
      setNotice(
        providerName
          ? `Added user "${body.user.username}". They can now sign in with ${providerName}.`
          : `Added user "${body.user.username}". They can now sign in.`,
      );
      setUsername("");
      setBucket("");
      setPrefix("");
      setIsAdmin(false);
      await loadData();
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? "Could not add the user.");
    } finally {
      setCreating(false);
    }
  }

  /**
   * Confirm a removal: delete the account row (storage objects are left
   * untouched, FR-014) and refresh the user list.
   */
  async function handleRemoveConfirm(): Promise<void> {
    if (!removal || removing) return;
    setRemoving(true);
    setError(null);
    try {
      await removeAdminUser(removal.id);
      setNotice(`Removed user "${removal.username}"`);
      setRemoval(null);
      await loadData();
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? "Could not remove the user.");
    } finally {
      setRemoving(false);
    }
  }

  /**
   * Confirm a sign-in reset: unlink the user's provider account and
   * end all of their sessions (including the caller's own on self-reset).
   * Their next sign-in links again by username.
   */
  async function handleResetConfirm(): Promise<void> {
    if (!reset || resetting) return;
    setResetting(true);
    setError(null);
    try {
      const body = await resetUserSignIn(reset.id);
      setNotice(
        `Sign-in reset for "${body.user.username}". Their next sign-in links their account again.`,
      );
      setReset(null);
      await loadData();
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? "Could not reset the sign-in.");
    } finally {
      setResetting(false);
    }
  }

  /**
   * Kick off a background search-index rebuild for one user (007-file-search,
   * US4, FR-017). The endpoint accepts the request (202) and scans in the
   * background — a full space can outlast any client timeout — so the notice
   * states the rebuild was started and its outcome is observed by searching
   * (constitution V: no silent success or failure).
   *
   * @param target - the user whose index is being rebuilt
   */
  async function handleReindex(target: AdminUser): Promise<void> {
    if (reindexing) return;
    setReindexing({ id: target.id });
    setError(null);
    setNotice(null);
    try {
      await reindexUser(target.id);
      setNotice(`Search index rebuild started for "${target.username}".`);
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? "Could not rebuild the search index.");
    } finally {
      setReindexing(null);
    }
  }

  return (
    <div className="gambol-page">
      <div className="gambol-page-header">
        <h1 className="gambol-page-title">User management</h1>
      </div>

      {error && (
        <div className="gambol-alert gambol-alert-danger" role="alert">
          <Icon name="circle-alert" />
          <div className="gambol-alert-body">{error}</div>
        </div>
      )}
      {notice && (
        <div className="gambol-alert gambol-alert-success" role="status">
          <Icon name="circle-check" />
          <div className="gambol-alert-body">{notice}</div>
        </div>
      )}

      <section className="gambol-card" aria-labelledby="add-user-title">
        <div className="gambol-card-header">
          <h2 className="gambol-card-title" id="add-user-title">
            Add a user
          </h2>
        </div>
        <div className="gambol-card-body">
          <form
            className="gambol-form-row"
            aria-label="Add a user"
            onSubmit={(e) => void handleCreate(e)}
          >
            <div className="gambol-field">
              <label className="gambol-label" htmlFor="user-username">
                Username
              </label>
              <input
                id="user-username"
                className="gambol-input"
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="gambol-field">
              <label className="gambol-label" htmlFor="user-bucket">
                Bucket
              </label>
              <input
                id="user-bucket"
                className="gambol-input"
                type="text"
                value={bucket}
                onChange={(event) => setBucket(event.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="gambol-field">
              <label className="gambol-label" htmlFor="user-prefix">
                Prefix
              </label>
              <input
                id="user-prefix"
                className="gambol-input"
                type="text"
                value={prefix}
                onChange={(event) => setPrefix(event.target.value)}
                placeholder="users/alice/"
                autoComplete="off"
              />
            </div>
            <label className="gambol-check" htmlFor="user-admin">
              <input
                id="user-admin"
                className="gambol-checkbox"
                type="checkbox"
                checked={isAdmin}
                onChange={(event) => setIsAdmin(event.target.checked)}
              />
              Admin?
            </label>
            <button
              className="gambol-btn gambol-btn-primary"
              type="submit"
              disabled={creating}
              aria-busy={creating ? "true" : undefined}
            >
              <Icon name="user-plus" />
              {creating ? "Adding…" : "Add user"}
            </button>
          </form>
          <p className="gambol-hint">
            {providerName
              ? `The username must match the user's ${providerName} username.`
              : "The username must match the user's username at the sign-in service."}{" "}
            Their first sign-in links their account.
          </p>
        </div>
      </section>

      <section className="gambol-stack" aria-labelledby="scans-title">
        <h2 id="scans-title">Search index scans</h2>
        {scanError && (
          <div className="gambol-alert gambol-alert-danger" role="alert">
            <Icon name="circle-alert" />
            <div className="gambol-alert-body">{scanError}</div>
          </div>
        )}
        {!scanStatuses ? (
          <div className="gambol-row gambol-muted" role="status">
            <span className="gambol-spinner" aria-hidden="true"></span>
            Loading scan status…
          </div>
        ) : (
          <div className="gambol-table-wrap">
            <table
              className="gambol-table"
              aria-label="Search index scan status"
            >
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="gambol-hide-narrow">
                    Last run
                  </th>
                  <th scope="col" className="gambol-hide-narrow">
                    Indexed / reindexed / removed
                  </th>
                  <th scope="col" className="gambol-hide-narrow">
                    Error
                  </th>
                </tr>
              </thead>
              <tbody>
                {scanStatuses.map((scan) => (
                  <tr key={scan.userId}>
                    <td className="jivedrive-break">
                      <strong>{scan.username}</strong>
                      <div className="gambol-hide-wide gambol-muted">
                        <small>{scanLastRun(scan)}</small>
                      </div>
                      {scan.error && (
                        <div className="gambol-hide-wide gambol-muted">
                          <small>{scan.error}</small>
                        </div>
                      )}
                    </td>
                    <td>
                      <span
                        className={`gambol-badge ${scanBadgeClass(scan.state)}`}
                      >
                        {scan.state}
                      </span>
                    </td>
                    <td className="gambol-hide-narrow">{scanLastRun(scan)}</td>
                    <td className="gambol-hide-narrow gambol-num">
                      {scan.counts
                        ? `${scan.counts.indexed} / ${scan.counts.reindexed} / ${scan.counts.removed}`
                        : "—"}
                    </td>
                    <td className="gambol-hide-narrow jivedrive-break">
                      {scan.error ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="gambol-hint">
          Refreshes every 5 seconds. "Rebuild index" in the Users table below
          starts a scan whose progress appears here.
        </p>
      </section>

      <section className="gambol-stack" aria-labelledby="users-title">
        <h2 id="users-title">Users</h2>
        {loading ? (
          <div className="gambol-row gambol-muted" role="status">
            <span className="gambol-spinner" aria-hidden="true"></span>
            Loading users…
          </div>
        ) : users && users.length > 0 ? (
          <div className="gambol-table-wrap">
            <table className="gambol-table" aria-label="Users">
              <thead>
                <tr>
                  <th scope="col">Username</th>
                  <th scope="col" className="gambol-hide-narrow">
                    Role
                  </th>
                  <th scope="col" className="gambol-hide-narrow">
                    Sign-in
                  </th>
                  <th scope="col" className="gambol-hide-narrow">
                    Bucket / prefix
                  </th>
                  <th scope="col" className="gambol-hide-narrow">
                    Created
                  </th>
                  <th scope="col" className="jivedrive-table-actions">
                    <span className="gambol-visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {users.map((entry) => (
                  <tr key={entry.id}>
                    <td className="jivedrive-break">
                      <strong>{entry.username}</strong>
                      <div className="gambol-hide-wide gambol-muted">
                        <small>{roleLabel(entry.isAdmin)}</small>
                      </div>
                      <div className="gambol-hide-wide gambol-muted">
                        <small>{signInLabel(entry.signInLinked)}</small>
                      </div>
                      <div className="gambol-hide-wide gambol-muted">
                        <small>
                          {entry.bucket} / {entry.prefix}
                        </small>
                      </div>
                      <div className="gambol-hide-wide gambol-muted">
                        <small>Created {formatDate(entry.createdAt)}</small>
                      </div>
                    </td>
                    <td className="gambol-hide-narrow">
                      {roleLabel(entry.isAdmin)}
                    </td>
                    <td className="gambol-hide-narrow">
                      <span
                        className={`gambol-badge ${entry.signInLinked ? "gambol-badge-success" : ""}`}
                      >
                        {signInLabel(entry.signInLinked)}
                      </span>
                    </td>
                    <td className="gambol-hide-narrow jivedrive-break">
                      {entry.bucket} / {entry.prefix}
                    </td>
                    <td className="gambol-hide-narrow">
                      {formatDate(entry.createdAt)}
                    </td>
                    <td className="jivedrive-table-actions">
                      <div className="gambol-cluster">
                        <button
                          className="gambol-btn gambol-btn-quiet"
                          type="button"
                          aria-label="Rebuild index"
                          aria-busy={
                            reindexing?.id === entry.id ? "true" : undefined
                          }
                          onClick={() => void handleReindex(entry)}
                          disabled={reindexing !== null}
                        >
                          <Icon name="refresh-cw" />
                          <span className="gambol-hide-narrow">
                            {reindexing?.id === entry.id
                              ? "Rebuilding…"
                              : "Rebuild index"}
                          </span>
                        </button>
                        {entry.signInLinked && (
                          <button
                            className="gambol-btn gambol-btn-quiet"
                            type="button"
                            aria-label="Reset sign-in"
                            onClick={() =>
                              setReset({
                                id: entry.id,
                                username: entry.username,
                              })
                            }
                            disabled={resetting}
                          >
                            <Icon name="key-round" />
                            <span className="gambol-hide-narrow">
                              Reset sign-in
                            </span>
                          </button>
                        )}
                        {entry.id !== user.id ? (
                          <button
                            className="gambol-btn gambol-btn-danger-quiet"
                            type="button"
                            aria-label="Remove"
                            onClick={() =>
                              setRemoval({
                                id: entry.id,
                                username: entry.username,
                              })
                            }
                            disabled={removing}
                          >
                            <Icon name="trash-2" />
                            <span className="gambol-hide-narrow">Remove</span>
                          </button>
                        ) : (
                          <span className="gambol-muted">(you)</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="gambol-muted">No users yet.</p>
        )}
        <p className="gambol-hint">
          Removing a user deletes the account only. Their objects in storage are
          left untouched.
        </p>
      </section>

      {removal && (
        <ModalDialog
          role="alertdialog"
          labelledBy="remove-dialog-title"
          onDismiss={() => {
            if (!removing) setRemoval(null);
          }}
        >
          <div className="gambol-dialog-header">
            <h2
              className="gambol-dialog-title jivedrive-break"
              id="remove-dialog-title"
            >
              Remove {removal.username}?
            </h2>
          </div>
          <div className="gambol-dialog-body">
            <p>
              "{removal.username}" will no longer be able to sign in. Objects in
              their storage space are left untouched.
            </p>
            {error && (
              <div className="gambol-alert gambol-alert-danger" role="alert">
                <Icon name="circle-alert" />
                <div className="gambol-alert-body">{error}</div>
              </div>
            )}
          </div>
          <div className="gambol-dialog-footer">
            <button
              className="gambol-btn"
              type="button"
              onClick={() => setRemoval(null)}
              disabled={removing}
            >
              <Icon name="x" />
              Cancel
            </button>
            <button
              className="gambol-btn gambol-btn-danger"
              type="button"
              aria-busy={removing ? "true" : undefined}
              onClick={() => void handleRemoveConfirm()}
              disabled={removing}
            >
              <Icon name="trash-2" />
              {removing ? "Removing…" : "Remove"}
            </button>
          </div>
        </ModalDialog>
      )}

      {reset && (
        <ModalDialog
          role="alertdialog"
          labelledBy="reset-dialog-title"
          onDismiss={() => {
            if (!resetting) setReset(null);
          }}
        >
          <div className="gambol-dialog-header">
            <h2
              className="gambol-dialog-title jivedrive-break"
              id="reset-dialog-title"
            >
              Reset sign-in for {reset.username}?
            </h2>
          </div>
          <div className="gambol-dialog-body">
            <p>
              The {providerName ?? "sign-in"} account linked to "
              {reset.username}" will be unlinked, and every session for the
              account will be ended, including your own if you are resetting
              yourself. Their next sign-in links their account again by
              username.
            </p>
            {error && (
              <div className="gambol-alert gambol-alert-danger" role="alert">
                <Icon name="circle-alert" />
                <div className="gambol-alert-body">{error}</div>
              </div>
            )}
          </div>
          <div className="gambol-dialog-footer">
            <button
              className="gambol-btn"
              type="button"
              onClick={() => setReset(null)}
              disabled={resetting}
            >
              <Icon name="x" />
              Cancel
            </button>
            <button
              className="gambol-btn gambol-btn-danger"
              type="button"
              aria-busy={resetting ? "true" : undefined}
              onClick={() => void handleResetConfirm()}
              disabled={resetting}
            >
              <Icon name="key-round" />
              {resetting ? "Resetting…" : "Reset sign-in"}
            </button>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
