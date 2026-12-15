/**
 * Settings page (Gambol settings page layout): a narrow page with one card
 * per group - "Administration" with a "Manage users" link to /admin for
 * admins only, then "Sync with rclone" and "Connected apps" for every
 * signed-in user.
 *
 * Signed-out visitors are redirected to sign in.
 *
 * Author: John Grimes
 */
import { Link, Navigate } from "react-router-dom";
import { useSession } from "../auth/sessionContext";
import { SyncCredentials } from "../components/SyncCredentials";
import { ConnectedApps } from "../components/ConnectedApps";
import { Icon } from "../components/icons";

/**
 * Settings page.
 *
 * @returns the settings element
 */
export function SettingsPage() {
  const { user, loading } = useSession();

  if (loading) {
    return (
      <div className="gambol-page gambol-page-narrow">
        <div className="gambol-row gambol-muted" role="status">
          <span className="gambol-spinner" aria-hidden="true"></span>
          Loading…
        </div>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/" replace />;
  }

  return (
    <div className="gambol-page gambol-page-narrow">
      <div className="gambol-page-header">
        <h1 className="gambol-page-title">Settings</h1>
      </div>

      {user.isAdmin && (
        <section className="gambol-card" aria-labelledby="admin-title">
          <div className="gambol-card-header">
            <h2 className="gambol-card-title" id="admin-title">
              Administration
            </h2>
          </div>
          <div className="gambol-card-body">
            <div>
              <Link className="gambol-btn" to="/admin">
                <Icon name="users" />
                Manage users
              </Link>
            </div>
          </div>
        </section>
      )}

      <SyncCredentials />
      <ConnectedApps />
    </div>
  );
}
