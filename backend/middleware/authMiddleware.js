// PesaTrack Authentication Middleware
//
// Verifies JWT access tokens from HttpOnly cookies or Authorization header
// and attaches the decoded user identity to req.user.
//
// Usage:
//   router.get("/protected", authenticateToken, (req, res) => {
//     // req.user = { userId, email }
//   });

const jwt = require("jsonwebtoken");
const { authConfig } = require("../config/auth");

/**
 * Parse the Cookie header into a key-value object.
 * No external cookie-parser package is used (package restrictions).
 */
function parseCookies(cookieHeader) {
  if (!cookieHeader) return {};
  return cookieHeader.split(";").reduce((acc, cookie) => {
    const [name, ...valueParts] = cookie.split("=");
    if (!name) return acc;
    acc[name.trim()] = valueParts.join("=").trim();
    return acc;
  }, {});
}

/**
 * Express middleware to authenticate JWT access tokens.
 * Expects token in HttpOnly cookie (primary) or Authorization: Bearer header (fallback).
 */
function authenticateToken(req, res, next) {
  let token = null;

  // Primary: read from HttpOnly cookie
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[authConfig.cookie.name]) {
    token = cookies[authConfig.cookie.name];
  }

  // Fallback: Authorization header (transition period support)
  if (!token) {
    const authHeader = req.headers["authorization"];
    if (authHeader) {
      const parts = authHeader.split(" ");
      if (parts.length === 2 && parts[0] === "Bearer") {
        token = parts[1];
      }
    }
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Access token required",
    });
  }

  try {
    const decoded = jwt.verify(token, authConfig.jwtSecret);

    req.user = {
      userId: decoded.userId,
      email: decoded.email,
      role: decoded.role,
      workspaceId: decoded.workspaceId,
    };

    next();
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      return res.status(401).json({
        success: false,
        message: "Token expired",
      });
    }
    if (err.name === "JsonWebTokenError") {
      return res.status(401).json({
        success: false,
        message: "Invalid token",
      });
    }
    return res.status(401).json({
      success: false,
      message: "Authentication failed",
    });
  }
}

module.exports = { authenticateToken };
