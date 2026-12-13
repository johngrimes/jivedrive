import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { getMe, postLogout } from "../api/client";
import type { User } from "../api/client";
import { SessionContext } from "./sessionContext";

/** Props of {@link SessionProvider}. */
export interface SessionProviderProps {
  children: ReactNode;
  /**
   * Full-page navigation to another site (the OpenID provider's logout);
   * defaults to `window.location.assign`. Injectable for tests.
   */
  redirect?: (url: string) => void;
}

/**
 * Load the signed-in user once on mount and keep the session state in sync
 * with the server.
 *
 * Reloads keep the session because the session cookie is sent with
 * /auth/me. Signing out clears both the cookie and the local state, then
 * continues to the OpenID provider's logout when the server reports one.
 *
 * @param props - child components and the redirect function
 * @returns the session provider element
 */
export function SessionProvider({
  children,
  redirect = (url) => window.location.assign(url),
}: SessionProviderProps) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const body = await getMe();
      setUser(body.user);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    getMe()
      .then((body) => {
        if (!cancelled) setUser(body.user);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const signOut = useCallback(async () => {
    let result: Awaited<ReturnType<typeof postLogout>>;
    try {
      result = await postLogout();
    } finally {
      setUser(null);
    }
    if (result.endSessionUrl) redirect(result.endSessionUrl);
  }, [redirect]);

  return (
    <SessionContext.Provider value={{ user, loading, refresh, signOut }}>
      {children}
    </SessionContext.Provider>
  );
}
