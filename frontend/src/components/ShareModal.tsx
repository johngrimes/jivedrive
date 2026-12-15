/**
 * Share modal for a file (T044): expiry select, the generated short link
 * in a readonly input, and a copy button. The link points at the app's
 * own `/s/<token>` endpoint and hides where the file is stored. The
 * token record is stored only until the link expires: links are never
 * listed and cannot be revoked early — they expire on their own.
 *
 * A Gambol dialog: native `gambol-dialog` (a bottom sheet on a phone),
 * the link in a `gambol-input-group` with an attached copy button that
 * shows `data-state="copied"` and "Copied" for two seconds after copying.
 *
 * Author: John Grimes
 */
import { useEffect, useState } from "react";
import { postShareUrl } from "../api/client";
import type { ApiClientError, FileEntry, Space } from "../api/client";
import { Icon } from "./icons";
import { ModalDialog } from "./ModalDialog";

/** Expiry choices per the contract's expiresIn enum. */
const EXPIRY_OPTIONS = [
  { value: "1h", label: "1 hour" },
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days (default)" },
  { value: "30d", label: "30 days" },
] as const;

/** How long the copy button reads "Copied" after a copy, in milliseconds. */
const COPIED_MS = 2000;

/** A valid share expiry value. */
export type ShareExpiresIn = (typeof EXPIRY_OPTIONS)[number]["value"];

/** Props for {@link ShareModal}. */
export interface ShareModalProps {
  /** The file being shared. */
  file: FileEntry;
  /**
   * The space the file lives in (R9). Defaults to the caller's own space;
   * in a shared space the key is mount-relative and the generated link is
   * a timed anonymous grant of content the recipient can already download.
   */
  space?: Space;
  /** Close the modal without further action. */
  onClose: () => void;
}

/**
 * Share modal: expiry select, generated link and copy button.
 *
 * @param props - the file being shared and a close callback
 * @returns the share dialog element
 */
export function ShareModal({ file, space = "own", onClose }: ShareModalProps) {
  const [expiresIn, setExpiresIn] = useState<ShareExpiresIn>("7d");
  /** The generated link and the expiry it was signed for. */
  const [link, setLink] = useState<{
    url: string;
    expiresIn: ShareExpiresIn;
    /** The expiry the link was actually signed for (ISO 8601). */
    expiresAt: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Whether the copy button shows its copied state. */
  const [copied, setCopied] = useState(false);
  /** Whether the "Link copied" status message shows. */
  const [copyReported, setCopyReported] = useState(false);

  // The link is shown only when it matches the current selection, so
  // changing the expiry immediately shows the generating state and the
  // effect below fetches the link for the new lifetime.
  const loading = link?.expiresIn !== expiresIn;

  useEffect(() => {
    let cancelled = false;
    postShareUrl(file.key, expiresIn, space)
      .then(({ url, expiresAt }) => {
        if (!cancelled) setLink({ url, expiresIn, expiresAt });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const apiError = err as ApiClientError;
          setError(
            apiError?.message ??
              `Could not generate a link for "${file.name}".`,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [file.key, expiresIn, space, file.name]);

  // The copy button reverts to "Copy link" shortly after a copy.
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  /**
   * Copy the generated link to the clipboard.
   */
  async function handleCopy(): Promise<void> {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setCopyReported(true);
    } catch {
      setError("Could not copy the link. Select it and copy it manually.");
    }
  }

  return (
    <ModalDialog labelledBy="share-dialog-title" onDismiss={onClose}>
      <div className="gambol-dialog-header">
        <h2
          id="share-dialog-title"
          className="gambol-dialog-title jivedrive-break-anywhere"
        >
          Share {file.name}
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
          <label className="gambol-label" htmlFor="share-expiry">
            Link expires in
          </label>
          <select
            id="share-expiry"
            className="gambol-input"
            value={expiresIn}
            onChange={(event) => {
              setExpiresIn(event.target.value as ShareExpiresIn);
              setError(null);
              setCopied(false);
              setCopyReported(false);
            }}
            disabled={loading}
          >
            {EXPIRY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        <div className="gambol-field">
          <label className="gambol-label" htmlFor="share-link">
            Share link
          </label>
          {loading ? (
            <div className="gambol-row" role="status">
              <span className="gambol-spinner" aria-hidden="true"></span>
              Generating link…
            </div>
          ) : (
            <div className="gambol-input-group">
              <input
                id="share-link"
                className="gambol-input"
                type="text"
                readOnly
                value={link?.url ?? ""}
              />
              <button
                className="gambol-btn"
                type="button"
                onClick={() => void handleCopy()}
                data-state={copied ? "copied" : undefined}
              >
                <Icon name={copied ? "check" : "copy"} />
                {copied ? "Copied" : "Copy link"}
              </button>
            </div>
          )}
          {link && !loading && (
            <span className="gambol-hint" role="status">
              Link expires {new Date(link.expiresAt).toLocaleString()}
            </span>
          )}
        </div>

        <p className="gambol-muted">
          Anyone with this link can download the file until it expires. Links
          cannot be listed or revoked early - they expire on their own.
        </p>

        <div
          className={error ? "gambol-alert gambol-alert-danger" : undefined}
          role="alert"
        >
          {error && (
            <>
              <Icon name="circle-alert" />
              <div className="gambol-alert-body">{error}</div>
            </>
          )}
        </div>
        <div
          className={
            copyReported ? "gambol-alert gambol-alert-success" : undefined
          }
          role="status"
        >
          {copyReported && (
            <>
              <Icon name="circle-check" />
              <div className="gambol-alert-body">Link copied to clipboard</div>
            </>
          )}
        </div>
      </div>
      <div className="gambol-dialog-footer">
        <button
          className="gambol-btn gambol-btn-primary"
          type="button"
          onClick={onClose}
        >
          <Icon name="check" />
          Done
        </button>
      </div>
    </ModalDialog>
  );
}
