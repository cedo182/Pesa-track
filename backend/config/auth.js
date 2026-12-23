// PesaTrack Authentication Configuration
//
// All sensitive values are loaded from environment variables.
// Never hardcode secrets in this file.

// JWT signing secret — MUST be set via JWT_SECRET environment variable.
// In production, a missing or blank JWT_SECRET causes the server to refuse
// to start rather than silently using a development fallback.
const DEV_FALLBACK_SECRET = "dev-secret-change-in-production";
const isProduction = process.env.NODE_ENV === "production";

const authConfig = {
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  bcryptSaltRounds: parseInt(process.env.BCRYPT_SALT_ROUNDS, 10) || 12,

  // HttpOnly cookie configuration for JWT storage
  cookie: {
    name: "pesatrack_token",
    httpOnly: true,
    // Secure only over HTTPS in production; false in dev (HTTP localhost)
    secure: isProduction,
    // Frontend (3000) and backend (5000) are different ports = cross-origin.
    // SameSite=none required for cross-origin, but requires Secure=true.
    // In development (HTTP), use SameSite=lax with Secure=false.
    sameSite: isProduction ? "none" : "lax",
    path: "/",
    // Max age in milliseconds, aligned with JWT_EXPIRES_IN (default 7 days)
    maxAge: 7 * 24 * 60 * 60 * 1000,
  },
};

/**
 * Validate the JWT secret configuration based on the current environment.
 *
 * Development: missing JWT_SECRET -> warn and use a dev-only fallback.
 * Production: missing, blank, or dev-fallback JWT_SECRET -> throw so the
 * server refuses to start instead of running with a weak or fallback secret.
 * Secret values are never printed to logs.
 */
function validateAuthConfig() {
  const hasSecret =
    typeof authConfig.jwtSecret === "string" &&
    authConfig.jwtSecret.trim() !== "";

  if (isProduction) {
    if (!hasSecret || authConfig.jwtSecret === DEV_FALLBACK_SECRET) {
      throw new Error(
        "FATAL: JWT_SECRET environment variable is required in production. " +
          "Set a strong, unique JWT_SECRET before starting the server. " +
          "Do not use the development fallback secret in production."
      );
    }
    return;
  }

  // Development: allow a fallback so local development works without setup,
  // but make it obvious that it must not be used in production.
  if (!hasSecret) {
    authConfig.jwtSecret = DEV_FALLBACK_SECRET;
    console.warn(
      "WARNING: JWT_SECRET environment variable is not set. " +
        "Using a development-only fallback secret. " +
        "Set JWT_SECRET in production before deploying."
    );
  }
}

validateAuthConfig();

module.exports = { authConfig };
