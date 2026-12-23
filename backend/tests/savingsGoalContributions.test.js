// Stage 8 Phase 2B — Security tests for POST /api/savings-goals/:id/contributions
// Uses Node.js built-in node:test, node:assert, http, express
// Mocks fs to avoid modifying persistent savings-goals.json

// Set a deterministic JWT secret before requiring auth-dependent modules.
process.env.JWT_SECRET = "test-secret-contribution-security-phase-2b";

const { test } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");
const fs = require("fs");

const { authenticateToken } = require("../middleware/authMiddleware");
const { requireRole, requireWorkspaceAccess } = require("../middleware/rbacMiddleware");

// ---------------------------------------------------------------------------
// Mock fs before requiring savingsGoalRoutes so module-level loadData() does
// not read from persistent savings-goals.json. Test data stays in memory only.
// writeFileSync and renameSync are kept mocked as no-ops for the entire test
// run so that saveData() never touches the real financial JSON file.
// ---------------------------------------------------------------------------
const origReadFileSync = fs.readFileSync;
const origWriteFileSync = fs.writeFileSync;
const origRenameSync = fs.renameSync;
const origExistsSync = fs.existsSync;
const origMkdirSync = fs.mkdirSync;

let mockSavingsGoals = [];
let mockNextId = 1;

fs.readFileSync = (file, encoding) => {
  const fileStr = String(file);
  if (fileStr.includes("savings-goals.json")) {
    return JSON.stringify({ savingsGoals: mockSavingsGoals, nextId: mockNextId });
  }
  return origReadFileSync(file, encoding);
};
fs.writeFileSync = () => {};
fs.renameSync = () => {};
fs.existsSync = () => true;
fs.mkdirSync = () => {};

const savingsGoalRoutes = require("../routes/savingsGoalRoutes");

// Restore read/exists/mkdir after module load (state already populated).
// Keep writeFileSync and renameSync mocked as no-ops so saveData() during
// route handler execution does not write to persistent JSON files.
fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

// ---------------------------------------------------------------------------
// Helper: create a test JWT signed with the test secret.
// ---------------------------------------------------------------------------
function makeToken(user) {
  return jwt.sign(
    { userId: user.userId, email: user.email, role: user.role, workspaceId: user.workspaceId },
    process.env.JWT_SECRET,
    { expiresIn: "1h" }
  );
}

