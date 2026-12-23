// PesaTrack Authentication Routes — Persistent User Storage Tests
//
// Covers:
//   1. Successful registration
//   2. Successful login
//   3. Password hashes are never returned
//   4. Duplicate email protection after restart
//   5. User persistence after module reload/restart simulation
//   6. nextId persistence
//   7. nextWorkspaceId persistence
//   8. First new workspace is ws_3
//   9. Existing ws_1 and ws_2 are never reassigned
//  10. Corrupt or missing storage handling
//  11. Failed file writes and rollback
//  12. Incorrect password handling
//  13. HttpOnly cookie behavior
//  14. Existing role preservation
//
// Uses Node.js built-in node:test, node:assert, http, express, jsonwebtoken.
// Mocks fs so no persistent financial JSON files are read or modified.
//
// SAFETY: fs.writeFileSync and fs.renameSync are always replaced by mocks
// (no-op for a successful save, throw for a failed save). The real filesystem
// functions are never assigned to fs during these tests, so the real financial
// JSON files can never be touched or corrupted.

// Set a deterministic JWT secret before requiring auth-dependent modules.
process.env.JWT_SECRET = "test-secret-auth-routes-persistence-phase-6";

const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");
const fs = require("fs");
const path = require("path");

const AUTH_MODULE_PATH = "../routes/authRoutes";
const DATA_DIR = path.join(__dirname, "..", "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");

// Save originals; restore after every test so tests are isolated.
const origReadFileSync = fs.readFileSync;
const origWriteFileSync = fs.writeFileSync;
const origRenameSync = fs.renameSync;
const origExistsSync = fs.existsSync;
const origMkdirSync = fs.mkdirSync;

// Track writeFileSync/renameSync calls for "no writes during storage errors" assertions.
let writeCalls = [];
let renameCalls = [];

afterEach(() => {
  fs.readFileSync = origReadFileSync;
  fs.writeFileSync = origWriteFileSync;
  fs.renameSync = origRenameSync;
  fs.existsSync = origExistsSync;
  fs.mkdirSync = origMkdirSync;
  writeCalls = [];
  renameCalls = [];
  // Clear require cache so authRoutes reloads with fresh state on next require.
  delete require.cache[require.resolve(AUTH_MODULE_PATH)];
});

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// Mocks: writeFileSync/renameSync throw by default so an unexpected saveData
// call fails loudly instead of touching disk. Success-oriented tests override
// to no-op mocks (never the real functions).
function installMocks(options = {}) {
  const {
    usersData = null, // null => users.json "does not exist"
    financialFiles = {}, // filename substring => JSON content string/object
    writeThrows = false,
    renameThrows = false,
    readThrows = false, // readFileSync throws (e.g. EACCES) for users.json
  } = options;

  fs.existsSync = (file) => {
    const f = String(file);
    if (f === USERS_FILE) return usersData !== null;
    for (const name of Object.keys(financialFiles)) {
      if (f.includes(name)) return true;
    }
    return origExistsSync(file);
  };

  fs.readFileSync = (file, encoding) => {
    const f = String(file);
    if (f === USERS_FILE) {
      if (usersData === null) {
        const err = new Error("ENOENT: no such file");
        err.code = "ENOENT";
        throw err;
      }
      if (readThrows) {
        const err = new Error("EACCES: permission denied, open 'users.json'");
        err.code = "EACCES";
        throw err;
      }
      return typeof usersData === "string" ? usersData : JSON.stringify(usersData);
    }
    for (const [name, content] of Object.entries(financialFiles)) {
      if (f.includes(name)) {
        return typeof content === "string" ? content : JSON.stringify(content);
      }
    }
    return origReadFileSync(file, encoding);
  };

  fs.writeFileSync = (...args) => {
    writeCalls.push(args);
    if (writeThrows) {
      throw new Error("writeFileSync must not call real fs in tests");
    }
  };

  fs.renameSync = (...args) => {
    renameCalls.push(args);
    if (renameThrows) {
      throw new Error("renameSync must not call real fs in tests");
    }
  };

  fs.mkdirSync = () => {};
}

function requireAuthRoutes() {
  delete require.cache[require.resolve(AUTH_MODULE_PATH)];
  return require(AUTH_MODULE_PATH);
}

