/**
 * "Connected apps" settings section: the apps (e.g. Claude) the signed-in
 * user has allowed to access their drive through the MCP server, each with
 * when it was connected and last used, and a confirmed Revoke that cuts its
 * access immediately. Every action reports success or failure
 * (constitution V). Rendered as a Gambol card holding a list, with a
 * native modal confirmation.
 *
 * Author: John Grimes
 */
import { useEffect, useState } from "react";
import { listConnectedApps, revokeConnectedApp } from "../api/client";
import type { ApiClientError, ConnectedApp } from "../api/client";
import { formatDate } from "../lib/format";
import { Icon } from "./icons";
import { ModalDialog } from "./ModalDialog";

/** Message shown when a request never reached the server. */
const NETWORK_ERROR =
  "Could not reach the server. Check your connection and try again.";

/**
 * Turn an API or network failure into a readable message.
 *
 * @param err - the thrown error
 * @param fallback - the message when the server gave none
 * @returns the message to show
 */
function errorMessage(err: unknown, fallback: string): string {
  const apiError = err as Partial<ApiClientError> | null;
  if (typeof apiError?.status !== "number") return NETWORK_ERROR;
  return apiError.message || fallback;
}

/**
 * The Connected apps settings section.
 *
 * @returns the section element
 */
export function ConnectedApps() {
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [revoking, setRevoking] = useState<ConnectedApp | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listConnectedApps()
      .then((body) => {
        if (!cancelled) setApps(body.grants);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(errorMessage(err, "Could not load your connected apps."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Remove an app from the list and close the confirmation.
   *
   * @param app - the app to drop
   * @param message - the success notice to show
   */
  function dropApp(app: ConnectedApp, message: string): void {
    setApps((current) => current.filter((a) => a.id !== app.id));
    setNotice(message);
    setRevoking(null);
  }

  /** Confirm the pending revocation. */
  async function handleRevokeConfirm(): Promise<void> {
    if (!revoking || revokeBusy) return;
    setRevokeBusy(true);
    setRevokeError(null);
    setNotice(null);
    try {
      await revokeConnectedApp(revoking.id);
      dropApp(
        revoking,
        `Revoked "${revoking.clientName}". It can no longer access your drive.`,
      );
    } catch (err) {
      if ((err as Partial<ApiClientError>)?.code === "not_found") {
        // Already gone (revoked elsewhere): the outcome the user wanted.
        dropApp(revoking, `"${revoking.clientName}" was already disconnected.`);
      } else {
        setRevokeError(errorMessage(err, "Could not revoke the app."));
      }
    } finally {
      setRevokeBusy(false);
    }
  }

  return (
    <section className="gambol-card" aria-labelledby="connected-apps-title">
      <div className="gambol-card-header">
        <h2 className="gambol-card-title" id="connected-apps-title">
          Connected apps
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
            Loading connected apps…
          </div>
        ) : (
          !error &&
          (apps.length > 0 ? (
            <ul className="gambol-list" aria-label="Connected apps">
              {apps.map((app) => (
                <li key={app.id} className="gambol-list-item">
                  <div className="gambol-list-body">
                    <span className="gambol-list-title">{app.clientName}</span>
                    <span className="gambol-list-meta">
                      <span>Connected {formatDate(app.createdAt)}</span>
                      <span>
                        Last used{" "}
                        {app.lastUsedAt ? formatDate(app.lastUsedAt) : "Never"}
                      </span>
                    </span>
                  </div>
                  <div className="gambol-list-actions">
                    <button
                      className="gambol-btn gambol-btn-danger-quiet"
                      type="button"
                      aria-label={`Revoke ${app.clientName}`}
                      onClick={() => {
                        setRevokeError(null);
                        setRevoking(app);
                      }}
                      disabled={revokeBusy}
                    >
                      <Icon name="trash-2" />
                      Revoke
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="gambol-muted jivedrive-break">
              No apps are connected. Add JiveDrive as a connector in Claude
              using {window.location.origin}/mcp.
            </p>
          ))
        )}
      </div>

      {revoking && (
        <ModalDialog
          role="alertdialog"
          labelledBy="revoke-app-dialog-title"
          onDismiss={() => {
            if (!revokeBusy) setRevoking(null);
          }}
        >
          <div className="gambol-dialog-header">
            <h2
              className="gambol-dialog-title jivedrive-break"
              id="revoke-app-dialog-title"
            >
              Revoke {revoking.clientName}?
            </h2>
          </div>
          <div className="gambol-dialog-body">
            <p>
              It loses access to your drive immediately and must be connected
              again to use it. Your files are not touched.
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
              aria-busy={revokeBusy ? "true" : undefined}
              onClick={() => void handleRevokeConfirm()}
              disabled={revokeBusy}
            >
              <Icon name="trash-2" />
              {revokeBusy ? "Revoking…" : "Revoke access"}
            </button>
          </div>
        </ModalDialog>
      )}
    </section>
  );
}