// ---------------------------------------------------------------------------
// Helper: make an HTTP request to the test server.
// ---------------------------------------------------------------------------
function request(app, method, url, body, token) {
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

      if (token) {
        options.headers.cookie = `pesatrack_token=${token}`;
      }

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

// ---------------------------------------------------------------------------
// Helper: create a test Express app mirroring the production middleware chain
// from backend/server.js line 80:
//   app.use("/api/savings-goals", authenticateToken, requireWorkspaceAccess(), savingsGoalRoutes);
// ---------------------------------------------------------------------------
function createTestApp() {
  const app = express();
  app.use(express.json({ limit: "10kb" }));
  app.use("/api/savings-goals", authenticateToken, requireWorkspaceAccess(), savingsGoalRoutes);
  return app;
}

// ---------------------------------------------------------------------------
// Test users
// ---------------------------------------------------------------------------
const owner = { userId: 1, email: "owner@example.com", role: "owner", workspaceId: "ws_1" };
const admin = { userId: 2, email: "admin@example.com", role: "admin", workspaceId: "ws_1" };
const member = { userId: 3, email: "member@example.com", role: "member", workspaceId: "ws_1" };
const otherMember = { userId: 4, email: "othermember@example.com", role: "member", workspaceId: "ws_1" };
const viewer = { userId: 5, email: "viewer@example.com", role: "viewer", workspaceId: "ws_1" };
const otherWorkspaceUser = { userId: 6, email: "otherws@example.com", role: "member", workspaceId: "ws_2" };

// ---------------------------------------------------------------------------
// Seed savings goals (owned by member userId 3 for goal id 2).
// ---------------------------------------------------------------------------
function seedGoals() {
  savingsGoalRoutes.resetTestState(
    [
      {
        id: 1,
        name: "Owner Goal",
        category: "Emergency Fund",
        targetAmount: 100000,
        currentAmount: 50000,
        targetDate: "2027-06-01T00:00:00.000Z",
        description: "Owner's goal",
        status: "Active",
        workspaceId: "ws_1",
        createdBy: 1,
        createdAt: "2026-12-16T11:23:27.076Z",
      },
      {
        id: 2,
        name: "Member Goal",
        category: "Travel",
        targetAmount: 50000,
        currentAmount: 10000,
        targetDate: "2027-12-31T00:00:00.000Z",
        description: "Member's goal",
        status: "Active",
        workspaceId: "ws_1",
        createdBy: 3,
        createdAt: "2026-12-17T09:14:10.241Z",
      },
      {
        id: 3,
        name: "Other Workspace Goal",
        category: "Emergency Fund",
        targetAmount: 100000,
        currentAmount: 50000,
        targetDate: "2027-06-01T00:00:00.000Z",
        description: "Other workspace goal",
        status: "Active",
        workspaceId: "ws_2",
        createdBy: 6,
        createdAt: "2026-12-17T10:45:53.837Z",
      },
    ],
    4
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("POST /:id/contributions unauthenticated request rejected", async () => {
  seedGoals();
  const app = createTestApp();
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 1000 }, null);
  assert.strictEqual(res.status, 401, `Expected 401, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("POST /:id/contributions owner contributing within own workspace succeeds", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(owner);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 1000 }, token);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.savingsGoal.currentAmount, 51000);
});

test("POST /:id/contributions admin contributing within own workspace succeeds", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(admin);
  const res = await request(app, "POST", "/api/savings-goals/2/contributions", { amount: 5000 }, token);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.savingsGoal.currentAmount, 15000);
});

test("POST /:id/contributions member contributing to own goal succeeds", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(member);
  const res = await request(app, "POST", "/api/savings-goals/2/contributions", { amount: 5000 }, token);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.savingsGoal.currentAmount, 15000);
});

test("POST /:id/contributions member contributing to another member's goal rejected", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(otherMember);
  const res = await request(app, "POST", "/api/savings-goals/2/contributions", { amount: 5000 }, token);
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /:id/contributions viewer contribution rejected", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(viewer);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 1000 }, token);
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("POST /:id/contributions cross-workspace contribution rejected", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(otherWorkspaceUser);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 1000 }, token);
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("POST /:id/contributions missing savings goal returns 404", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(owner);
  const res = await request(app, "POST", "/api/savings-goals/999/contributions", { amount: 1000 }, token);
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("POST /:id/contributions invalid amounts rejected", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(owner);

  const cases = [
    { label: "zero amount", amount: 0 },
    { label: "negative amount", amount: -100 },
    { label: "non-numeric amount", amount: "abc" },
    { label: "missing amount", amount: undefined },
  ];

  for (const c of cases) {
    const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: c.amount }, token);
    assert.strictEqual(
      res.status,
      400,
      `Expected 400 for ${c.label} (${JSON.stringify(c.amount)}), got ${res.status}: ${JSON.stringify(res.body)}`
    );
  }
});

test("POST /:id/contributions valid contribution persists correctly", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(owner);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 25000 }, token);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.savingsGoal.currentAmount, 75000);
  assert.strictEqual(res.body.savingsGoal.status, "Active"); // 75000 < 100000 target
});

test("POST /:id/contributions goal marked Completed when target reached", async () => {
  seedGoals();
  const app = createTestApp();
  const token = makeToken(owner);
  // Goal 1: currentAmount 50000, targetAmount 100000. Contribute 50000 to reach target.
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 50000 }, token);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.savingsGoal.currentAmount, 100000);
  assert.strictEqual(res.body.savingsGoal.status, "Completed");
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("reset test state", () => {
  savingsGoalRoutes.resetTestState([], 1);
  assert.deepStrictEqual(savingsGoalRoutes.getSavingsGoals(), []);
});