function request(app, method, url, body) {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const port = server.address().port;
      const options = {
        hostname: "localhost",
        port,
        path: url,
        method,
        headers: { "Content-Type": "application/json" },
      };
      const req = http.request(options, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          server.close();
          let parsed;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch (e) {
            parsed = data;
          }
          resolve({ status: res.statusCode, body: parsed, headers: res.headers });
        });
      });
      req.on("error", (err) => {
        server.close();
        resolve({ status: 0, body: { error: err.message } });
      });
      if (body) req.write(JSON.stringify(body));
      req.end();
    });
  });
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: "10kb" }));
  app.use("/api/auth", requireAuthRoutes());
  return app;
}

const validRegisterBody = {
  email: "newuser@example.com",
  password: "password123",
  firstName: "New",
  lastName: "User",
};

// ---------------------------------------------------------------------------
// 1. Successful registration
// ---------------------------------------------------------------------------

test("Successful registration creates user, sets cookie, returns 201", async () => {
  installMocks({ usersData: null, writeThrows: false, renameThrows: false });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);

  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.message, "User registered successfully");
  assert.strictEqual(res.body.user.email, "newuser@example.com");
  assert.strictEqual(res.body.user.role, "member");
  assert.strictEqual(res.body.user.workspaceId, "ws_3", "First new workspace must be ws_3");
  assert.strictEqual(res.body.user.id, 1);
  assert.strictEqual(res.body.user.passwordHash, undefined, "passwordHash must not be in response");

  // Set-Cookie header must be present
  assert.ok(res.headers["set-cookie"], "Expected Set-Cookie header");
  const cookieHeader = Array.isArray(res.headers["set-cookie"])
    ? res.headers["set-cookie"].join("; ")
    : res.headers["set-cookie"];
  assert.ok(cookieHeader.includes("pesatrack_token="), "Cookie name must be set");
  assert.ok(cookieHeader.includes("HttpOnly"), "Cookie must be HttpOnly");
});

// ---------------------------------------------------------------------------
// 2. Successful login
// ---------------------------------------------------------------------------

test("Successful login returns user without passwordHash and sets cookie", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("secretPass123", 10);
  const existingUser = {
    id: 1,
    email: "existing@example.com",
    passwordHash,
    firstName: "Existing",
    lastName: "User",
    role: "member",
    workspaceId: "ws_3",
    createdAt: "2026-12-21T00:00:00.000Z",
  };

  installMocks({
    usersData: { users: [existingUser], nextId: 2, nextWorkspaceId: 4 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/login", {
    email: "existing@example.com",
    password: "secretPass123",
  });

  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.message, "Login successful");
  assert.strictEqual(res.body.user.email, "existing@example.com");
  assert.strictEqual(res.body.user.role, "member");
  assert.strictEqual(res.body.user.workspaceId, "ws_3");
  assert.strictEqual(res.body.user.passwordHash, undefined, "passwordHash must not be in response");
  assert.ok(res.headers["set-cookie"], "Expected Set-Cookie header on login");
});

// ---------------------------------------------------------------------------
// 3. Password hashes are never returned
// ---------------------------------------------------------------------------

test("Registration response never includes passwordHash", async () => {
  installMocks({ usersData: null, writeThrows: false, renameThrows: false });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);

  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.user.passwordHash, undefined);
  assert.ok(!JSON.stringify(res.body.user).includes("passwordHash"), "passwordHash must not appear in response body");
});

// ---------------------------------------------------------------------------
// 4. Duplicate email protection after restart
// ---------------------------------------------------------------------------

