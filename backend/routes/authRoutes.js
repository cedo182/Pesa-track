// PesaTrack Authentication Routes
//
// POST /api/auth/register — Create a new user account
// POST /api/auth/login — Authenticate and receive a JWT via HttpOnly cookie
// POST /api/auth/logout — Clear the session cookie
//
// User accounts are persisted to backend/data/users.json using the existing
// atomic JSON persistence helper (persistence.js). Workspace IDs are assigned
// safely: ws_1 and ws_2 are reserved for existing financial records, so the
// first newly registered account receives ws_3.

const express = require("express");
const router = express.Router();
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const fs = require("fs");
const path = require("path");
const { ensureDataDir, saveData, withRollback } = require("../persistence");
const { authConfig } = require("../config/auth");

const DATA_DIR = path.join(__dirname, "..", "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");

// Financial data files scanned at startup to reserve existing workspace IDs.
const FINANCIAL_FILES = [
  path.join(DATA_DIR, "transactions.json"),
  path.join(DATA_DIR, "budgets.json"),
  path.join(DATA_DIR, "savings-goals.json"),
  path.join(DATA_DIR, "customers.json"),
  path.join(DATA_DIR, "customer-charges.json"),
  path.join(DATA_DIR, "customer-payments.json"),
];

const DEFAULT_STATE = {
  users: [],
  nextId: 1,
  nextWorkspaceId: 3,
};

const WS_PATTERN = /^ws_(\d+)$/;

// ---------------------------------------------------------------------------
// In-memory state (loaded from users.json at startup)
// ---------------------------------------------------------------------------

let users = [];
let nextUserId = 1;
let workspaceCounter = DEFAULT_STATE.nextWorkspaceId;
let storageError = null;

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function isValidEmail(email) {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

function validateRegistration(body) {
  const errors = [];

  if (!body.email || typeof body.email !== "string" || !isValidEmail(body.email)) {
    errors.push("Valid email is required");
  }

  if (
    !body.password ||
    typeof body.password !== "string" ||
    body.password.length < 8
  ) {
    errors.push("Password must be at least 8 characters");
  }

  // Optional fields: trim if present
  if (body.firstName !== undefined && typeof body.firstName !== "string") {
    errors.push("First name must be a string");
  }
  if (body.lastName !== undefined && typeof body.lastName !== "string") {
    errors.push("Last name must be a string");
  }

  return errors;
}

function validateLogin(body) {
  const errors = [];

  if (!body.email || typeof body.email !== "string") {
    errors.push("Email is required");
  }
  if (!body.password || typeof body.password !== "string") {
    errors.push("Password is required");
  }

  return errors;
}

// ---------------------------------------------------------------------------
// Cookie options helper
// ---------------------------------------------------------------------------

function getCookieOptions() {
  return {
    httpOnly: authConfig.cookie.httpOnly,
    secure: authConfig.cookie.secure,
    sameSite: authConfig.cookie.sameSite,
    path: authConfig.cookie.path,
    maxAge: authConfig.cookie.maxAge,
  };
}

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

function validateLoadedState(parsed) {
  // The parsed value must be a non-null object (not an array).
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("users.json must contain a JSON object");
  }

  // users must be an array.
  if (!Array.isArray(parsed.users)) {
    throw new Error("users.json: 'users' must be an array");
  }

  // Validate every user record — never partially load an invalid users array.
  for (const user of parsed.users) {
    if (user === null || typeof user !== "object" || Array.isArray(user)) {
      throw new Error("users.json: each user must be an object");
    }

    // Every user has a positive safe-integer ID.
    if (
      typeof user.id !== "number" ||
      !Number.isSafeInteger(user.id) ||
      user.id <= 0
    ) {
      throw new Error("users.json: each user must have a positive safe-integer id");
    }

    // Every user has a non-empty email string.
    if (
      typeof user.email !== "string" ||
      user.email.trim() === ""
    ) {
      throw new Error("users.json: each user must have a non-empty email string");
    }

    // Every user has a non-empty passwordHash string.
    if (
      typeof user.passwordHash !== "string" ||
      user.passwordHash.trim() === ""
    ) {
      throw new Error("users.json: each user must have a non-empty passwordHash string");
    }

    // Every user has a workspaceId matching /^ws_\d+$/.
    if (
      typeof user.workspaceId !== "string" ||
      !WS_PATTERN.test(user.workspaceId)
    ) {
      throw new Error(
        "users.json: each user must have a workspaceId matching ws_N"
      );
    }
  }

  // nextId must be a valid positive safe integer.
  if (
    typeof parsed.nextId !== "number" ||
    !Number.isSafeInteger(parsed.nextId) ||
    parsed.nextId <= 0
  ) {
    throw new Error("users.json: nextId must be a positive safe integer");
  }

  // nextWorkspaceId must be a valid positive safe integer.
  if (
    typeof parsed.nextWorkspaceId !== "number" ||
    !Number.isSafeInteger(parsed.nextWorkspaceId) ||
    parsed.nextWorkspaceId <= 0
  ) {
    throw new Error(
      "users.json: nextWorkspaceId must be a positive safe integer"
    );
  }

  return parsed;
}

