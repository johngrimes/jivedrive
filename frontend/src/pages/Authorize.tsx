/**
 * OAuth consent page (`/authorize?request=<id>`): where `/oauth/authorize`
 * sends the browser when an app such as Claude asks to access the user's
 * drive through the MCP server.
 *
 * A signed-out visitor signs in with a passkey here and stays on the same
 * URL. The signed-in user sees the app's self-declared name, the host it
 * returns to, who they are signed in as, and exactly what the app can and
 * cannot do, then Allows or Denies. Either decision sends the browser back
 * to the app; expired requests and failures are explained (constitution V).
 * Every state renders as a Gambol consent card in the auth page frame.
 *
 * Author: John Grimes
 */
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import {
  decideAuthorizationRequest,
  getAuthorizationRequest,
} from "../api/client";
import type {
  ApiClientError,
  AuthorizationDecision,
  AuthorizationRequest,
} from "../api/client";
import { useSession } from "../auth/sessionContext";
import { Icon } from "../components/icons";
import { SignIn } from "./SignIn";

/** Message shown when a request never reached the server. */
const NETWORK_ERROR =
  "Could not reach the server. Check your connection and try again.";

/** Message shown for an unknown, expired or already decided request. */
const EXPIRED_MESSAGE =
  "This authorization request has expired or was already used. Return to the app and try connecting again.";

/** What an approved app can do, in the order shown. */
const CAPABILITIES = [
  "List, search and read files",
  "Create folders",
  "Write new files, and replace existing files when asked",
  "Move files",
  "Create public share links to files",
];

/** The consent request's loading state. */
type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; request: AuthorizationRequest }
  | { kind: "expired" }
  | { kind: "error"; message: string };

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

/** The Gambol consent card, centred in the auth frame, for every state. */
function ConsentCard({ children }: { children: ReactNode }) {
  return (
    <div className="jivedrive-auth">
      <section
        className="gambol-card gambol-consent"
        aria-label="Connect an app"
      >
        <div className="gambol-card-body">{children}</div>
      </section>
    </div>
  );
}

/** The explanation for an unusable request. */
function ExpiredRequest() {
  return (
    <ConsentCard>
      <div className="gambol-alert gambol-alert-warning" role="alert">
        <Icon name="triangle-alert" />
        <div className="gambol-alert-body">{EXPIRED_MESSAGE}</div>
      </div>
    </ConsentCard>
  );
}

/** Props of {@link Consent}. */
interface ConsentProps {
  /** The authorization request id from the URL. */
  requestId: string;
  /** The signed-in user's username. */
  username: string;
}

/**
 * Load one authorization request and let the signed-in user decide it.
 *
 * @param props - the request id and the signed-in username
 * @returns the consent element
 */
