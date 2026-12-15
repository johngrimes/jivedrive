/**
 * Admin user management page (T052, User Story 6): invite creation, the
 * pending/claimed/expired invites table, and the users table with removal.
 *
 * Accessible to admins only (FR-015): a signed-in non-admin sees a clear
 * access-denied message; a signed-out visitor is redirected to sign in.
 *
 * Every action surfaces explicit success or failure feedback (constitution
 * V): the created/re-sent link is shown with a copy button, cancellations
 * and removals report their outcome, and removals require a confirm
 * dialog before any request (wireframes/admin-users.html).
 *
 * Gambol table page: a page header, the invite form card (with the
 * generated link in a readonly input group with a copy button), then the
 * invites, scan status and users tables in `gambol-table-wrap`s with
 * status badges. Removal and passkey reset confirm in native modal
 * dialogs. Navigation lives in the AppShell header.
 *
 * Mobile-first (US3, FR-006/007): below 48rem the secondary columns
 * (`gambol-hide-narrow`) collapse into muted lines under the username
 * (`gambol-hide-wide`) instead of scrolling sideways; row actions are icon
 * buttons whose text hides below 48rem, keeping the accessible name on the
 * button (`aria-label` identical to the visible label).
 *
 * Author: John Grimes
 */
import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import {
  cancelAdminInvite,
  createAdminInvite,
  getScanStatus,
  listAdminInvites,
  listAdminUsers,
  reindexUser,
  removeAdminUser,
  resendAdminInvite,
  resetUserPasskeys,
} from "../api/client";
import type {
  AdminUser,
  ApiClientError,
  Invite,
  ScanStatus,
} from "../api/client";
import { useSession } from "../auth/sessionContext";
import { formatDate } from "../lib/format";
import { Icon } from "../components/icons";
import { ModalDialog } from "../components/ModalDialog";

/** A generated invite link shown to the admin for copying. */
interface GeneratedLink {
  /** Full registration URL containing the invite token. */
  url: string;
  /** The invitee the link belongs to. */
  username: string;
  /** How the link was produced: invite creation/resend or passkey reset. */
  kind: "invite" | "reset";
}

/** The user pending removal confirmation. */
interface PendingRemoval {
  id: string;
  username: string;
}

/** The user pending passkey-reset confirmation. */
interface PendingReset {
  id: string;
  username: string;
}

