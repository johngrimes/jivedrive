import { Navigate, useSearchParams } from "react-router-dom";
import { useSession } from "../auth/sessionContext";
import { useProviderName } from "../auth/providerName";
import { DriveIcon } from "../components/icons";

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
      <p className="alert alert-info max-w-md" role="status">
        Checking session...
      </p>
    );
  }
  if (user) {
    return <Navigate to="/files" replace />;
  }

  return (
    <div className="hero w-full">
      <div className="hero-content w-full max-w-md flex-col items-center gap-6 py-4">
        <div className="flex flex-col items-center gap-2 text-center">
          <DriveIcon className="size-12 text-primary" />
          <h1 className="text-3xl font-bold tracking-tight">JiveDrive</h1>
        </div>
        <section
          className="card bg-base-100 w-full shadow-xl"
          aria-label="Sign in"
        >
          <div className="card-body">
            <h2 className="card-title justify-center">Sign in</h2>
            <p className="text-sm opacity-70 text-center">
              {providerName
                ? `Use your ${providerName} account to access your files`
                : "Use your account to access your files"}
            </p>

            {errorCode && (
              <p className="alert alert-error" role="alert">
                {signInErrorMessage(errorCode, providerName)}
              </p>
            )}

            <a
              className="btn btn-primary h-auto min-h-11 w-full py-2 break-words"
              href={SIGN_IN_URL}
            >
              {providerName ? `Sign in with ${providerName}` : "Sign in"}
            </a>
          </div>
        </section>
      </div>
    </div>
  );
}
