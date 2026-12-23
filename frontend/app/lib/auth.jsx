"use client";

import { createContext, useContext, useState, useEffect, useCallback } from "react";

import {
  ROLE_HIERARCHY,
  getUserId,
  canCreate,
  canModifyRecord,
  canContributeToGoal,
} from "./auth-helpers";

export { ROLE_HIERARCHY, getUserId, canCreate, canModifyRecord, canContributeToGoal };

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

const USER_KEY = "pesatrack_user";

const AuthContext = createContext(null);

/**
 * AuthProvider manages authentication state using HttpOnly cookies.
 *
 * The JWT access token is stored in an HttpOnly cookie set by the backend,
 * so it is never accessible to JavaScript and protected from XSS.
 * The user profile (non-sensitive) is kept in localStorage for UI convenience.
 *
 * Session restoration happens automatically via the browser sending the
 * HttpOnly cookie on every request to the backend.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // Restore user profile from localStorage on mount.
  // The JWT token itself is NOT stored in localStorage — it lives in an
  // HttpOnly cookie and is sent automatically by the browser on requests.
  useEffect(() => {
    try {
      const storedUser = localStorage.getItem(USER_KEY);
      if (storedUser) {
        setUser(JSON.parse(storedUser));
      }
    } catch (err) {
      // ignore malformed localStorage data
    } finally {
      setLoading(false);
    }
  }, []);

  const login = useCallback((newUser) => {
    setUser(newUser);
    try {
      localStorage.setItem(USER_KEY, JSON.stringify(newUser));
    } catch (err) {
      // localStorage may be blocked in private browsing mode
    }
  }, []);

  const logout = useCallback(async () => {
    setUser(null);
    try {
      localStorage.removeItem(USER_KEY);
    } catch (err) {
      // ignore
    }

    // Notify the backend to clear the session cookie
    try {
      await fetch(`${API_URL}/api/auth/logout`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
      });
    } catch (err) {
      // Backend may be unreachable; client-side state is already cleared
    }

    // Notify other tabs/windows to log out as well (non-sensitive flag only)
    try {
      localStorage.setItem(
        "pesatrack_logout",
        JSON.stringify({ ts: Date.now() })
      );
    } catch (err) {
      // ignore
    }
  }, []);

  // Listen for logout events from other tabs/windows
  useEffect(() => {
    const handleStorage = (e) => {
      if (e.key === "pesatrack_logout") {
        setUser(null);
        try {
          localStorage.removeItem(USER_KEY);
        } catch (err) {
          // ignore
        }
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  /**
   * fetch wrapper that sends credentials (HttpOnly cookies) with every request
   * and handles 401 responses by logging the user out.
   * No Authorization header is used — the token is in an HttpOnly cookie.
   */
  const apiFetch = useCallback(async (url, options = {}) => {
    const isAbsolute = /^https?:\/\//i.test(url);
    const finalUrl = isAbsolute ? url : `${API_URL}${url}`;

    const headers = {
      "Content-Type": "application/json",
      ...options.headers,
    };

    const response = await fetch(finalUrl, {
      ...options,
      headers,
      credentials: "include",
    });

    if (response.status === 401) {
      logout();
      throw new Error("Session expired. Please log in again.");
    }

    return response;
  }, [logout]);

  const value = {
    user,
    loading,
    isAuthenticated: !!user,
    login,
    logout,
    apiFetch,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
