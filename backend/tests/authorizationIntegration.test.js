// Stage 8 Phase 3E — Integration tests for centralized record authorization.
// Covers the seven handlers where canAccessRecord() now replaces inline checks:
//   Transactions:  PUT /:id, DELETE /:id
//   Budgets:       PUT /:id, DELETE /:id
//   Savings Goals: PUT /:id, DELETE /:id, POST /:id/contributions
//
// Uses Node.js built-in node:test, node:assert, http, express, jsonwebtoken.
// Mirrors the production middleware chain: authenticateToken + requireWorkspaceAccess().
// Mocks fs so no persistent financial JSON files are modified.

// Set a deterministic JWT secret before requiring auth-dependent modules.
process.env.JWT_SECRET = "test-secret-authorization-integration-phase-3e";

const { test } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");
const fs = require("fs");

const { authenticateToken } = require("../middleware/authMiddleware");
const { requireRole, requireWorkspaceAccess } = require("../middleware/rbacMiddleware");

// ---------------------------------------------------------------------------
// Mock fs before requiring route modules so module-level loadData() does not
// read from persistent financial JSON files. writeFileSync/renameSync stay
// mocked as no-ops so saveData() never touches real JSON files.
// ---------------------------------------------------------------------------
const origReadFileSync = fs.readFileSync;
const origWriteFileSync = fs.writeFileSync;
const origRenameSync = fs.renameSync;
const origExistsSync = fs.existsSync;
const origMkdirSync = fs.mkdirSync;

fs.readFileSync = (file, encoding) => {
  const fileStr = String(file);
  if (fileStr.includes("transactions.json")) {
    return JSON.stringify({ transactions: [], nextId: 1 });
  }
  if (fileStr.includes("budgets.json")) {
    return JSON.stringify({ budgets: [], nextId: 1 });
  }
  if (fileStr.includes("savings-goals.json")) {
    return JSON.stringify({ savingsGoals: [], nextId: 1 });
  }
  return origReadFileSync(file, encoding);
};
fs.writeFileSync = () => {};
fs.renameSync = () => {};
fs.existsSync = () => true;
fs.mkdirSync = () => {};

const transactionRoutes = require("../routes/transactionRoutes");
const budgetRoutes = require("../routes/budgetRoutes");
const savingsGoalRoutes = require("../routes/savingsGoalRoutes");

// Restore read/exists/mkdir after module load (state already populated).
fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

const { resetTestState: resetBudgets } = budgetRoutes;
const { resetTestState: resetGoals } = savingsGoalRoutes;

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
// Helpers
// ---------------------------------------------------------------------------
function makeToken(user) {
  return jwt.sign(
    { userId: user.userId, email: user.email, role: user.role, workspaceId: user.workspaceId },
    process.env.JWT_SECRET,
    { expiresIn: "1h" }
  );
}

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

function createApp(mountPath, routeModule) {
  const app = express();
  app.use(express.json({ limit: "10kb" }));
  app.use(mountPath, authenticateToken, requireWorkspaceAccess(), routeModule);
  return app;
}

// ---------------------------------------------------------------------------
// Transactions (seeded via POST since transactionRoutes has no resetTestState)
// ---------------------------------------------------------------------------
async function seedTransactionAs(user, overrides = {}) {
  const app = createApp("/api/transactions", transactionRoutes);
  const token = makeToken(user);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "seed", category: "Food", amount: 1000, ...overrides },
    token
  );
  assert.strictEqual(res.status, 201, `seed failed: ${JSON.stringify(res.body)}`);
  return res.body.transaction.id;
}

test("Transactions PUT owner can modify another member's record → 200", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", `/api/transactions/${id}`, { amount: 2000 }, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
});

test("Transactions PUT admin can modify another member's record → 200", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", `/api/transactions/${id}`, { amount: 2000 }, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Transactions PUT member can modify own record → 200", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", `/api/transactions/${id}`, { amount: 2000 }, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Transactions PUT member cannot modify another member's record → 403", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", `/api/transactions/${id}`, { amount: 2000 }, makeToken(otherMember));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Insufficient permissions to edit this transaction");
});