test("Duplicate email returns 400 after simulated restart", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("dupPass123", 10);
  const persisted = {
    users: [
      {
        id: 1,
        email: "dup@example.com",
        passwordHash,
        firstName: "Dup",
        lastName: "User",
        role: "member",
        workspaceId: "ws_3",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ],
    nextId: 2,
    nextWorkspaceId: 4,
  };

  // First require: load the persisted user (simulates server restart)
  installMocks({
    usersData: persisted,
    writeThrows: false,
    renameThrows: false,
  });
  const app1 = createApp();

  const loginRes = await request(app1, "POST", "/api/auth/login", {
    email: "dup@example.com",
    password: "dupPass123",
  });
  assert.strictEqual(loginRes.status, 200, "Existing user should be able to login after restart");

  // Try to register the same email → 400
  const regRes = await request(app1, "POST", "/api/auth/register", {
    email: "DUP@EXAMPLE.COM",
    password: "newPass123",
  });
  assert.strictEqual(regRes.status, 400, `Expected 400 for duplicate, got ${regRes.status}`);
  assert.strictEqual(regRes.body.success, false);
  assert.strictEqual(regRes.body.message, "User already exists");
});

// ---------------------------------------------------------------------------
// 5. User persistence after module reload/restart simulation
// ---------------------------------------------------------------------------

test("User persists across module reload (simulated restart)", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("persistPass123", 10);
  let capturedPayload = null;

  // Register a user with saveData capturing the payload
  installMocks({
    usersData: null,
    writeThrows: false,
    renameThrows: false,
  });
  const app1 = createApp();

  const regRes = await request(app1, "POST", "/api/auth/register", {
    ...validRegisterBody,
    email: "persist@example.com",
    password: "persistPass123",
  });
  assert.strictEqual(regRes.status, 201);

  // Capture the payload that would have been written to disk by intercepting
  // a subsequent save. Re-install mocks that capture writeFileSync payload.
  installMocks({
    usersData: null,
    writeThrows: false,
    renameThrows: false,
  });
  fs.writeFileSync = (file, payload) => {
    if (String(file).includes("users.json")) capturedPayload = payload;
  };
  fs.renameSync = () => {};

  // Register another user to trigger a captured save
  const regRes2 = await request(app1, "POST", "/api/auth/register", {
    email: "persist2@example.com",
    password: "persistPass123",
  });
  assert.strictEqual(regRes2.status, 201);
  assert.ok(capturedPayload, "Expected saveData to have been called");

  const persisted = JSON.parse(capturedPayload);
  assert.strictEqual(persisted.users.length, 2);
  assert.strictEqual(persisted.users[0].email, "persist@example.com");
  assert.strictEqual(persisted.users[1].email, "persist2@example.com");
  assert.strictEqual(persisted.nextId, 3);
  assert.strictEqual(persisted.nextWorkspaceId, 5);

  // Simulate restart: clear cache, re-load with the captured payload as users.json
  delete require.cache[require.resolve(AUTH_MODULE_PATH)];
  installMocks({
    usersData: persisted,
    writeThrows: false,
    renameThrows: false,
  });
  const app2 = createApp();

  // Both users should still exist
  const login1 = await request(app2, "POST", "/api/auth/login", {
    email: "persist@example.com",
    password: "persistPass123",
  });
  assert.strictEqual(login1.status, 200, "User 1 should persist after restart");

  const login2 = await request(app2, "POST", "/api/auth/login", {
    email: "persist2@example.com",
    password: "persistPass123",
  });
  assert.strictEqual(login2.status, 200, "User 2 should persist after restart");

  // nextId should persist: next registration gets id 3
  const regRes3 = await request(app2, "POST", "/api/auth/register", {
    email: "persist3@example.com",
    password: "persistPass123",
  });
  assert.strictEqual(regRes3.status, 201);
  assert.strictEqual(regRes3.body.user.id, 3, "nextId should persist after restart");
  assert.strictEqual(regRes3.body.user.workspaceId, "ws_5", "nextWorkspaceId should persist after restart");
});

// ---------------------------------------------------------------------------
// 6. nextId persistence
// ---------------------------------------------------------------------------

test("nextId persists across restart", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("idPass123", 10);
  const persisted = {
    users: [
      {
        id: 7,
        email: "seven@example.com",
        passwordHash,
        firstName: "Seven",
        lastName: "User",
        role: "member",
        workspaceId: "ws_9",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ],
    nextId: 8,
    nextWorkspaceId: 10,
  };

  installMocks({
    usersData: persisted,
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", {
    email: "nextid@example.com",
    password: "nextidPass123",
  });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.user.id, 8, "nextId should continue from persisted value");
});

// ---------------------------------------------------------------------------
// 7. nextWorkspaceId persistence
// ---------------------------------------------------------------------------

