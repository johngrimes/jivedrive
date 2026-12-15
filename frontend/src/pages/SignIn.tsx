/**
 * Sign-in page in Gambol's auth page layout.
 *
 * Author: John Grimes
 */
import { useState } from "react";
import type { ReactNode } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { startAuthentication } from "@simplewebauthn/browser";
import { postLoginOptions, postLoginVerify } from "../api/client";
import type { ApiClientError } from "../api/client";
import { useSession } from "../auth/sessionContext";
import { Icon } from "../components/icons";

/** Props of {@link AuthFrame}. */
export interface AuthFrameProps {
  /** The line under the JiveDrive heading. */
  tagline: string;
  /** The card (or cards) below the brand. */
  children: ReactNode;
}

/**
 * The Gambol auth page frame: the enlarged brand mark, JiveDrive as the hero
 * `h1` and a tagline above a centred card. It renders inside AppShell's
 * `<main>` below the top bar, so it is a plain container, not a `<main>`.
 *
 * @param props - the tagline and the card content
 * @returns the auth frame element
 */
export function AuthFrame({ tagline, children }: AuthFrameProps) {
  return (
    <div className="jivedrive-auth">
      <div className="gambol-auth-panel">
        <div className="gambol-auth-brand">
          <span className="gambol-brand-mark">
            <Icon name="hard-drive" />
          </span>
          <h1>JiveDrive</h1>
          <p>{tagline}</p>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Props of {@link SignIn}. */
export interface SignInProps {
  /**
   * Where to go once signed in, e.g. "/authorize?request=abc" when the
   * sign-in is embedded in the OAuth consent page. Defaults to "/files".
   */
  returnTo?: string;
  /** The line under the JiveDrive heading. */
  tagline?: string;
}

/**
 * Sign-in page.
 *
 * The only sign-in action is a username-less passkey assertion: "Sign in
 * with passkey" completes the ceremony with zero text entry and the server
 * resolves the user from the asserted credential (US1, FR-001/FR-002).
 * First-passkey enrollment is token-gated only and happens on the
 * Register page via a full invite link; a username alone can never claim
 * an account (FR-001).
 *
 * @param props - where to land after signing in, and the tagline
 * @returns the sign-in element
 */
export function SignIn({
  returnTo = "/files",
  tagline = "Use your passkey to access your files",
}: SignInProps = {}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { user, loading, refresh } = useSession();
  const navigate = useNavigate();

  if (loading) {
    return (
      <div className="jivedrive-auth">
        <p className="gambol-muted" role="status">
          Checking session…
        </p>
      </div>
    );
  }
  if (user) {
    // A signed-in user visiting the sign-in page goes straight on: to the
    // file browser by default (spec US1 scenario 1).
    return <Navigate to={returnTo} replace />;
  }

  /**
   * Show a human-readable message for a failed username-less sign-in.
   *
   * @param err - the thrown error
   */
  function showSignInError(err: unknown): void {
    const apiError = err as ApiClientError;
    if (apiError?.code === "challenge_expired") {
      setError("Your sign-in request expired. Try again.");
    } else if (apiError?.code === "authentication_failed") {
      setError("This passkey could not be verified. Try again.");
    } else if (apiError?.code) {
      setError(apiError.message);
    } else {
      // Ceremony failure (prompt cancelled, no passkeys): the button is
      // re-enabled for a retry; new users register via a full invite link.
      setError("The passkey prompt was cancelled or failed. Try again.");
    }
  }

  /**
   * Sign in with a passkey, username-less: fetch bodyless options, run
   * the assertion ceremony, verify with the requestId, then go to
   * `returnTo` signed in.
   */
  async function handlePasskeySignIn(): Promise<void> {
    setError(null);
    setBusy(true);
    try {
      const { requestId, options } = await postLoginOptions();
      const credential = await startAuthentication({
        optionsJSON: options,
      });
      await postLoginVerify(requestId, credential);
      await refresh();
      navigate(returnTo, { replace: true });
    } catch (err) {
      showSignInError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthFrame tagline={tagline}>
      <section className="gambol-card" aria-labelledby="sign-in-title">
        <div className="gambol-card-header">
          <h2 className="gambol-card-title" id="sign-in-title">
            Sign in
          </h2>
        </div>
        <div className="gambol-card-body">
          <div role="status">
            {busy && (
              <div className="gambol-alert gambol-alert-info">
                <Icon name="info" />
                <div className="gambol-alert-body">
                  Waiting for your passkey…
                </div>
              </div>
            )}
          </div>
          <div role="alert">
            {error && (
              <div className="gambol-alert gambol-alert-danger">
                <Icon name="circle-alert" />
                <div className="gambol-alert-body">{error}</div>
              </div>
            )}
          </div>
          <button
            className="gambol-btn gambol-btn-primary gambol-btn-lg gambol-btn-block"
            type="button"
            onClick={() => void handlePasskeySignIn()}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            Sign in with passkey
          </button>
        </div>
      </section>
    </AuthFrame>
  );
}