test("Transactions PUT viewer is blocked → 403", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", `/api/transactions/${id}`, { amount: 2000 }, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Transactions PUT missing record → 404", async () => {
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", "/api/transactions/999999", { amount: 2000 }, makeToken(owner));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Transaction not found");
});

test("Transactions PUT cross-workspace record → 404", async () => {
  const id = await seedTransactionAs(otherWorkspaceUser);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", `/api/transactions/${id}`, { amount: 2000 }, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Transaction not found");
});

test("Transactions DELETE owner can delete another member's record → 200", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "DELETE", `/api/transactions/${id}`, null, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Transactions DELETE admin can delete another member's record → 200", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "DELETE", `/api/transactions/${id}`, null, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Transactions DELETE member can delete own record → 200", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "DELETE", `/api/transactions/${id}`, null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Transactions DELETE member cannot delete another member's record → 403", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "DELETE", `/api/transactions/${id}`, null, makeToken(otherMember));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Insufficient permissions to delete this transaction");
});

test("Transactions DELETE viewer is blocked → 403", async () => {
  const id = await seedTransactionAs(member);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "DELETE", `/api/transactions/${id}`, null, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Transactions DELETE missing record → 404", async () => {
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "DELETE", "/api/transactions/999999", null, makeToken(owner));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Transaction not found");
});

test("Transactions DELETE cross-workspace record → 404", async () => {
  const id = await seedTransactionAs(otherWorkspaceUser);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "DELETE", `/api/transactions/${id}`, null, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Transaction not found");
});

// ---------------------------------------------------------------------------
// Budgets (has resetTestState for clean isolation)
// ---------------------------------------------------------------------------
function seedBudgets(budgets, nextId) {
  resetBudgets(budgets, nextId);
}

test("Budgets PUT owner can modify another member's record → 200", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "PUT", "/api/budgets/1", { limit: 5000 }, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Budget updated successfully");
});

test("Budgets PUT admin can modify another member's record → 200", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "PUT", "/api/budgets/1", { limit: 5000 }, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Budgets PUT member can modify own record → 200", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "PUT", "/api/budgets/1", { limit: 5000 }, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Budgets PUT member cannot modify another member's record → 403", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "PUT", "/api/budgets/1", { limit: 5000 }, makeToken(otherMember));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Insufficient permissions to edit this budget");
});

test("Budgets PUT viewer is blocked → 403", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "PUT", "/api/budgets/1", { limit: 5000 }, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Budgets PUT missing record → 404", async () => {
  seedBudgets([], 1);
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "PUT", "/api/budgets/999", { limit: 5000 }, makeToken(owner));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Budget not found");
});

test("Budgets PUT cross-workspace record → 404", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_2", createdBy: 6, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "PUT", "/api/budgets/1", { limit: 5000 }, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Budget not found");
});

test("Budgets DELETE owner can delete another member's record → 200", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "DELETE", "/api/budgets/1", null, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Budgets DELETE admin can delete another member's record → 200", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "DELETE", "/api/budgets/1", null, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Budgets DELETE member can delete own record → 200", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "DELETE", "/api/budgets/1", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Budgets DELETE member cannot delete another member's record → 403", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "DELETE", "/api/budgets/1", null, makeToken(otherMember));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Insufficient permissions to delete this budget");
});

test("Budgets DELETE viewer is blocked → 403", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "DELETE", "/api/budgets/1", null, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Budgets DELETE missing record → 404", async () => {
  seedBudgets([], 1);
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "DELETE", "/api/budgets/999", null, makeToken(owner));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Budget not found");
});

