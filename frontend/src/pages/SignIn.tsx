/**
 * Sign-in page in Gambol's auth page layout.
 *
 * Author: John Grimes
 */
import type { ReactNode } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useSession } from "../auth/sessionContext";
import { useProviderName } from "../auth/providerName";
import { Icon } from "../components/icons";

/** Where the sign-in link starts the OpenID Connect flow. */
const SIGN_IN_URL = "/auth/oidc/login";

/**
 * The messages for the error codes the sign-in callback redirects back
 * with (see backend/src/routes/auth.ts) that do not name the provider.
 */
const SIGN_IN_ERRORS: Record<string, string> = {
  no_account:
    "There is no JiveDrive account for this sign-in. Please ask an administrator to create one.",
  login_expired:
    "Your sign-in expired or was started elsewhere. Please try again.",
  sign_in_cancelled: "Sign-in was cancelled.",
  sign_in_failed: "The sign-in could not be verified. Please try again.",
};

/**
 * The message for a sign-in error code.
 *
 * @param code - the `error` query parameter
 * @param providerName - the provider's display name, or null
 * @returns a human-readable message
 */
function signInErrorMessage(code: string, providerName: string | null): string {
  const provider = providerName ?? "The sign-in service";
  if (code === "provider_error") {
    return `${provider} could not complete the sign-in. Please try again.`;
  }
  if (code === "provider_unavailable") {
    return `${provider} is not reachable right now. Please try again shortly.`;
  }
  return SIGN_IN_ERRORS[code] ?? "Sign-in failed. Please try again.";
}

/** Props of {@link AuthFrame}. */
export interface AuthFrameProps {
  /** The line under the JiveDrive heading. */
  tagline: string;
  /** The card below the brand. */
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

/**
 * Sign-in page.
 *
 * Signing in happens at the OpenID provider (Signet): the one action is a
 * link to `/auth/oidc/login`, a full-page navigation that sends the
 * browser there and back. A failed sign-in comes back here with an `error`
 * code, shown as an alert above the link so the user can try again
 * (constitution V). A signed-in visitor goes straight to their files.
 *
 * The provider is named when it publishes a display name (see
 * `useProviderName`); until then, or without one, the wording is generic
 * and the link works all the same.
 *
 * @returns the sign-in element
 */
export function SignIn() {
  const { user, loading } = useSession();
  const [searchParams] = useSearchParams();
  const errorCode = searchParams.get("error");
  const providerName = useProviderName();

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
    return <Navigate to="/files" replace />;
  }

  return (
    <AuthFrame
      tagline={
        providerName
          ? `Use your ${providerName} account to access your files`
          : "Use your account to access your files"
      }
    >
      <section className="gambol-card" aria-labelledby="sign-in-title">
        <div className="gambol-card-header">
          <h2 className="gambol-card-title" id="sign-in-title">
            Sign in
          </h2>
        </div>
        <div className="gambol-card-body">
          {errorCode && (
            <div className="gambol-alert gambol-alert-danger" role="alert">
              <Icon name="circle-alert" />
              <div className="gambol-alert-body">
                {signInErrorMessage(errorCode, providerName)}
              </div>
            </div>
          )}
          <a
            className="gambol-btn gambol-btn-primary gambol-btn-lg gambol-btn-block"
            href={SIGN_IN_URL}
          >
            {providerName ? `Sign in with ${providerName}` : "Sign in"}
          </a>
        </div>
      </section>
    </AuthFrame>
  );
}