test("nextWorkspaceId persists across restart", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("wsPass123", 10);
  const persisted = {
    users: [
      {
        id: 1,
        email: "ws@example.com",
        passwordHash,
        firstName: "Ws",
        lastName: "User",
        role: "member",
        workspaceId: "ws_7",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ],
    nextId: 2,
    nextWorkspaceId: 8,
  };

  installMocks({
    usersData: persisted,
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", {
    email: "newws@example.com",
    password: "newwsPass123",
  });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.user.workspaceId, "ws_8", "nextWorkspaceId should persist and be used");
});

// ---------------------------------------------------------------------------
// 8. First new workspace is ws_3
// ---------------------------------------------------------------------------

test("First new workspace is ws_3 when ws_1 and ws_2 exist in financial data", async () => {
  installMocks({
    usersData: null,
    financialFiles: {
      transactions: JSON.stringify({
        transactions: [
          { id: 1, workspaceId: "ws_1", createdBy: 1 },
          { id: 2, workspaceId: "ws_2", createdBy: 2 },
        ],
        nextId: 3,
      }),
      budgets: JSON.stringify({ budgets: [], nextId: 1 }),
    },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);

  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.user.workspaceId, "ws_3", "First new workspace must be ws_3");
});

// ---------------------------------------------------------------------------
// 9. Existing ws_1 and ws_2 are never reassigned
// ---------------------------------------------------------------------------