test("Budgets DELETE cross-workspace record → 404", async () => {
  seedBudgets(
    [{ id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_2", createdBy: 6, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "DELETE", "/api/budgets/1", null, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Budget not found");
});

// ---------------------------------------------------------------------------
// Savings Goals (has resetTestState)
// ---------------------------------------------------------------------------
function seedGoals(goals, nextId) {
  resetGoals(goals, nextId);
}

test("Savings PUT owner can modify another member's record → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "PUT", "/api/savings-goals/1", { targetAmount: 60000 }, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings PUT admin can modify another member's record → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "PUT", "/api/savings-goals/1", { targetAmount: 60000 }, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings PUT member can modify own record → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "PUT", "/api/savings-goals/1", { targetAmount: 60000 }, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings PUT member cannot modify another member's record → 403", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "PUT", "/api/savings-goals/1", { targetAmount: 60000 }, makeToken(otherMember));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Insufficient permissions to edit this savings goal");
});

test("Savings PUT viewer is blocked → 403", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "PUT", "/api/savings-goals/1", { targetAmount: 60000 }, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings PUT missing record → 404", async () => {
  seedGoals([], 1);
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "PUT", "/api/savings-goals/999", { targetAmount: 60000 }, makeToken(owner));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Savings goal not found");
});

test("Savings PUT cross-workspace record → 404", async () => {
  seedGoals(
    [{ id: 1, name: "Other WS Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_2", createdBy: 6, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "PUT", "/api/savings-goals/1", { targetAmount: 60000 }, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Savings goal not found");
});

test("Savings DELETE owner can delete another member's record → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "DELETE", "/api/savings-goals/1", null, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings DELETE admin can delete another member's record → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "DELETE", "/api/savings-goals/1", null, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings DELETE member can delete own record → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "DELETE", "/api/savings-goals/1", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings DELETE member cannot delete another member's record → 403", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "DELETE", "/api/savings-goals/1", null, makeToken(otherMember));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Insufficient permissions to delete this savings goal");
});

test("Savings DELETE viewer is blocked → 403", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "DELETE", "/api/savings-goals/1", null, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings DELETE missing record → 404", async () => {
  seedGoals([], 1);
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "DELETE", "/api/savings-goals/999", null, makeToken(owner));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Savings goal not found");
});

test("Savings DELETE cross-workspace record → 404", async () => {
  seedGoals(
    [{ id: 1, name: "Other WS Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_2", createdBy: 6, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "DELETE", "/api/savings-goals/1", null, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Savings goal not found");
});

test("Savings POST /:id/contributions owner can contribute to member's goal → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 5000 }, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.savingsGoal.currentAmount, 15000);
});

test("Savings POST /:id/contributions admin can contribute to member's goal → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 5000 }, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.savingsGoal.currentAmount, 15000);
});

test("Savings POST /:id/contributions member can contribute to own goal → 200", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 5000 }, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.savingsGoal.currentAmount, 15000);
});

test("Savings POST /:id/contributions member cannot contribute to another member's goal → 403", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 5000 }, makeToken(otherMember));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Insufficient permissions to contribute to this savings goal");
});

test("Savings POST /:id/contributions viewer is blocked → 403", async () => {
  seedGoals(
    [{ id: 1, name: "Member Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 1000 }, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("Savings POST /:id/contributions cross-workspace goal → 404", async () => {
  seedGoals(
    [{ id: 1, name: "Other WS Goal", category: "Travel", targetAmount: 50000, currentAmount: 10000, targetDate: "2027-12-31T00:00:00.000Z", description: "", status: "Active", workspaceId: "ws_2", createdBy: 6, createdAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 1000 }, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Savings goal not found");
});

test("Savings POST /:id/contributions missing goal → 404", async () => {
  seedGoals([], 1);
  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "POST", "/api/savings-goals/999/contributions", { amount: 1000 }, makeToken(owner));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.message, "Savings goal not found");
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("reset test state", () => {
  resetBudgets([], 1);
  resetGoals([], 1);
  assert.deepStrictEqual(budgetRoutes.getBudgets(), []);
  assert.deepStrictEqual(savingsGoalRoutes.getSavingsGoals(), []);
});
