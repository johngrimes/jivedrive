/**
 * "Sync with rclone" settings section: the signed-in user issues, lists and
 * revokes S3 keys scoped to their own space, for syncing with rclone.
 *
 * A new key's secret is shown once, in a Gambol one-time secret panel with
 * a ready-to-paste rclone config, example commands and the raw values, each
 * copyable. Once the panel is dismissed the secret is gone for good: the
 * server never stores it. Every action reports success or failure
 * (constitution V).
 *
 * Author: John Grimes
 */
import { useEffect, useRef, useState } from "react";
import {
  createSyncCredential,
  listSyncCredentials,
  revokeSyncCredential,
} from "../api/client";
import type {
  ApiClientError,
  CreateSyncCredentialResponse,
  SyncCredential,
} from "../api/client";
import { formatDate } from "../lib/format";
import { Icon } from "./icons";
import { ModalDialog } from "./ModalDialog";

/** The longest label the server accepts, after trimming. */
const MAX_LABEL_LENGTH = 64;

/** How long a copy button reads "Copied" before reverting. */
const COPIED_MS = 2000;

/** One-way sync example command. */
const SYNC_COMMAND = "rclone sync jivedrive: ~/JiveDrive";

/**
 * Two-way sync example command, first run. bisync refuses to start when
 * the local folder is missing, so the command creates it first.
 */
const BISYNC_COMMAND =
  "mkdir -p ~/JiveDrive && rclone bisync jivedrive: ~/JiveDrive --resync";

/** Message shown when a request never reached the server. */
const NETWORK_ERROR =
  "Could not reach the server. Check your connection and try again.";

/**
 * Turn an API or network failure into a readable message.
 *
 * @param err - the thrown error
 * @param limit - the per-user key limit, for the limit message
 * @param fallback - the message when the server gave none
 * @returns the message to show
 */
function syncErrorMessage(
  err: unknown,
  limit: number,
  fallback: string,
): string {
  const apiError = err as Partial<ApiClientError> | null;
  if (typeof apiError?.status !== "number") return NETWORK_ERROR;
  switch (apiError.code) {
    case "credential_limit":
      return `You already have the maximum of ${limit} sync keys. Revoke one to create another.`;
    case "unsupported_prefix":
      return "Sync keys can't be issued for your storage location because its prefix contains * or ?. Ask an admin for help.";
    case "sync_disabled":
      return "rclone sync is not enabled on this server.";
    default:
      return apiError.message || fallback;
  }
}

/** Props of {@link CopyButton}. */
interface CopyButtonProps {
  /** Accessible name, e.g. "Copy region". */
  name: string;
  /** Whether this value was the last one copied. */
  copied: boolean;
  /** Copies the value. */
  onCopy: () => void;
  /** Extra classes, e.g. the small code-block variant. */
  className?: string;
}

