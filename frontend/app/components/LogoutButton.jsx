"use client";

import { useState, useCallback } from "react";
import { useAuth } from "../lib/auth";
import { useRouter } from "next/navigation";
import { Button } from "./Button";

/**
 * LogoutButton — reusable, accessible logout control.
 *
 * Reuses the existing AuthProvider.logout() (which clears frontend auth
 * state, localStorage profile data, and the backend HttpOnly session cookie
 * via POST /api/auth/logout). After logout completes, redirects to /login.
 *
 * Prevents repeated clicks while logout is in flight via a loading state
 * and the native disabled attribute.
 */
export function LogoutButton({ className }) {
  const { logout, isAuthenticated } = useAuth();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = useCallback(
    async (e) => {
      e.preventDefault();
      if (loggingOut) return;
      setLoggingOut(true);
      try {
        await logout();
      } finally {
        setLoggingOut(false);
      }
      router.push("/login");
    },
    [logout, loggingOut, router]
  );

  // Not rendered on unauthenticated pages (login/register).
  if (!isAuthenticated) return null;

  return (
    <Button
      variant="outline"
      className={`logout-button ${className || ""}`}
      onClick={handleLogout}
      disabled={loggingOut}
    >
      {loggingOut ? "Signing out…" : "Logout"}
    </Button>
  );
}

export default LogoutButton;