function loadState() {
  // A genuinely missing users.json (ENOENT only) returns the normal
  // first-time default state.
  if (!fs.existsSync(USERS_FILE)) {
    return { ...DEFAULT_STATE };
  }

  // File exists — attempt to read it. Permission errors and other read
  // failures are storage errors; do not treat an existing unreadable file
  // as a missing file.
  let raw;
  try {
    raw = fs.readFileSync(USERS_FILE, "utf8");
  } catch (err) {
    throw new Error(`Failed to read users.json: ${err.message}`);
  }

  // Malformed JSON is a storage error.
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    throw new Error("users.json: malformed JSON");
  }

  // Invalid state structures are storage errors.
  return validateLoadedState(parsed);
}

function findMaxWorkspaceNumberInFinancialFiles() {
  let max = 0;
  function walk(obj) {
    if (!obj || typeof obj !== "object") return;
    if (Array.isArray(obj)) {
      obj.forEach(walk);
      return;
    }
    if (typeof obj.workspaceId === "string") {
      const m = obj.workspaceId.match(WS_PATTERN);
      if (m) {
        const n = Number.parseInt(m[1], 10);
        if (!Number.isNaN(n) && n > max) max = n;
      }
    }
    for (const key of Object.keys(obj)) walk(obj[key]);
  }
  for (const file of FINANCIAL_FILES) {
    try {
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file, "utf8");
      walk(JSON.parse(raw));
    } catch (_) {
      // Skip unreadable files
    }
  }
  return max;
}

function initializeState() {
  storageError = null;
  try {
    const loaded = loadState();
    users = loaded.users;
    // Correct user ID allocation: max(loaded.nextId, highestExistingUserId + 1).
    // Do not blindly add one to loaded.nextId if it already represents the
    // next available ID.
    const highestExistingUserId =
      users.length > 0 ? Math.max(...users.map((u) => u.id)) : 0;
    nextUserId = Math.max(loaded.nextId, highestExistingUserId + 1);
    // Ensure the counter never falls below the highest existing ws_N plus one.
    workspaceCounter = Math.max(
      loaded.nextWorkspaceId,
      findMaxWorkspaceNumberInFinancialFiles() + 1
    );
  } catch (err) {
    // Storage error: record it, log it, and keep in-memory state empty so
    // handlers return 503. Do not replace corrupt data with default state
    // and do not write to users.json.
    storageError = err.message;
    console.error(`[PesaTrack] Account storage error: ${storageError}`);
    users = [];
    nextUserId = 1;
    workspaceCounter = DEFAULT_STATE.nextWorkspaceId;
  }
}

initializeState();

function usedWorkspaceIds() {
  return new Set(users.map((u) => u.workspaceId).filter(Boolean));
}

function nextAvailableWorkspaceId() {
  let candidate = workspaceCounter;
  const used = usedWorkspaceIds();
  while (used.has(`ws_${candidate}`)) {
    candidate++;
  }
  return `ws_${candidate}`;
}

function persistState() {
  if (storageError) {
    throw new Error(`Cannot persist: ${storageError}`);
  }
  saveData(USERS_FILE, {
    users,
    nextId: nextUserId,
    nextWorkspaceId: workspaceCounter,
  });
}

// ---------------------------------------------------------------------------
// POST /api/auth/register
// ---------------------------------------------------------------------------

