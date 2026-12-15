import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { startRegistration } from "@simplewebauthn/browser";
import { postRegisterOptions, postRegisterVerify } from "../api/client";
import type { ApiClientError, RegisterOptionsResponse } from "../api/client";
import { useSession } from "../auth/sessionContext";
import { Icon } from "../components/icons";
import { AuthFrame } from "./SignIn";

/**
 * Register page: claims a registration token from the URL and creates the
 * passkey. The token is an invite token (new user, or re-enrollment after
 * an admin passkey reset) or the bootstrap enrollment token (provisioned
 * admin) — both paths land here. The username, bucket and prefix come from
 * the token's target account and are shown read-only. Completing the
 * ceremony signs the user in. It renders in Gambol's auth page frame.
 *
 * Author: John Grimes
 *
 * @returns the register page element
 */
export function Register() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const [invite, setInvite] = useState<RegisterOptionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(token !== "");
  const { refresh } = useSession();
  const navigate = useNavigate();

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    postRegisterOptions(token)
      .then((body) => {
        if (!cancelled) setInvite(body);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const apiError = err as ApiClientError;
          if (apiError?.code === "invite_expired") {
            setError("This invite has expired. Ask the admin to re-send it.");
          } else if (apiError?.code === "invite_claimed") {
            setError("This invite has already been used.");
          } else {
            setError(apiError?.message ?? "This invite is not valid.");
          }
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  /**
   * Create the passkey and verify registration with the server.
   */
  async function handleCreatePasskey(): Promise<void> {
    if (!invite) return;
    setError(null);
    setBusy(true);
    try {
      const credential = await startRegistration({
        optionsJSON: invite.options,
      });
      await postRegisterVerify({ token, credential });
      await refresh();
      navigate("/files", { replace: true });
    } catch (err) {
      const apiError = err as ApiClientError;
      if (apiError?.code === "invite_expired") {
        setError("This invite has expired. Ask the admin to re-send it.");
      } else if (apiError?.code === "invite_claimed") {
        setError("This invite has already been used.");
      } else {
        setError(
          apiError?.code
            ? apiError.message
            : "The passkey prompt was cancelled or failed. Try again.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame tagline="Register your passkey to access your private space.">
      <section className="gambol-card" aria-labelledby="register-title">
        <div className="gambol-card-header">
          <h2 className="gambol-card-title" id="register-title">
            Register your passkey
          </h2>
          <p>Set up your passkey for JiveDrive</p>
        </div>
        <div className="gambol-card-body">
          <div role="status">
            {loading && (
              <div className="gambol-alert gambol-alert-info">
                <Icon name="info" />
                <div className="gambol-alert-body">
                  Checking your registration…
                </div>
              </div>
            )}
          </div>
          <div role="alert">
            {!token && !loading && !invite && (
              <div className="gambol-alert gambol-alert-danger">
                <Icon name="circle-alert" />
                <div className="gambol-alert-body">
                  This link is missing a registration token. Open the full link
                  to register.
                </div>
              </div>
            )}
            {!loading && error && (
              <div className="gambol-alert gambol-alert-danger">
                <Icon name="circle-alert" />
                <div className="gambol-alert-body">{error}</div>
              </div>
            )}
          </div>

          {!loading && !invite && (!token || error) && (
            <Link className="gambol-btn gambol-btn-block" to="/">
              Back to sign in
            </Link>
          )}

          {!loading && invite && (
            <>
              <div className="gambol-field">
                <label className="gambol-label" htmlFor="invite-username">
                  Your username
                </label>
                <input
                  id="invite-username"
                  className="gambol-input"
                  type="text"
                  value={invite.username}
                  aria-describedby="invite-username-hint"
                  readOnly
                />
                <span className="gambol-hint" id="invite-username-hint">
                  Assigned to your account.
                </span>
              </div>

              <div className="gambol-field">
                <span className="gambol-label">Storage space</span>
                <div className="gambol-cluster">
                  <span className="gambol-badge gambol-badge-outline">
                    Bucket: {invite.bucket}
                  </span>
                  <span className="gambol-badge gambol-badge-outline">
                    Prefix: {invite.prefix}
                  </span>
                </div>
                <span className="gambol-hint">
                  Your files are stored in this space.
                </span>
              </div>

              <button
                className="gambol-btn gambol-btn-primary gambol-btn-lg gambol-btn-block"
                type="button"
                onClick={() => void handleCreatePasskey()}
                disabled={busy}
                aria-busy={busy || undefined}
              >
                Create passkey
              </button>
            </>
          )}
        </div>
      </section>
    </AuthFrame>
  );
}