/** A copy button that reads "Copied" (`data-state="copied"`) after a copy. */
function CopyButton({ name, copied, onCopy, className }: CopyButtonProps) {
  return (
    <button
      className={className ? `gambol-btn ${className}` : "gambol-btn"}
      type="button"
      aria-label={name}
      data-state={copied ? "copied" : undefined}
      onClick={onCopy}
    >
      <Icon name={copied ? "check" : "copy"} />
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/**
 * The rclone sync settings section.
 *
 * @returns the section element
 */
export function SyncCredentials() {
  // Server data.
  const [enabled, setEnabled] = useState(false);
  const [credentials, setCredentials] = useState<SyncCredential[]>([]);
  const [limit, setLimit] = useState(10);
  const [loading, setLoading] = useState(true);

  // Feedback.
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Creation.
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreateSyncCredentialResponse | null>(
    null,
  );
  const [copiedName, setCopiedName] = useState<string | null>(null);

  // Revocation.
  const [revoking, setRevoking] = useState<SyncCredential | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  /** The one-time panel's heading, focused when the panel opens. */
  const createdHeadingRef = useRef<HTMLHeadingElement>(null);

  // The panel opens below the form, often below the fold on a phone:
  // bring it into view and move focus to it so the new key is noticed.
  useEffect(() => {
    const heading = createdHeadingRef.current;
    if (!created || !heading) return;
    heading.scrollIntoView({ block: "start", behavior: "smooth" });
    heading.focus({ preventScroll: true });
  }, [created]);

  // A copy button reads "Copied" for a moment, then reverts.
  useEffect(() => {
    if (!copiedName) return;
    const timer = setTimeout(() => setCopiedName(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copiedName]);

  useEffect(() => {
    let cancelled = false;
    listSyncCredentials()
      .then((body) => {
        if (cancelled) return;
        setEnabled(body.enabled);
        setCredentials(body.credentials);
        setLimit(body.limit);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(syncErrorMessage(err, 10, "Could not load your sync keys."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const atLimit = credentials.length >= limit;

  /**
   * Validate the label and issue a new key.
   *
   * @param event - the form submit event
   */
  async function handleCreate(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (creating || atLimit) return;
    setError(null);
    setNotice(null);
    const trimmed = label.trim();
    if (trimmed.length === 0) {
      setError("Enter a label for the key, e.g. the computer's name.");
      return;
    }
    if (trimmed.length > MAX_LABEL_LENGTH) {
      setError(`Labels can be at most ${MAX_LABEL_LENGTH} characters.`);
      return;
    }
    setCreating(true);
    try {
      const body = await createSyncCredential(trimmed);
      setCreated(body);
      setCopiedName(null);
      setCredentials((current) => [body.credential, ...current]);
      setLabel("");
    } catch (err) {
      setError(syncErrorMessage(err, limit, "Could not create the key."));
    } finally {
      setCreating(false);
    }
  }

  /**
   * Copy a value to the clipboard and mark its button.
   *
   * @param name - the copy button's name
   * @param value - the text to copy
   */
  async function handleCopy(name: string, value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedName(name);
    } catch {
      setError("Could not copy. Select the text and copy it manually.");
    }
  }

  /** Confirm the pending revocation. */
  async function handleRevokeConfirm(): Promise<void> {
    if (!revoking || revokeBusy) return;
    setRevokeBusy(true);
    setRevokeError(null);
    try {
      await revokeSyncCredential(revoking.accessKeyId);
      setCredentials((current) =>
        current.filter((c) => c.accessKeyId !== revoking.accessKeyId),
      );
      if (created?.credential.accessKeyId === revoking.accessKeyId) {
        setCreated(null);
      }
      setNotice(
        `Revoked key "${revoking.label}". It will stop working within a few minutes.`,
      );
      setRevoking(null);
    } catch (err) {
      setRevokeError(syncErrorMessage(err, limit, "Could not revoke the key."));
    } finally {
      setRevokeBusy(false);
    }
  }

  /**
   * Render one raw value as a one-time secret row with its copy button.
   *
   * @param name - the value's name, e.g. "access key ID"
   * @param value - the value
   * @returns the row element
   */
  function rawValue(name: string, value: string) {
    const copyName = `Copy ${name}`;
    return (
      <div key={name} className="gambol-secret-row">
        <span className="gambol-label">
          {name.charAt(0).toUpperCase() + name.slice(1)}
        </span>
        <code>{value === "" ? "(none)" : value}</code>
        <CopyButton
          name={copyName}
          copied={copiedName === copyName}
          onCopy={() => void handleCopy(copyName, value)}
        />
      </div>
    );
  }

  /**
   * Render a copyable code block.
   *
   * @param copyName - the copy button's name
   * @param code - the code to show and copy
   * @param label - the block's accessible name, if it needs one
   * @returns the code block element
   */
  function codeBlock(copyName: string, code: string, label?: string) {
    return (
      <div className="gambol-code-block">
        <pre tabIndex={0} aria-label={label}>
          <code>{code}</code>
        </pre>
        <CopyButton
          className="gambol-btn-sm gambol-code-copy"
          name={copyName}
          copied={copiedName === copyName}
          onCopy={() => void handleCopy(copyName, code)}
        />
      </div>
    );
  }

  return (
    <section className="gambol-card" aria-labelledby="sync-title">
      <div className="gambol-card-header">
        <h2 className="gambol-card-title" id="sync-title">
          Sync with rclone
        </h2>
      </div>
      <div className="gambol-card-body">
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

        {loading ? (
          <div className="gambol-row gambol-muted" role="status">
            <span className="gambol-spinner" aria-hidden="true"></span>
            Loading sync keys…
          </div>
        ) : !enabled ? (
          <p className="gambol-muted">
            rclone sync is not enabled on this server.
          </p>
        ) : (
          <>
            <p>
              Use{" "}
              <a href="https://rclone.org/" target="_blank" rel="noreferrer">
                rclone
              </a>{" "}
              to sync your files with a folder on your computer. Create a key
              for each computer and paste its config into rclone.
            </p>
            <ul className="gambol-muted">
              <li>Folders shared with you are not included.</li>
              <li>
                Changes made through rclone appear in search after the next
                background scan.
              </li>
              <li>
                Moving or deleting files through rclone breaks share links to
                them.
              </li>
            </ul>
            <form
              className="gambol-form-row"
              onSubmit={(e) => void handleCreate(e)}
            >
              <div className="gambol-field">
                <label className="gambol-label" htmlFor="sync-key-label">
                  Key label
                </label>
                <input
                  id="sync-key-label"
                  className="gambol-input"
                  type="text"
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder="e.g. Work laptop"
                  autoComplete="off"
                  disabled={creating || atLimit}
                />
              </div>
              <button
                className="gambol-btn gambol-btn-primary"
                type="submit"
                disabled={creating || atLimit}
                aria-busy={creating ? "true" : undefined}
              >
                <Icon name="key-round" />
                {creating ? "Creating…" : "Create key"}
              </button>
            </form>
            {atLimit && (
              <p className="gambol-hint">
                You have {credentials.length} of {limit} keys. Revoke one to
                create another.
              </p>
            )}

            {created && (
              <section className="gambol-secret" aria-label="New sync key">
                <h3
                  ref={createdHeadingRef}
                  tabIndex={-1}
                  className="jivedrive-break"
                >
                  Key "{created.credential.label}" created
                </h3>
                <div className="gambol-alert gambol-alert-warning">
                  <Icon name="triangle-alert" />
                  <div className="gambol-alert-body">
                    Copy the secret now. It won't be shown again.
                  </div>
                </div>

                <p>
                  Add this to your rclone config file (
                  <code>rclone config file</code> shows where it is):
                </p>
                {codeBlock(
                  "Copy rclone config",
                  created.rcloneConfig,
                  "rclone config",
                )}

                <p>Copy your files to this computer, keeping it in step:</p>
                {codeBlock("Copy sync command", SYNC_COMMAND)}
                <p>
                  Or sync both ways. Use <code>--resync</code> on the first run
                  only and leave it off afterwards:
                </p>
                {codeBlock("Copy bisync command", BISYNC_COMMAND)}

                <p>Or set up another S3 client with these values:</p>
                {rawValue("access key ID", created.credential.accessKeyId)}
                {rawValue("secret access key", created.secretAccessKey)}
                {rawValue("endpoint", created.endpoint)}
                {rawValue("region", created.region)}
                {rawValue("bucket", created.bucket)}
                {rawValue("prefix", created.prefix)}

                <p className="gambol-hint">
                  A new key can take up to about a minute to start working.
                </p>

                {copiedName && (
                  <p className="gambol-row" role="status">
                    <Icon name="circle-check" small />
                    Copied to clipboard
                  </p>
                )}

                <div className="gambol-row">
                  <button
                    className="gambol-btn gambol-btn-primary gambol-push"
                    type="button"
                    onClick={() => {
                      setCreated(null);
                      setCopiedName(null);
                    }}
                  >
                    <Icon name="check" />
                    I've saved it
                  </button>
                </div>
              </section>
            )}

            {credentials.length > 0 ? (
              <div className="gambol-table-wrap">
                <table className="gambol-table" aria-label="Sync keys">
                  <thead>
                    <tr>
                      <th scope="col">Label</th>
                      <th scope="col" className="gambol-hide-narrow">
                        Access key ID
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
                    {credentials.map((credential) => (
                      <tr key={credential.accessKeyId}>
                        <td className="jivedrive-break">
                          <strong>{credential.label}</strong>
                          <div className="gambol-hide-wide gambol-muted">
                            <small>
                              <code>{credential.accessKeyId}</code>
                            </small>
                          </div>
                          <div className="gambol-hide-wide gambol-muted">
                            <small>
                              Created {formatDate(credential.createdAt)}
                            </small>
                          </div>
                        </td>
                        <td className="gambol-hide-narrow jivedrive-break">
                          <code>{credential.accessKeyId}</code>
                        </td>
                        <td className="gambol-hide-narrow">
                          {formatDate(credential.createdAt)}
                        </td>
                        <td className="jivedrive-table-actions">
                          <button
                            className="gambol-btn gambol-btn-danger-quiet"
                            type="button"
                            aria-label={`Revoke key ${credential.label}`}
                            onClick={() => {
                              setRevokeError(null);
                              setRevoking(credential);
                            }}
                            disabled={revokeBusy}
                          >
                            <Icon name="trash-2" />
                            <span className="gambol-hide-narrow">Revoke</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="gambol-muted">No sync keys yet.</p>
            )}
          </>
        )}
      </div>

      {revoking && (
        <ModalDialog
          role="alertdialog"
          labelledBy="revoke-dialog-title"
          onDismiss={() => {
            if (!revokeBusy) setRevoking(null);
          }}
        >
          <div className="gambol-dialog-header">
            <h2
              className="gambol-dialog-title jivedrive-break"
              id="revoke-dialog-title"
            >
              Revoke {revoking.label}?
            </h2>
          </div>
          <div className="gambol-dialog-body">
            <p>
              The key stops working within a few minutes, and rclone on any
              computer using it stops syncing. Your files are not touched.
            </p>
            {revokeError && (
              <div className="gambol-alert gambol-alert-danger" role="alert">
                <Icon name="circle-alert" />
                <div className="gambol-alert-body">{revokeError}</div>
              </div>
            )}
          </div>
          <div className="gambol-dialog-footer">
            <button
              className="gambol-btn"
              type="button"
              onClick={() => setRevoking(null)}
              disabled={revokeBusy}
            >
              <Icon name="x" />
              Cancel
            </button>
            <button
              className="gambol-btn gambol-btn-danger"
              type="button"
              aria-label="Revoke key"
              aria-busy={revokeBusy ? "true" : undefined}
              onClick={() => void handleRevokeConfirm()}
              disabled={revokeBusy}
            >
              <Icon name="trash-2" />
              {revokeBusy ? "Revoking…" : "Revoke key"}
            </button>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