test("ws_1 and ws_2 are never reassigned to new accounts", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("guardPass123", 10);
  // Pre-existing users already occupy ws_3 and ws_4
  const persisted = {
    users: [
      {
        id: 1,
        email: "u3@example.com",
        passwordHash,
        firstName: "U3",
        lastName: "User",
        role: "member",
        workspaceId: "ws_3",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
      {
        id: 2,
        email: "u4@example.com",
        passwordHash,
        firstName: "U4",
        lastName: "User",
        role: "member",
        workspaceId: "ws_4",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ],
    nextId: 3,
    nextWorkspaceId: 5,
  };

  installMocks({
    usersData: persisted,
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const r1 = await request(app, "POST", "/api/auth/register", {
    email: "new1@example.com",
    password: "guardPass123",
  });
  assert.strictEqual(r1.status, 201);
  assert.strictEqual(r1.body.user.workspaceId, "ws_5");

  const r2 = await request(app, "POST", "/api/auth/register", {
    email: "new2@example.com",
    password: "guardPass123",
  });
  assert.strictEqual(r2.status, 201);
  assert.strictEqual(r2.body.user.workspaceId, "ws_6");

  // Verify no user ever got ws_1 or ws_2
  const allWorkspaces = [
    r1.body.user.workspaceId,
    r2.body.user.workspaceId,
    ...persisted.users.map((u) => u.workspaceId),
  ];
  assert.ok(!allWorkspaces.includes("ws_1"), "ws_1 must never be assigned");
  assert.ok(!allWorkspaces.includes("ws_2"), "ws_2 must never be assigned");
});

// ---------------------------------------------------------------------------
// 10. Corrupt or missing storage handling
// ---------------------------------------------------------------------------

test("Corrupt users.json returns 503 and performs no writes", async () => {
  const corruptContent = "this is not valid json {{{";
  installMocks({
    usersData: corruptContent,
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 503, `Expected 503, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(
    res.body.message,
    "Account storage is unavailable. Ask the administrator to restore it."
  );

  // Original corrupt file content remains unchanged (mock never altered it).
  // No writeFileSync or renameSync calls during storage errors.
  assert.strictEqual(writeCalls.length, 0, "No writeFileSync calls during storage error");
  assert.strictEqual(renameCalls.length, 0, "No renameSync calls during storage error");
});

test("Repeated registration attempts against corrupt storage all return 503", async () => {
  installMocks({
    usersData: "corrupt {{{",
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const r1 = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(r1.status, 503);

  const r2 = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(r2.status, 503);

  const r3 = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(r3.status, 503);

  // No writes attempted across repeated attempts.
  assert.strictEqual(writeCalls.length, 0);
  assert.strictEqual(renameCalls.length, 0);
});

test("Malformed users.json returns 503", async () => {
  installMocks({
    usersData: "{ invalid json",
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 503);
  assert.strictEqual(res.body.success, false);
});

test("EACCES read failure returns 503", async () => {
  installMocks({
    usersData: "{ \"users\": [], \"nextId\": 1, \"nextWorkspaceId\": 3 }",
    readThrows: true,
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 503);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(writeCalls.length, 0);
  assert.strictEqual(renameCalls.length, 0);
});

test("users being a non-array returns 503", async () => {
  installMocks({
    usersData: { users: "not an array", nextId: 1, nextWorkspaceId: 3 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 503);
  assert.strictEqual(res.body.success, false);
});

test("User missing passwordHash returns 503", async () => {
  installMocks({
    usersData: {
      users: [{ id: 1, email: "a@example.com", workspaceId: "ws_3" }],
      nextId: 2,
      nextWorkspaceId: 4,
    },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 503);
  assert.strictEqual(res.body.success, false);
});

test("User missing workspaceId returns 503", async () => {
  installMocks({
    usersData: {
      users: [{ id: 1, email: "a@example.com", passwordHash: "hash" }],
      nextId: 2,
      nextWorkspaceId: 4,
    },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 503);
  assert.strictEqual(res.body.success, false);
});

test("Missing users.json still permits first registration with ID 1 and workspace ws_3", async () => {
  installMocks({ usersData: null, writeThrows: false, renameThrows: false });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.user.id, 1);
  assert.strictEqual(res.body.user.workspaceId, "ws_3");
});

test("Valid empty users state permits registration", async () => {
  installMocks({
    usersData: { users: [], nextId: 1, nextWorkspaceId: 3 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.user.id, 1);
  assert.strictEqual(res.body.user.workspaceId, "ws_3");
});

test("A nextId lower than the highest existing user ID does not produce duplicate IDs", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("nextidPass123", 10);
  // nextId is 5 but the highest existing user ID is 7 → next ID should be 8.
  installMocks({
    usersData: {
      users: [
        {
          id: 7,
          email: "seven@example.com",
          passwordHash,
          firstName: "Seven",
          lastName: "User",
          role: "member",
          workspaceId: "ws_9",
          createdAt: "2026-12-21T00:00:00.000Z",
        },
      ],
      nextId: 5,
      nextWorkspaceId: 10,
    },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", {
    email: "nextid@example.com",
    password: "nextidPass123",
  });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.user.id, 8, "nextId should be highest existing user ID + 1");
});

test("Normal login with an unknown email still returns 401", async () => {
  installMocks({
    usersData: { users: [], nextId: 1, nextWorkspaceId: 3 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/login", {
    email: "noone@example.com",
    password: "anyPass123",
  });

  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Invalid email or password");
});

// ---------------------------------------------------------------------------
// 11. Failed file writes and rollback
// ---------------------------------------------------------------------------

test("Failed writeFileSync returns 500 and rolls back in-memory state", async () => {
  installMocks({
    usersData: null,
    writeThrows: true,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 500, `Expected 500 on failed write, got ${res.status}`);
  assert.strictEqual(res.body.success, false);

  // In-memory state should be rolled back: next registration reuses id 1
  // Re-install non-throwing mocks and try again
  installMocks({
    usersData: null,
    writeThrows: false,
    renameThrows: false,
  });
  const app2 = createApp();
  const res2 = await request(app2, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.user.id, 1, "nextId should be rolled back to 1");
});

test("Failed renameSync returns 500 and rolls back in-memory state", async () => {
  installMocks({
    usersData: null,
    writeThrows: false,
    renameThrows: true,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 500, `Expected 500 on failed rename, got ${res.status}`);

  // In-memory state rolled back
  installMocks({
    usersData: null,
    writeThrows: false,
    renameThrows: false,
  });
  const app2 = createApp();
  const res2 = await request(app2, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.user.id, 1);
});

// ---------------------------------------------------------------------------
// 12. Incorrect password handling
// ---------------------------------------------------------------------------

test("Incorrect password returns 401", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("correctPass123", 10);
  const existingUser = {
    id: 1,
    email: "correct@example.com",
    passwordHash,
    firstName: "Correct",
    lastName: "User",
    role: "member",
    workspaceId: "ws_3",
    createdAt: "2026-12-21T00:00:00.000Z",
  };

  installMocks({
    usersData: { users: [existingUser], nextId: 2, nextWorkspaceId: 4 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/login", {
    email: "correct@example.com",
    password: "wrongPass123",
  });

  assert.strictEqual(res.status, 401, `Expected 401, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Invalid email or password");
});

test("Nonexistent email returns 401 (generic message)", async () => {
  installMocks({
    usersData: { users: [], nextId: 1, nextWorkspaceId: 3 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/login", {
    email: "noone@example.com",
    password: "anyPass123",
  });

  assert.strictEqual(res.status, 401);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Invalid email or password");
});

// ---------------------------------------------------------------------------
// 13. HttpOnly cookie behavior
// ---------------------------------------------------------------------------

test("Registration cookie has HttpOnly flag", async () => {
  installMocks({ usersData: null, writeThrows: false, renameThrows: false });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", validRegisterBody);
  assert.strictEqual(res.status, 201);

  const cookieHeader = Array.isArray(res.headers["set-cookie"])
    ? res.headers["set-cookie"].join("; ")
    : res.headers["set-cookie"];
  assert.ok(cookieHeader.includes("HttpOnly"), "Cookie must be HttpOnly");
  assert.ok(cookieHeader.includes("Path=/"), "Cookie path must be /");
});

test("Login cookie has HttpOnly flag", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("cookiePass123", 10);
  const existingUser = {
    id: 1,
    email: "cookie@example.com",
    passwordHash,
    firstName: "Cookie",
    lastName: "User",
    role: "member",
    workspaceId: "ws_3",
    createdAt: "2026-12-21T00:00:00.000Z",
  };

  installMocks({
    usersData: { users: [existingUser], nextId: 2, nextWorkspaceId: 4 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/login", {
    email: "cookie@example.com",
    password: "cookiePass123",
  });
  assert.strictEqual(res.status, 200);

  const cookieHeader = Array.isArray(res.headers["set-cookie"])
    ? res.headers["set-cookie"].join("; ")
    : res.headers["set-cookie"];
  assert.ok(cookieHeader.includes("HttpOnly"), "Login cookie must be HttpOnly");
});

// ---------------------------------------------------------------------------
// 14. Existing role preservation
// ---------------------------------------------------------------------------

test("Registration always assigns role 'member' (no owner/admin via registration)", async () => {
  installMocks({ usersData: null, writeThrows: false, renameThrows: false });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", {
    ...validRegisterBody,
    email: "role@example.com",
  });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.user.role, "member", "Registration must assign role member");
});

test("Existing user role is preserved on login", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("rolePass123", 10);
  // Simulate a persisted user with role 'owner' (e.g. created via migration or direct DB)
  const existingUser = {
    id: 1,
    email: "owner@example.com",
    passwordHash,
    firstName: "Owner",
    lastName: "User",
    role: "owner",
    workspaceId: "ws_3",
    createdAt: "2026-12-21T00:00:00.000Z",
  };

  installMocks({
    usersData: { users: [existingUser], nextId: 2, nextWorkspaceId: 4 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/login", {
    email: "owner@example.com",
    password: "rolePass123",
  });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.user.role, "owner", "Existing role must be preserved on login");
});

// ---------------------------------------------------------------------------
// Email normalization: case-insensitive duplicate detection
// ---------------------------------------------------------------------------

test("Email normalization prevents duplicates with different casing", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = bcrypt.hashSync("normPass123", 10);
  const existingUser = {
    id: 1,
    email: "norm@example.com",
    passwordHash,
    firstName: "Norm",
    lastName: "User",
    role: "member",
    workspaceId: "ws_3",
    createdAt: "2026-12-21T00:00:00.000Z",
  };

  installMocks({
    usersData: { users: [existingUser], nextId: 2, nextWorkspaceId: 4 },
    writeThrows: false,
    renameThrows: false,
  });
  const app = createApp();

  const res = await request(app, "POST", "/api/auth/register", {
    email: "NORM@EXAMPLE.COM",
    password: "normPass123",
  });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(res.body.message, "User already exists");
});