router.post("/register", async (req, res) => {
  try {
    // Protect authentication handlers when account storage is unavailable.
    if (storageError) {
      return res.status(503).json({
        success: false,
        message:
          "Account storage is unavailable. Ask the administrator to restore it.",
      });
    }

    const validationErrors = validateRegistration(req.body);
    if (validationErrors.length > 0) {
      return res.status(400).json({
        success: false,
        message: validationErrors.join(" "),
      });
    }

    const { email, password, firstName, lastName } = req.body;
    const normalizedEmail = email.trim().toLowerCase();

    // Check if user already exists (persisted across restarts via users.json)
    const existingUser = users.find((u) => u.email === normalizedEmail);
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "User already exists",
      });
    }

    // Hash password with bcrypt (never store plaintext)
    const passwordHash = await bcrypt.hash(password, authConfig.bcryptSaltRounds);

    // Assign a workspace ID safely: never reuse ws_1/ws_2 or any ID already in use
    const workspaceId = nextAvailableWorkspaceId();

    const user = {
      id: nextUserId,
      email: normalizedEmail,
      passwordHash,
      firstName: firstName ? firstName.trim() : "",
      lastName: lastName ? lastName.trim() : "",
      role: "member",
      workspaceId,
      createdAt: new Date().toISOString(),
    };

    const previous = {
      users: [...users],
      nextUserId,
      workspaceCounter,
      restore() {
        users = [...previous.users];
        nextUserId = previous.nextUserId;
        workspaceCounter = previous.workspaceCounter;
      },
    };

    withRollback(
      previous,
      () => {
        users.push(user);
        nextUserId++;
        workspaceCounter++;
      },
      () => {
        persistState();
      }
    );

    // Generate JWT access token
    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role, workspaceId: user.workspaceId },
      authConfig.jwtSecret,
      { expiresIn: authConfig.jwtExpiresIn }
    );

    // Set HttpOnly cookie instead of returning token in JSON body
    res.cookie(authConfig.cookie.name, token, getCookieOptions());

    res.status(201).json({
      success: true,
      message: "User registered successfully",
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        workspaceId: user.workspaceId,
      },
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: "Registration failed",
    });
  }
});

// ---------------------------------------------------------------------------
// POST /api/auth/login
// ---------------------------------------------------------------------------

router.post("/login", async (req, res) => {
  try {
    // Protect authentication handlers when account storage is unavailable.
    if (storageError) {
      return res.status(503).json({
        success: false,
        message:
          "Account storage is unavailable. Ask the administrator to restore it.",
      });
    }

    const validationErrors = validateLogin(req.body);
    if (validationErrors.length > 0) {
      return res.status(400).json({
        success: false,
        message: validationErrors.join(" "),
      });
    }

    const { email, password } = req.body;
    const normalizedEmail = email.trim().toLowerCase();

    // Find user by email
    const user = users.find((u) => u.email === normalizedEmail);

    // Generic failure message — do not reveal whether the email exists
    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    // Compare provided password against stored hash
    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    // Generate JWT access token
    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role, workspaceId: user.workspaceId },
      authConfig.jwtSecret,
      { expiresIn: authConfig.jwtExpiresIn }
    );

    // Set HttpOnly cookie instead of returning token in JSON body
    res.cookie(authConfig.cookie.name, token, getCookieOptions());

    res.json({
      success: true,
      message: "Login successful",
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        workspaceId: user.workspaceId,
      },
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: "Login failed",
    });
  }
});

// ---------------------------------------------------------------------------
// POST /api/auth/logout
//
// Clear the HttpOnly session cookie.
// ---------------------------------------------------------------------------

router.post("/logout", (_req, res) => {
  res.clearCookie(authConfig.cookie.name, {
    httpOnly: authConfig.cookie.httpOnly,
    secure: authConfig.cookie.secure,
    sameSite: authConfig.cookie.sameSite,
    path: authConfig.cookie.path,
  });
  res.json({
    success: true,
    message: "Logged out successfully.",
  });
});

// ---------------------------------------------------------------------------
// Test hook — resets in-memory state for isolated tests
// ---------------------------------------------------------------------------

router.resetTestState = (newUsers, newNextId, newWorkspaceCounter) => {
  users = Array.isArray(newUsers) ? [...newUsers] : [];
  nextUserId =
    typeof newNextId === "number" && newNextId > 0 ? newNextId : 1;
  workspaceCounter =
    typeof newWorkspaceCounter === "number" && newWorkspaceCounter > 0
      ? newWorkspaceCounter
      : DEFAULT_STATE.nextWorkspaceId;
};

module.exports = router;
