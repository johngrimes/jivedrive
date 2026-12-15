import { Link, Outlet, useNavigate } from "react-router-dom";
import { useSession } from "../auth/sessionContext";
import { Icon } from "./icons";

/**
 * Application shell (Gambol top-bar app shell): a skip link, a sticky top
 * bar with the brand, the Settings link (every signed-in user) and the
 * username button that signs out, showing the sign-in state on every page,
 * with the routed page inside the single `<main id="main">` below (T035).
 *
 * The Settings and username buttons drop their text when the bar is
 * narrower than 48rem (`gambol-btn-label-narrow`), keeping their icons and
 * accessible names, so the bar fits a 320px viewport.
 *
 * Author: John Grimes
 */
export function AppShell() {
  const { user, loading, signOut } = useSession();
  const navigate = useNavigate();

  /**
   * Sign out and return to the sign-in page.
   */
  async function handleSignOut(): Promise<void> {
    await signOut();
    navigate("/", { replace: true });
  }

  return (
    <>
      <a className="gambol-skip-link" href="#main">
        Skip to content
      </a>
      <div className="gambol-shell">
        <header className="gambol-topbar">
          <Link to="/" className="gambol-brand">
            <span className="gambol-brand-mark">
              <Icon name="hard-drive" />
            </span>
            JiveDrive
          </Link>
          <div className="gambol-topbar-actions jivedrive-topbar-actions">
            {loading ? (
              <span className="gambol-row gambol-muted" role="status">
                <span className="gambol-spinner" aria-hidden="true"></span>
                Checking session…
              </span>
            ) : user ? (
              <>
                <Link
                  className="gambol-btn gambol-btn-quiet gambol-btn-label-narrow"
                  to="/settings"
                  aria-label="Settings"
                >
                  <Icon name="settings" />
                  <span>Settings</span>
                </Link>
                <button
                  className="gambol-btn gambol-btn-quiet jivedrive-user-button"
                  type="button"
                  title="Click to sign out"
                  aria-label={user.username}
                  onClick={() => void handleSignOut()}
                >
                  <Icon name="user" />
                  <span className="gambol-truncate">{user.username}</span>
                </button>
              </>
            ) : (
              <Link className="gambol-btn gambol-btn-quiet" to="/">
                Sign in
              </Link>
            )}
          </div>
        </header>
        <main className="gambol-shell-main" id="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </>
  );
}
