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
 * Mobile-first (US3, FR-006/007): breakpoint-hidden column values (role
 * and sign-in below `sm`; bucket/prefix and created below `md`) stack as
 * secondary lines under the username, returning to their own columns at
 * the breakpoint and up. Row actions live behind one "⋯" RowActionsMenu
 * per row (consistent with the Files listing), and the current user's row
 * carries a "you" badge beside the username.
 */
import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import {
  KeyIcon,
  PersonAddIcon,
  SyncIcon,
  TrashIcon,
  XIcon,
} from "@primer/octicons-react";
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
import { RowActionsMenu } from "../components/RowActionsMenu";
import { formatDate } from "../lib/format";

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

/** daisyUI badge variant for a scan status (idle/running/ok/error). */
function scanBadgeClass(state: ScanStatus["state"]): string {
  switch (state) {
    case "running":
      return "badge-info";
    case "ok":
      return "badge-success";
    case "error":
      return "badge-error";
    default:
      return "badge-ghost";
  }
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
      <p className="py-8 text-center opacity-70" role="status">
        Loading...
      </p>
    );
  }
  if (!user) {
    return <Navigate to="/" replace />;
  }
  if (!user.isAdmin) {
    return (
      <div className="alert alert-error" role="alert">
        <div>
          <h1 className="text-lg font-semibold">Access denied</h1>
          <p>Admin access required. Only admins can manage users.</p>
          <Link className="btn mt-2" to="/files">
            Back to files
          </Link>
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
    <div className="flex w-full max-w-5xl flex-col gap-4 pt-2">
      <main className="min-w-0 flex-1 rounded-box bg-base-200 p-4 md:p-6">
        <h1 className="mb-1 text-2xl font-semibold">User management</h1>

        {error && (
          <p className="alert alert-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="alert alert-success" role="status">
            {notice}
          </p>
        )}

        <section className="mt-6">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider opacity-60">
            Add a user
          </h2>
          <div className="card bg-base-100 shadow-xl">
            <div className="card-body">
              <form
                className="flex flex-col gap-4"
                aria-label="Add a user"
                onSubmit={(e) => void handleCreate(e)}
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
                  <label
                    className="label flex-col items-start"
                    htmlFor="user-username"
                  >
                    <span className="label-text">Username</span>
                    <input
                      id="user-username"
                      className="input w-full"
                      type="text"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      autoComplete="off"
                    />
                  </label>
                  <label
                    className="label flex-col items-start"
                    htmlFor="user-bucket"
                  >
                    <span className="label-text">Bucket</span>
                    <input
                      id="user-bucket"
                      className="input w-full"
                      type="text"
                      value={bucket}
                      onChange={(event) => setBucket(event.target.value)}
                      autoComplete="off"
                    />
                  </label>
                  <label
                    className="label flex-col items-start"
                    htmlFor="user-prefix"
                  >
                    <span className="label-text">Prefix</span>
                    <input
                      id="user-prefix"
                      className="input w-full"
                      type="text"
                      value={prefix}
                      onChange={(event) => setPrefix(event.target.value)}
                      placeholder="users/alice/"
                      autoComplete="off"
                    />
                  </label>
                  <label
                    className="label min-h-11 cursor-pointer gap-2"
                    htmlFor="user-admin"
                  >
                    <input
                      id="user-admin"
                      className="checkbox checkbox-primary"
                      type="checkbox"
                      checked={isAdmin}
                      onChange={(event) => setIsAdmin(event.target.checked)}
                    />
                    <span className="label-text">Admin?</span>
                  </label>
                </div>
                <button
                  className="btn btn-primary min-h-11 max-w-3xs"
                  type="submit"
                  disabled={creating}
                >
                  <PersonAddIcon aria-hidden="true" />
                  {creating ? "Adding..." : "Add user"}
                </button>
              </form>
              <p className="mt-3 text-xs italic opacity-60">
                {providerName
                  ? `The username must match the user's ${providerName} username.`
                  : "The username must match the user's username at the sign-in service."}{" "}
                Their first sign-in links their account.
              </p>
            </div>
          </div>
        </section>

        <section className="mt-6">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider opacity-60">
            Search index scans
          </h2>
          <div className="card bg-base-100 shadow-xl p-3">
            {scanError && (
              <p className="alert alert-error mx-3 mt-3" role="alert">
                {scanError}
              </p>
            )}
            {!scanStatuses ? (
              <div className="card-body">
                <p
                  className="py-4 text-center text-sm opacity-70"
                  role="status"
                >
                  Loading scan status...
                </p>
              </div>
            ) : (
              <table
                className="table table-xs w-full"
                aria-label="Search index scan status"
              >
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="hidden md:table-cell">
                      Last run
                    </th>
                    <th scope="col" className="hidden lg:table-cell">
                      Indexed / reindexed / removed
                    </th>
                    <th scope="col" className="hidden md:table-cell">
                      Error
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {scanStatuses.map((scan) => (
                    <tr key={scan.userId}>
                      <td className="break-all font-semibold">
                        {scan.username}
                      </td>
                      <td>
                        <span className={`badge ${scanBadgeClass(scan.state)}`}>
                          {scan.state}
                        </span>
                      </td>
                      <td className="hidden md:table-cell">
                        {scan.state === "idle"
                          ? "Never"
                          : scan.finishedAt
                            ? `${formatDate(scan.startedAt ?? "")} → ${formatDate(scan.finishedAt)}`
                            : `since ${formatDate(scan.startedAt ?? "")}`}
                      </td>
                      <td className="hidden lg:table-cell">
                        {scan.counts
                          ? `${scan.counts.indexed} / ${scan.counts.reindexed} / ${scan.counts.removed}`
                          : "—"}
                      </td>
                      <td
                        className="hidden max-w-64 truncate md:table-cell"
                        title={scan.error ?? undefined}
                      >
                        {scan.error ?? "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="card-body border-t border-base-300/50">
              <p className="text-xs italic opacity-60">
                Refreshes every 5 seconds. "Rebuild index" in the Users table
                below starts a scan whose progress appears here.
              </p>
            </div>
          </div>
        </section>

        <section className="mt-6">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider opacity-60">
            Users
          </h2>
          <div className="card bg-base-100 shadow-xl p-3">
            {loading ? (
              <div className="card-body">
                <p
                  className="py-4 text-center text-sm opacity-70"
                  role="status"
                >
                  Loading users...
                </p>
              </div>
            ) : users && users.length > 0 ? (
              <table className="table table-xs w-full" aria-label="Users">
                <thead>
                  <tr>
                    <th scope="col">Username</th>
                    <th scope="col" className="hidden sm:table-cell">
                      Role
                    </th>
                    <th scope="col" className="hidden sm:table-cell">
                      Sign-in
                    </th>
                    <th scope="col" className="hidden md:table-cell">
                      Bucket / prefix
                    </th>
                    <th scope="col" className="hidden md:table-cell">
                      Created
                    </th>
                    <th
                      scope="col"
                      className="whitespace-nowrap pr-0 text-right"
                    >
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((entry) => (
                    <tr key={entry.id}>
                      <td className="break-all">
                        <span className="font-semibold break-all">
                          {entry.username}
                        </span>
                        {entry.id === user.id && (
                          <span className="badge badge-ghost badge-sm ml-1 align-middle">
                            you
                          </span>
                        )}
                        <span className="block text-xs opacity-60 sm:hidden">
                          {roleLabel(entry.isAdmin)}
                        </span>
                        <span className="block text-xs opacity-60 sm:hidden">
                          {signInLabel(entry.signInLinked)}
                        </span>
                        <span className="block break-all text-xs opacity-60 md:hidden">
                          {entry.bucket} / {entry.prefix}
                        </span>
                        <span className="block text-xs opacity-60 md:hidden">
                          Created {formatDate(entry.createdAt)}
                        </span>
                      </td>
                      <td className="hidden sm:table-cell">
                        {roleLabel(entry.isAdmin)}
                      </td>
                      <td className="hidden sm:table-cell">
                        <span
                          className={`badge ${entry.signInLinked ? "badge-success" : "badge-ghost"}`}
                        >
                          {signInLabel(entry.signInLinked)}
                        </span>
                      </td>
                      <td className="break-all hidden md:table-cell">
                        {entry.bucket} / {entry.prefix}
                      </td>
                      <td className="hidden md:table-cell">
                        {formatDate(entry.createdAt)}
                      </td>
                      <td className="pr-0">
                        <div className="flex justify-end">
                          <RowActionsMenu
                            name={entry.username}
                            actions={[
                              {
                                label:
                                  reindexing?.id === entry.id
                                    ? "Rebuilding..."
                                    : "Rebuild index",
                                icon: <SyncIcon aria-hidden="true" />,
                                onSelect: () => void handleReindex(entry),
                                disabled: reindexing !== null,
                              },
                              ...(entry.signInLinked
                                ? [
                                    {
                                      label: "Reset sign-in",
                                      icon: <KeyIcon aria-hidden="true" />,
                                      onSelect: () =>
                                        setReset({
                                          id: entry.id,
                                          username: entry.username,
                                        }),
                                      disabled: resetting,
                                    },
                                  ]
                                : []),
                              ...(entry.id !== user.id
                                ? [
                                    {
                                      label: "Remove",
                                      icon: <TrashIcon aria-hidden="true" />,
                                      onSelect: () =>
                                        setRemoval({
                                          id: entry.id,
                                          username: entry.username,
                                        }),
                                      disabled: removing,
                                    },
                                  ]
                                : []),
                            ]}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="card-body">
                <p className="py-4 text-center text-sm opacity-70">
                  No users yet.
                </p>
              </div>
            )}
            <div className="card-body border-t border-base-300/50">
              <p className="text-xs italic opacity-60">
                Removing a user deletes the account only. Their objects in
                storage are left untouched.
              </p>
            </div>
          </div>
        </section>
      </main>

      {removal && (
        <div className="modal modal-open">
          <div
            className="modal-box"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="remove-dialog-title"
          >
            <h2
              id="remove-dialog-title"
              className="text-lg font-semibold break-all"
            >
              Remove {removal.username}?
            </h2>
            <p className="py-4">
              "{removal.username}" will no longer be able to sign in. Objects in
              their storage space are left untouched.
            </p>

            {error && (
              <p className="alert alert-error" role="alert">
                {error}
              </p>
            )}

            <div className="modal-action">
              <button
                className="btn"
                type="button"
                onClick={() => setRemoval(null)}
                disabled={removing}
              >
                <XIcon aria-hidden="true" />
                Cancel
              </button>
              <button
                className="btn btn-error"
                type="button"
                onClick={() => void handleRemoveConfirm()}
                disabled={removing}
              >
                <TrashIcon aria-hidden="true" />
                {removing ? "Removing..." : "Remove"}
              </button>
            </div>
          </div>
          <button
            className="modal-backdrop"
            type="button"
            aria-label="Close"
            onClick={() => setRemoval(null)}
          />
        </div>
      )}

      {reset && (
        <div className="modal modal-open">
          <div
            className="modal-box"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="reset-dialog-title"
          >
            <h2
              id="reset-dialog-title"
              className="text-lg font-semibold break-all"
            >
              Reset sign-in for {reset.username}?
            </h2>
            <p className="py-4">
              The {providerName ?? "sign-in"} account linked to "
              {reset.username}" will be unlinked, and every session for the
              account will be ended, including your own if you are resetting
              yourself. Their next sign-in links their account again by
              username.
            </p>

            {error && (
              <p className="alert alert-error" role="alert">
                {error}
              </p>
            )}

            <div className="modal-action">
              <button
                className="btn"
                type="button"
                onClick={() => setReset(null)}
                disabled={resetting}
              >
                <XIcon aria-hidden="true" />
                Cancel
              </button>
              <button
                className="btn btn-warning"
                type="button"
                onClick={() => void handleResetConfirm()}
                disabled={resetting}
              >
                <KeyIcon aria-hidden="true" />
                {resetting ? "Resetting..." : "Reset sign-in"}
              </button>
            </div>
          </div>
          <button
            className="modal-backdrop"
            type="button"
            aria-label="Close"
            onClick={() => setReset(null)}
          />
        </div>
      )}
    </div>
  );
}
