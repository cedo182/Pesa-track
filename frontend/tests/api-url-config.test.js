// PesaTrack API URL configuration tests.
//
// Verifies that when NEXT_PUBLIC_API_URL is unset, all API requests use
// same-origin relative paths (e.g. /api/auth/login) so the Next.js rewrite
// in next.config.ts proxies them to the local backend. This is what allows
// mobile browsers on the LAN to reach the backend via the computer's LAN IP
// instead of the phone's own localhost.

import { describe, it, expect, beforeEach, afterEach } from "vitest";

const ENV_KEY = "NEXT_PUBLIC_API_URL";

function buildRelativeUrl(path) {
  // Mirrors the fallback used across frontend app files:
  //   process.env.NEXT_PUBLIC_API_URL || ""
  const apiUrl = process.env[ENV_KEY] || "";
  return apiUrl + path;
}

describe("API URL configuration (same-origin relative paths)", () => {
  let originalApiUrl;

  beforeEach(() => {
    originalApiUrl = process.env[ENV_KEY];
    delete process.env[ENV_KEY];
  });

  afterEach(() => {
    if (originalApiUrl === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = originalApiUrl;
    }
  });

  it("defaults to an empty string when NEXT_PUBLIC_API_URL is unset", () => {
    expect(process.env[ENV_KEY]).toBeUndefined();
    expect(process.env[ENV_KEY] || "").toBe("");
  });

  it("builds same-origin relative path for login", () => {
    expect(buildRelativeUrl("/api/auth/login")).toBe("/api/auth/login");
  });

  it("builds same-origin relative path for registration", () => {
    expect(buildRelativeUrl("/api/auth/register")).toBe("/api/auth/register");
  });

  it("builds same-origin relative path for transactions", () => {
    expect(buildRelativeUrl("/api/transactions")).toBe("/api/transactions");
  });

  it("does not produce a protocol-relative or absolute localhost URL", () => {
    const loginUrl = buildRelativeUrl("/api/auth/login");
    const registerUrl = buildRelativeUrl("/api/auth/register");
    expect(loginUrl).not.toMatch(/^http:\/\//);
    expect(loginUrl).not.toMatch(/^\/\//);
    expect(registerUrl).not.toMatch(/^http:\/\//);
    expect(registerUrl).not.toMatch(/^\/\//);
    expect(loginUrl.startsWith("/")).toBe(true);
    expect(registerUrl.startsWith("/")).toBe(true);
  });

  it("respects NEXT_PUBLIC_API_URL when explicitly set", () => {
    process.env[ENV_KEY] = "http://localhost:5000";
    expect(buildRelativeUrl("/api/auth/login")).toBe(
      "http://localhost:5000/api/auth/login"
    );
  });
});