/** The invite currently being re-sent (busy state). */
interface ResendingInvite {
  id: string;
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

/** Role label for the users and invites tables. */
function roleLabel(isAdmin: boolean): string {
  return isAdmin ? "Admin" : "Member";
}

/** Gambol badge tone for an invite status (pending/claimed/expired). */
function inviteBadgeClass(status: Invite["status"]): string {
  switch (status) {
    case "pending":
      return "gambol-badge-warning";
    case "claimed":
      return "gambol-badge-success";
    case "expired":
      return "";
  }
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

  // Invite form state.
  const [username, setUsername] = useState("");
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [creating, setCreating] = useState(false);

  // Server data.
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Action state.
  const [generatedLink, setGeneratedLink] = useState<GeneratedLink | null>(
    null,
  );
  const [copied, setCopied] = useState(false);
  const [removal, setRemoval] = useState<PendingRemoval | null>(null);
  const [removing, setRemoving] = useState(false);
  const [reset, setReset] = useState<PendingReset | null>(null);
  const [resetting, setResetting] = useState(false);
  const [resending, setResending] = useState<ResendingInvite | null>(null);
  /** The user pending a search-index rebuild (busy state). */
  const [reindexing, setReindexing] = useState<ReindexingUser | null>(null);
  // Latest recorded scan per user (null until the first poll lands).
  const [scanStatuses, setScanStatuses] = useState<ScanStatus[] | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  /**
   * Load both admin tables.
   */
  async function loadData(): Promise<void> {
    setError(null);
    try {
      const [usersBody, invitesBody] = await Promise.all([
        listAdminUsers(),
        listAdminInvites(),
      ]);
      setUsers(usersBody.users);
      setInvites(invitesBody.invites);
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
    Promise.all([listAdminUsers(), listAdminInvites()])
      .then(([usersBody, invitesBody]) => {
        if (cancelled) return;
        setUsers(usersBody.users);
        setInvites(invitesBody.invites);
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

  // The copy button reads "Copied" for a moment, then reverts.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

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
            Admin access required. Only admins can manage users and invites.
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
   * Create an invite and show the generated link (US6 scenario 1).
   *
   * @param event - the form submit event
   */
  async function handleCreate(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    setCopied(false);
    try {
      const body = await createAdminInvite({
        username,
        bucket,
        prefix,
        isAdmin,
      });
      setGeneratedLink({
        url: body.link,
        username: body.invite.username,
        kind: "invite",
      });
      setNotice(`Invite for "${body.invite.username}" created`);
      setUsername("");
      setBucket("");
      setPrefix("");
      setIsAdmin(false);
      await loadData();
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? "Could not create the invite.");
    } finally {
      setCreating(false);
    }
  }

  /**
   * Copy a generated link to the clipboard.
   */
  async function handleCopy(): Promise<void> {
    if (!generatedLink) return;
    try {
      await navigator.clipboard.writeText(generatedLink.url);
      setCopied(true);
    } catch {
      setError("Could not copy the link. Select it and copy it manually.");
    }
  }

  /**
   * Re-send an invite (fresh token and 48-hour expiry) and show the new
   * link (US6 scenario 3).
   *
   * @param invite - the invite being re-sent
   */
  async function handleResend(invite: Invite): Promise<void> {
    if (resending) return;
    setResending({ id: invite.id });
    setError(null);
    setNotice(null);
    setCopied(false);
    try {
      const body = await resendAdminInvite(invite.id);
      setGeneratedLink({
        url: body.link,
        username: body.invite.username,
        kind: "invite",
      });
      setNotice(`Invite for "${body.invite.username}" re-sent`);
      await loadData();
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? "Could not re-send the invite.");
    } finally {
      setResending(null);
    }
  }

  /**
   * Cancel a pending or expired invite (US6 scenarios 2-3).
   *
   * @param invite - the invite being cancelled
   */
  async function handleCancel(invite: Invite): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      await cancelAdminInvite(invite.id);
      setNotice(`Invite for "${invite.username}" cancelled`);
      await loadData();
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? "Could not cancel the invite.");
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
   * Confirm a passkey reset (FR-006): delete every credential of the user,
   * revoke all of their sessions (including the caller's own on
   * self-reset) and cancel pending invites; the response carries the fresh
   * 48-hour re-enrollment invite and its link, which is shown for copying
   * so the user can re-enroll (US1 attach flow) — no dead end.
   */
  async function handleResetConfirm(): Promise<void> {
    if (!reset || resetting) return;
    setResetting(true);
    setError(null);
    setCopied(false);
    try {
      const body = await resetUserPasskeys(reset.id);
      setGeneratedLink({
        url: body.link,
        username: body.invite.username,
        kind: "reset",
      });
      setNotice(
        `Passkeys reset for "${body.invite.username}". Re-enrollment link created.`,
      );
      setReset(null);
      await loadData();
    } catch (err) {
      const apiError = err as ApiClientError;
      setError(apiError?.message ?? "Could not reset the passkeys.");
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
  /** The generated link's accessible name. */
  const linkName =
    generatedLink?.kind === "reset" ? "Re-enrollment link" : "Invite link";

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

      <section className="gambol-card" aria-labelledby="invite-title">
        <div className="gambol-card-header">
          <h2 className="gambol-card-title" id="invite-title">
            Invite a user
          </h2>
        </div>
        <div className="gambol-card-body">
          <form
            className="gambol-form-row"
            onSubmit={(e) => void handleCreate(e)}
          >
            <div className="gambol-field">
              <label className="gambol-label" htmlFor="invite-username">
                Username
              </label>
              <input
                id="invite-username"
                className="gambol-input"
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="gambol-field">
              <label className="gambol-label" htmlFor="invite-bucket">
                Bucket
              </label>
              <input
                id="invite-bucket"
                className="gambol-input"
                type="text"
                value={bucket}
                onChange={(event) => setBucket(event.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="gambol-field">
              <label className="gambol-label" htmlFor="invite-prefix">
                Prefix
              </label>
              <input
                id="invite-prefix"
                className="gambol-input"
                type="text"
                value={prefix}
                onChange={(event) => setPrefix(event.target.value)}
                placeholder="users/alice/"
                autoComplete="off"
              />
            </div>
            <label className="gambol-check" htmlFor="invite-admin">
              <input
                id="invite-admin"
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
              {creating ? "Creating…" : "Create invite link"}
            </button>
          </form>
          <p className="gambol-hint">
            Invite expires 48 hours after creation. You can re-send or cancel it
            from the list below.
          </p>

          {generatedLink && (
            <div className="gambol-field">
              <p className="gambol-label jivedrive-break">
                {generatedLink.kind === "reset"
                  ? `Re-enrollment link for ${generatedLink.username}`
                  : `Invite link for ${generatedLink.username}`}
              </p>
              <div className="gambol-input-group">
                <input
                  className="gambol-input"
                  type="text"
                  readOnly
                  value={generatedLink.url}
                  aria-label={linkName}
                />
                <button
                  className="gambol-btn"
                  type="button"
                  data-state={copied ? "copied" : undefined}
                  onClick={() => void handleCopy()}
                >
                  <Icon name={copied ? "check" : "copy"} />
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              {copied && (
                <div className="gambol-alert gambol-alert-info" role="status">
                  <Icon name="circle-check" />
                  <div className="gambol-alert-body">
                    Link copied to clipboard
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="gambol-stack" aria-labelledby="invites-title">
        <h2 id="invites-title">Invites</h2>
        {loading ? (
          <div className="gambol-row gambol-muted" role="status">
            <span className="gambol-spinner" aria-hidden="true"></span>
            Loading invites…
          </div>
        ) : invites && invites.length > 0 ? (
          <div className="gambol-table-wrap">
            <table className="gambol-table" aria-label="Invites">
              <thead>
                <tr>
                  <th scope="col">Username</th>
                  <th scope="col" className="gambol-hide-narrow">
                    Role
                  </th>
                  <th scope="col" className="gambol-hide-narrow">
                    Bucket / prefix
                  </th>
                  <th scope="col">Status</th>
                  <th scope="col" className="gambol-hide-narrow">
                    Expires
                  </th>
                  <th scope="col" className="jivedrive-table-actions">
                    <span className="gambol-visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {invites.map((invite) => (
                  <tr key={invite.id}>
                    <td className="jivedrive-break">
                      <strong>{invite.username}</strong>
                      <div className="gambol-hide-wide gambol-muted">
                        <small>{roleLabel(invite.isAdmin)}</small>
                      </div>
                      <div className="gambol-hide-wide gambol-muted">
                        <small>
                          {invite.bucket} / {invite.prefix}
                        </small>
                      </div>
                      <div className="gambol-hide-wide gambol-muted">
                        <small>Expires {formatDate(invite.expiresAt)}</small>
                      </div>
                    </td>
                    <td className="gambol-hide-narrow">
                      {roleLabel(invite.isAdmin)}
                    </td>
                    <td className="gambol-hide-narrow jivedrive-break">
                      {invite.bucket} / {invite.prefix}
                    </td>
                    <td>
                      <span
                        className={`gambol-badge ${inviteBadgeClass(invite.status)}`}
                      >
                        {invite.status}
                      </span>
                    </td>
                    <td className="gambol-hide-narrow">
                      {formatDate(invite.expiresAt)}
                    </td>
                    <td className="jivedrive-table-actions">
                      {invite.status !== "claimed" && (
                        <div className="gambol-cluster">
                          <button
                            className="gambol-btn gambol-btn-quiet"
                            type="button"
                            aria-label="Re-send"
                            aria-busy={
                              resending?.id === invite.id ? "true" : undefined
                            }
                            onClick={() => void handleResend(invite)}
                            disabled={resending?.id === invite.id}
                          >
                            <Icon name="send" />
                            <span className="gambol-hide-narrow">
                              {resending?.id === invite.id
                                ? "Re-sending…"
                                : "Re-send"}
                            </span>
                          </button>
                          <button
                            className="gambol-btn gambol-btn-quiet"
                            type="button"
                            aria-label="Cancel"
                            onClick={() => void handleCancel(invite)}
                          >
                            <Icon name="x" />
                            <span className="gambol-hide-narrow">Cancel</span>
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="gambol-muted">No invites yet. Create one above.</p>
        )}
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
                          aria-label="Rebuild search index"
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
                        <button
                          className="gambol-btn gambol-btn-quiet"
                          type="button"
                          aria-label="Reset passkeys"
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
                            Reset passkeys
                          </span>
                        </button>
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
          Removing a user deletes the account and invite links only. Their
          objects in storage are left untouched.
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
              "{removal.username}" will no longer be able to sign in, and any
              invite links will stop working. Objects in their storage space are
              left untouched.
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
              Reset passkeys for {reset.username}?
            </h2>
          </div>
          <div className="gambol-dialog-body">
            <p>
              All passkeys for "{reset.username}" will be deleted and every
              session for the account will be revoked, including your own if you
              are resetting yourself. Pending invites are cancelled and a fresh
              48-hour re-enrollment link is issued. The user signs in again by
              opening that link and creating a new passkey.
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
              {resetting ? "Resetting…" : "Reset passkeys"}
            </button>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
