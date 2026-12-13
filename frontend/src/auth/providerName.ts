import { useEffect, useState } from "react";
import { getProvider } from "../api/client";

/**
 * The sign-in provider's display name, from `GET /auth/provider`.
 *
 * Null while loading, when the provider publishes no name, and when the
 * request fails, so callers fall back to generic wording. Render it as
 * text only.
 *
 * @returns the provider name, or null
 */
export function useProviderName(): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    getProvider()
      .then((body) => {
        if (cancelled) return;
        const value = typeof body?.name === "string" ? body.name.trim() : "";
        setName(value === "" ? null : value);
      })
      .catch(() => {
        // No name: the generic wording stays.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return name;
}
