import { Navigate, useSearchParams } from "react-router-dom";
import { useSession } from "../auth/sessionContext";
import { DriveIcon } from "../components/icons";

/** Where the sign-in link starts the OpenID Connect flow. */
const SIGN_IN_URL = "/auth/oidc/login";

/**
 * The messages for the error codes the sign-in callback redirects back
 * with (see backend/src/routes/auth.ts).
 */
const SIGN_IN_ERRORS: Record<string, string> = {
  no_account:
    "There is no JiveDrive account for this sign-in. Please ask an administrator to create one.",
  login_expired:
    "Your sign-in expired or was started elsewhere. Please try again.",
  sign_in_cancelled: "Sign-in was cancelled.",
  provider_error:
    "Grimes Private could not complete the sign-in. Please try again.",
  provider_unavailable:
    "Grimes Private is not reachable right now. Please try again shortly.",
  sign_in_failed: "The sign-in could not be verified. Please try again.",
};

/**
 * The message for a sign-in error code.
 *
 * @param code - the `error` query parameter
 * @returns a human-readable message
 */
function signInErrorMessage(code: string): string {
  return SIGN_IN_ERRORS[code] ?? "Sign-in failed. Please try again.";
}

/**
 * Sign-in page.
 *
 * Signing in happens at Grimes Private (Signet), the OpenID provider: the
 * one action is a link to `/auth/oidc/login`, a full-page navigation that
 * sends the browser there and back. A failed sign-in comes back here with
 * an `error` code, shown as an alert above the link so the user can try
 * again (constitution V). A signed-in visitor goes straight to their files.
 *
 * @returns the sign-in element
 */
export function SignIn() {
  const { user, loading } = useSession();
  const [searchParams] = useSearchParams();
  const errorCode = searchParams.get("error");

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
              Use your Grimes Private account to access your files
            </p>

            {errorCode && (
              <p className="alert alert-error" role="alert">
                {signInErrorMessage(errorCode)}
              </p>
            )}

            <a className="btn btn-primary min-h-11 w-full" href={SIGN_IN_URL}>
              Sign in with Grimes Private
            </a>
          </div>
        </section>
      </div>
    </div>
  );
}