function Consent({ requestId, username }: ConsentProps) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [deciding, setDeciding] = useState<AuthorizationDecision | null>(null);
  const [decideError, setDecideError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAuthorizationRequest(requestId)
      .then((request) => {
        if (!cancelled) setState({ kind: "ready", request });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState(
          (err as Partial<ApiClientError> | null)?.code === "not_found"
            ? { kind: "expired" }
            : {
                kind: "error",
                message: errorMessage(
                  err,
                  "Could not load this authorization request.",
                ),
              },
        );
      });
    return () => {
      cancelled = true;
    };
  }, [requestId, attempt]);

  /**
   * Send the decision, then hand the browser back to the app. The buttons
   * stay disabled while the browser leaves; a failure re-enables them.
   *
   * @param decision - "approve" or "deny"
   */
  async function handleDecision(
    decision: AuthorizationDecision,
  ): Promise<void> {
    if (deciding) return;
    setDeciding(decision);
    setDecideError(null);
    try {
      const { redirectTo } = await decideAuthorizationRequest(
        requestId,
        decision,
      );
      window.location.assign(redirectTo);
    } catch (err) {
      setDeciding(null);
      if ((err as Partial<ApiClientError> | null)?.code === "not_found") {
        setState({ kind: "expired" });
      } else {
        setDecideError(
          errorMessage(err, "Could not complete your decision. Try again."),
        );
      }
    }
  }

  if (state.kind === "loading") {
    return (
      <ConsentCard>
        <p className="gambol-row gambol-muted" role="status">
          <span className="gambol-spinner" aria-hidden="true"></span>
          Loading the request…
        </p>
      </ConsentCard>
    );
  }
  if (state.kind === "expired") {
    return <ExpiredRequest />;
  }
  if (state.kind === "error") {
    return (
      <ConsentCard>
        <div className="gambol-alert gambol-alert-danger" role="alert">
          <Icon name="circle-alert" />
          <div className="gambol-alert-body">{state.message}</div>
        </div>
        <button
          className="gambol-btn gambol-btn-block"
          type="button"
          onClick={() => {
            setState({ kind: "loading" });
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </ConsentCard>
    );
  }

  const { request } = state;
  return (
    <ConsentCard>
      <div className="gambol-consent-app">
        <span className="gambol-avatar gambol-avatar-lg" aria-hidden="true">
          {request.clientName.charAt(0)}
        </span>
        <div>
          <h1>
            {request.clientName} <span>wants to access your JiveDrive</span>
          </h1>
          <span className="gambol-muted">
            <small>
              Signed in as <strong>{username}</strong>
            </small>
          </span>
        </div>
      </div>
      <p>
        After you decide, you return to <strong>{request.redirectHost}</strong>.
      </p>

      <p>
        If you allow it, it can do the following in your drive and in folders
        shared with you:
      </p>
      <ul className="gambol-consent-list">
        {CAPABILITIES.map((capability) => (
          <li key={capability}>
            <Icon name="check" />
            <span>{capability}</span>
          </li>
        ))}
      </ul>
      <p>
        <strong>It cannot delete files.</strong>
      </p>

      <div className="gambol-alert gambol-alert-warning">
        <Icon name="triangle-alert" />
        <div className="gambol-alert-body">
          The name above is chosen by the app itself. Only allow apps you trust.
          You can disconnect it at any time in Settings.
        </div>
      </div>

      <div role="status">
        {deciding && (
          <div className="gambol-alert gambol-alert-info">
            <Icon name="info" />
            <div className="gambol-alert-body">
              {deciding === "approve" ? "Connecting…" : "Returning to the app…"}
            </div>
          </div>
        )}
      </div>
      <div role="alert">
        {decideError && (
          <div className="gambol-alert gambol-alert-danger">
            <Icon name="circle-alert" />
            <div className="gambol-alert-body">{decideError}</div>
          </div>
        )}
      </div>

      <div className="gambol-consent-actions">
        <button
          className="gambol-btn"
          type="button"
          onClick={() => void handleDecision("deny")}
          disabled={deciding !== null}
          aria-busy={deciding === "deny" || undefined}
        >
          <Icon name="x" />
          Deny
        </button>
        <button
          className="gambol-btn gambol-btn-primary"
          type="button"
          onClick={() => void handleDecision("approve")}
          disabled={deciding !== null}
          aria-busy={deciding === "approve" || undefined}
        >
          <Icon name="check" />
          Allow
        </button>
      </div>
    </ConsentCard>
  );
}

/**
 * The OAuth consent page. Signed-out visitors see the passkey sign-in and
 * come back to this same URL once signed in.
 *
 * @returns the consent page element
 */
export function AuthorizePage() {
  const { user, loading } = useSession();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const requestId = searchParams.get("request");

  if (loading || !user) {
    // SignIn shows the session check while the session loads.
    return (
      <SignIn
        returnTo={location.pathname + location.search}
        tagline="Sign in to review an app's request to access your JiveDrive."
      />
    );
  }
  if (!requestId) {
    return <ExpiredRequest />;
  }
  return (
    <Consent key={requestId} requestId={requestId} username={user.username} />
  );
}
