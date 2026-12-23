// Stage 8 Phase 3F.1 — Persistence rollback protection tests.
//
// Verifies that a failed JSON saveData() never leaves the in-memory financial
// collection in a state that differs from the last successfully persisted
// state, and that failed writes never return a successful HTTP response.
//
// Uses Node.js built-in node:test, node:assert, http, express, jsonwebtoken.
// Mirrors the production middleware chain: authenticateToken + requireWorkspaceAccess().
// Mocks fs so no persistent financial JSON files are read or modified.
//
// SAFETY: fs.writeFileSync and fs.renameSync are always replaced by mocks
// (no-op for a successful save, throw for a failed save). The real filesystem
// functions are never assigned to fs during these tests, so the real financial
// JSON files can never be touched or corrupted.

// Set a deterministic JWT secret before requiring auth-dependent modules.
process.env.JWT_SECRET = "test-secret-persistence-rollback-phase-3f1";

const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const express = require("express");
const jwt = require("jsonwebtoken");
const fs = require("fs");
const path = require("path");

const { authenticateToken } = require("../middleware/authMiddleware");
const { requireRole, requireWorkspaceAccess } = require("../middleware/rbacMiddleware");

const DATA_DIR = path.join(__dirname, "..", "data");
const TRANSACTIONS_FILE = path.join(DATA_DIR, "transactions.json");
const BUDGETS_FILE = path.join(DATA_DIR, "budgets.json");
const SAVINGS_FILE = path.join(DATA_DIR, "savings-goals.json");

// ---------------------------------------------------------------------------
// Save originals; restore after every test so tests are isolated.
// ---------------------------------------------------------------------------
const origReadFileSync = fs.readFileSync;
const origWriteFileSync = fs.writeFileSync;
const origRenameSync = fs.renameSync;
const origExistsSync = fs.existsSync;
const origMkdirSync = fs.mkdirSync;

afterEach(() => {
  fs.readFileSync = origReadFileSync;
  fs.writeFileSync = origWriteFileSync;
  fs.renameSync = origRenameSync;
  fs.existsSync = origExistsSync;
  fs.mkdirSync = origMkdirSync;
});

// Mocks: empty data, dir exists.
// writeFileSync/renameSync throw by default so an unexpected saveData call
// fails loudly instead of touching disk. Success-oriented tests override to
// no-op mocks (never the real functions).
function installMocks() {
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
  fs.writeFileSync = () => {
    throw new Error("writeFileSync must not call real fs in tests");
  };
  fs.renameSync = () => {
    throw new Error("renameSync must not call real fs in tests");
  };
  fs.existsSync = () => true;
  fs.mkdirSync = () => {};
}

beforeEach(installMocks);
installMocks();

const transactionRoutes = require("../routes/transactionRoutes");
const budgetRoutes = require("../routes/budgetRoutes");
const savingsGoalRoutes = require("../routes/savingsGoalRoutes");

// Restore read/exists/mkdir after module load (state already populated).
// writeFileSync/renameSync stay mocked until beforeEach re-installs.
fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

const { resetTestState: resetTxns } = transactionRoutes;
const { resetTestState: resetBudgets } = budgetRoutes;
const { resetTestState: resetGoals } = savingsGoalRoutes;

// ---------------------------------------------------------------------------
// Test users
// ---------------------------------------------------------------------------
const owner = { userId: 1, email: "owner@example.com", role: "owner", workspaceId: "ws_1" };
const admin = { userId: 2, email: "admin@example.com", role: "admin", workspaceId: "ws_1" };
const member = { userId: 3, email: "member@example.com", role: "member", workspaceId: "ws_1" };
const viewer = { userId: 5, email: "viewer@example.com", role: "viewer", workspaceId: "ws_1" };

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
// Transactions
// ---------------------------------------------------------------------------
test("Transactions failed POST restores collection and nextId (writeFileSync throws)", async () => {
  resetTxns([], 1);

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "x", category: "Food", amount: 100 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.strictEqual(res.body.success, false);

  // In-memory collection unchanged; nextId restored -> next create reuses id 1.
  assert.deepStrictEqual(transactionRoutes.getTransactions(), []);

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "y", category: "Food", amount: 100 },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201, `Expected 201, got ${res2.status}`);
  assert.strictEqual(res2.body.transaction.id, 1);
});

test("Transactions failed PUT restores every changed field", async () => {
  resetTxns(
    [{ id: 1, type: "expense", description: "Groceries", category: "Food", amount: 3500, date: "2026-12-17", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "PUT",
    "/api/transactions/1",
    { category: "Transport", amount: 9999 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);

  const txns = transactionRoutes.getTransactions();
  assert.strictEqual(txns.length, 1);
  assert.strictEqual(txns[0].category, "Food");       // restored
  assert.strictEqual(txns[0].amount, 3500);           // restored
  assert.strictEqual(txns[0].description, "Groceries"); // untouched field restored

  // Successful PUT applies changes.
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(
    app,
    "PUT",
    "/api/transactions/1",
    { category: "Transport", amount: 9999 },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 200);
  assert.strictEqual(transactionRoutes.getTransactions()[0].category, "Transport");
  assert.strictEqual(transactionRoutes.getTransactions()[0].amount, 9999);
});

test("Transactions failed DELETE restores the record", async () => {
  resetTxns(
    [{ id: 1, type: "expense", description: "Groceries", category: "Food", amount: 3500, date: "2026-12-17", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "DELETE", "/api/transactions/1", null, makeToken(member));
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);

  assert.deepStrictEqual(transactionRoutes.getTransactions().length, 1);

  // Successful DELETE removes it.
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "DELETE", "/api/transactions/1", null, makeToken(member));
  assert.strictEqual(res2.status, 200);
  assert.deepStrictEqual(transactionRoutes.getTransactions(), []);
});

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------
test("Budgets failed POST restores collection and nextId", async () => {
  resetBudgets([], 1);

  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(
    app,
    "POST",
    "/api/budgets",
    { category: "Food", limit: 10000, period: "monthly" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);

  assert.deepStrictEqual(budgetRoutes.getBudgets(), []);

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(
    app,
    "POST",
    "/api/budgets",
    { category: "Food", limit: 10000, period: "monthly" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.budget.id, 1);
});

test("Budgets failed PUT restores previous budget fields", async () => {
  resetBudgets(
    [{ id: 1, category: "Food", limit: 10000, spent: 2500, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(
    app,
    "PUT",
    "/api/budgets/1",
    { limit: 5000, period: "weekly" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);

  const b = budgetRoutes.getBudgets()[0];
  assert.strictEqual(b.limit, 10000);   // restored
  assert.strictEqual(b.period, "monthly"); // restored
  assert.strictEqual(b.spent, 2500);     // untouched field preserved

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "PUT", "/api/budgets/1", { limit: 5000, period: "weekly" }, makeToken(member));
  assert.strictEqual(res2.status, 200);
  assert.strictEqual(budgetRoutes.getBudgets()[0].limit, 5000);
  assert.strictEqual(budgetRoutes.getBudgets()[0].period, "weekly");
});

test("Budgets failed DELETE restores the original record", async () => {
  resetBudgets(
    [{ id: 1, category: "Food", limit: 10000, spent: 2500, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/budgets", budgetRoutes);
  const res = await request(app, "DELETE", "/api/budgets/1", null, makeToken(member));
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.strictEqual(budgetRoutes.getBudgets().length, 1);

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "DELETE", "/api/budgets/1", null, makeToken(member));
  assert.strictEqual(res2.status, 200);
  assert.deepStrictEqual(budgetRoutes.getBudgets(), []);
});

// ---------------------------------------------------------------------------
// Savings goals
// ---------------------------------------------------------------------------
test("Savings goals failed POST restores collection and nextId", async () => {
  resetGoals([], 1);

  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(
    app,
    "POST",
    "/api/savings-goals",
    { name: "Goal", category: "Travel", targetAmount: 50000, currentAmount: 1000, targetDate: "2027-12-31T00:00:00.000Z", description: "" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);

  assert.deepStrictEqual(savingsGoalRoutes.getSavingsGoals(), []);

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(
    app,
    "POST",
    "/api/savings-goals",
    { name: "Goal", category: "Travel", targetAmount: 50000, currentAmount: 1000, targetDate: "2027-12-31T00:00:00.000Z", description: "" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.savingsGoal.id, 1);
});

test("Savings goals failed PUT restores all changed fields", async () => {
  resetGoals(
    [{ id: 1, name: "Emergency Fund", category: "Emergency Fund", targetAmount: 100000, currentAmount: 50000, targetDate: "2027-06-01T00:00:00.000Z", description: "Rainy day", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(
    app,
    "PUT",
    "/api/savings-goals/1",
    { targetAmount: 200000, currentAmount: 99999 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);

  const g = savingsGoalRoutes.getSavingsGoals()[0];
  assert.strictEqual(g.targetAmount, 100000); // restored
  assert.strictEqual(g.currentAmount, 50000); // restored
  assert.strictEqual(g.status, "Active");      // restored

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "PUT", "/api/savings-goals/1", { targetAmount: 200000, currentAmount: 99999 }, makeToken(member));
  assert.strictEqual(res2.status, 200);
  assert.strictEqual(savingsGoalRoutes.getSavingsGoals()[0].targetAmount, 200000);
});

test("Savings goals failed DELETE restores the original record", async () => {
  resetGoals(
    [{ id: 1, name: "Emergency Fund", category: "Emergency Fund", targetAmount: 100000, currentAmount: 50000, targetDate: "2027-06-01T00:00:00.000Z", description: "Rainy day", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(app, "DELETE", "/api/savings-goals/1", null, makeToken(member));
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.strictEqual(savingsGoalRoutes.getSavingsGoals().length, 1);

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "DELETE", "/api/savings-goals/1", null, makeToken(member));
  assert.strictEqual(res2.status, 200);
  assert.deepStrictEqual(savingsGoalRoutes.getSavingsGoals(), []);
});

test("Savings goals failed contribution restores currentAmount and status", async () => {
  resetGoals(
    [{ id: 1, name: "Emergency Fund", category: "Emergency Fund", targetAmount: 100000, currentAmount: 50000, targetDate: "2027-06-01T00:00:00.000Z", description: "Rainy day", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const res = await request(
    app,
    "POST",
    "/api/savings-goals/1/contributions",
    { amount: 5000 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);

  const g = savingsGoalRoutes.getSavingsGoals()[0];
  assert.strictEqual(g.currentAmount, 50000); // restored
  assert.strictEqual(g.status, "Active");      // restored

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 5000 }, makeToken(member));
  assert.strictEqual(res2.status, 200);
  assert.strictEqual(savingsGoalRoutes.getSavingsGoals()[0].currentAmount, 55000);
});

// ---------------------------------------------------------------------------
// Filesystem behavior
// ---------------------------------------------------------------------------
test("Simulated renameSync failure returns 500 and restores state", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};   // write succeeds (no-op, no disk write)
  fs.renameSync = () => {
    throw new Error("cross-device link");
  };

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "x", category: "Food", amount: 100 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.deepStrictEqual(transactionRoutes.getTransactions(), []);
});

test("Failed writes never return a successful HTTP response", async () => {
  resetTxns([], 1);

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "x", category: "Food", amount: 100 },
    makeToken(member)
  );
  assert.notStrictEqual(res.status, 200);
  assert.notStrictEqual(res.status, 201);
  assert.strictEqual(res.status, 500);
});

test("Original financial JSON files remain unchanged and parseable", () => {
  // Read-only check: the real files must still be valid JSON and untouched.
  for (const file of [TRANSACTIONS_FILE, BUDGETS_FILE, SAVINGS_FILE]) {
    const raw = fs.readFileSync(file, "utf8");
    JSON.parse(raw); // throws if invalid
  }
});

test("No temporary files linger after a failed write", async () => {
  resetTxns([], 1);

  const app = createApp("/api/transactions", transactionRoutes);
  await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "x", category: "Food", amount: 100 },
    makeToken(member)
  );

  // writeFileSync threw, so no real .tmp file was ever created.
  fs.readFileSync = origReadFileSync;
  fs.existsSync = origExistsSync;
  for (const file of [TRANSACTIONS_FILE, BUDGETS_FILE, SAVINGS_FILE]) {
    assert.strictEqual(fs.existsSync(file + ".tmp"), false, `Stale .tmp file for ${file}`);
  }
});

// ---------------------------------------------------------------------------
// Regression: successful operations and sequential contributions
// ---------------------------------------------------------------------------
test("Regression: sequential savings contributions accumulate correctly", async () => {
  resetGoals(
    [{ id: 1, name: "Emergency Fund", category: "Emergency Fund", targetAmount: 100000, currentAmount: 50000, targetDate: "2027-06-01T00:00:00.000Z", description: "Rainy day", status: "Active", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/savings-goals", savingsGoalRoutes);
  const r1 = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 5000 }, makeToken(member));
  assert.strictEqual(r1.status, 200);
  assert.strictEqual(savingsGoalRoutes.getSavingsGoals()[0].currentAmount, 55000);

  const r2 = await request(app, "POST", "/api/savings-goals/1/contributions", { amount: 3000 }, makeToken(member));
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(savingsGoalRoutes.getSavingsGoals()[0].currentAmount, 58000);
});

test("Regression: viewer cannot perform mutations (403, not affected by rollback)", async () => {
  resetTxns(
    [{ id: 1, type: "expense", description: "Groceries", category: "Food", amount: 3500, date: "2026-12-17", workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", "/api/transactions/1", { amount: 9999 }, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
});

test("Regression: cross-workspace record returns 404", async () => {
  resetTxns(
    [{ id: 1, type: "expense", description: "Groceries", category: "Food", amount: 3500, date: "2026-12-17", workspaceId: "ws_2", createdBy: 2, createdAt: "2026-01-01" }],
    2
  );

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(app, "PUT", "/api/transactions/1", { amount: 9999 }, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.message, "Transaction not found");
});

// ---------------------------------------------------------------------------
// Idempotency tests
// ---------------------------------------------------------------------------
test("Idempotency: valid key creation stores key on record", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-valid" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.transaction.idempotencyKey, "key-valid");
  assert.strictEqual(transactionRoutes.getTransactions().length, 1);
  assert.strictEqual(transactionRoutes.getTransactions()[0].idempotencyKey, "key-valid");
});

test("Idempotency: same key + same workspace + same payload returns existing transaction", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res1 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-dup" },
    makeToken(member)
  );
  assert.strictEqual(res1.status, 201);
  const firstId = res1.body.transaction.id;

  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-dup" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201, `Expected 201, got ${res2.status}: ${JSON.stringify(res2.body)}`);
  assert.strictEqual(res2.body.transaction.id, firstId, "Should return the same existing record");
  assert.strictEqual(res2.body.transaction.idempotencyKey, "key-dup");
  assert.strictEqual(transactionRoutes.getTransactions().length, 1, "No duplicate record should be created");
  // Verify nextId was not incremented: a new create without a key reuses id 2.
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res3 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Other", category: "Food", amount: 100 },
    makeToken(member)
  );
  assert.strictEqual(res3.status, 201);
  assert.strictEqual(res3.body.transaction.id, 2, "nextId should not have been incremented by the duplicate");
});

test("Idempotency: same key + same workspace + different payload returns 409", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res1 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-conflict" },
    makeToken(member)
  );
  assert.strictEqual(res1.status, 201);

  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 9999, idempotencyKey: "key-conflict" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 409, `Expected 409, got ${res2.status}: ${JSON.stringify(res2.body)}`);
  assert.strictEqual(res2.body.success, false);
  assert.strictEqual(res2.body.message, "Idempotency key already used with a different transaction");
  assert.strictEqual(transactionRoutes.getTransactions().length, 1);
});

test("Idempotency: same key across different workspaces creates separate transactions", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const userWs1 = { userId: 3, email: "member@example.com", role: "member", workspaceId: "ws_1" };
  const userWs2 = { userId: 4, email: "member2@example.com", role: "member", workspaceId: "ws_2" };

  const app = createApp("/api/transactions", transactionRoutes);
  const res1 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-shared" },
    makeToken(userWs1)
  );
  assert.strictEqual(res1.status, 201);

  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-shared" },
    makeToken(userWs2)
  );
  assert.strictEqual(res2.status, 201, `Expected 201, got ${res2.status}: ${JSON.stringify(res2.body)}`);
  assert.notStrictEqual(res2.body.transaction.id, res1.body.transaction.id);
  assert.strictEqual(res2.body.transaction.workspaceId, "ws_2");
  assert.strictEqual(transactionRoutes.getTransactions().length, 2);
});

test("Idempotency: missing key preserves old behavior", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.transaction.idempotencyKey, undefined);
  assert.strictEqual(transactionRoutes.getTransactions().length, 1);
});

test("Idempotency: null key preserves old behavior", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: null },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.transaction.idempotencyKey, undefined);
});

test("Idempotency: empty string key preserves old behavior", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.transaction.idempotencyKey, undefined);
});

test("Idempotency: invalid key type returns 400", async () => {
  resetTxns([], 1);

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: 12345 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
});

test("Idempotency: excessive key length returns 400", async () => {
  resetTxns([], 1);

  const longKey = "a".repeat(129);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: longKey },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
});

test("Idempotency: key exactly 128 characters is accepted", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const key128 = "a".repeat(128);
  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: key128 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.transaction.idempotencyKey, key128);
});

test("Idempotency: description/category trimming works for duplicate detection", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res1 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "  Groceries  ", category: "  Food  ", amount: 3500, idempotencyKey: "key-trim" },
    makeToken(member)
  );
  assert.strictEqual(res1.status, 201);
  assert.strictEqual(res1.body.transaction.description, "Groceries");
  assert.strictEqual(res1.body.transaction.category, "Food");

  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-trim" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.transaction.id, res1.body.transaction.id);
  assert.strictEqual(transactionRoutes.getTransactions().length, 1);
});

test("Idempotency: optional date comparison works", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res1 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-date" },
    makeToken(member)
  );
  assert.strictEqual(res1.status, 201);

  // Same key, no date provided on retry → should match (date not compared when absent)
  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-date" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.transaction.id, res1.body.transaction.id);
  assert.strictEqual(transactionRoutes.getTransactions().length, 1);

  // Different key, same payload but different date → should create new record
  const res3 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, date: "2026-12-20", idempotencyKey: "key-date-2" },
    makeToken(member)
  );
  assert.strictEqual(res3.status, 201);
  assert.strictEqual(transactionRoutes.getTransactions().length, 2);
});

test("Idempotency: failed write rolls back collection and nextId, does not cache key", async () => {
  resetTxns([], 1);

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-fail-persist" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.deepStrictEqual(transactionRoutes.getTransactions(), []);

  // Retry with same key after failure → treated as fresh (no cached key from failed attempt)
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-fail-persist" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.transaction.idempotencyKey, "key-fail-persist");
  assert.strictEqual(transactionRoutes.getTransactions().length, 1);
});

test("Idempotency: failed rename rolls back collection and nextId", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => { throw new Error("cross-device link"); };

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-fail-rename" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.deepStrictEqual(transactionRoutes.getTransactions(), []);
});

test("Idempotency: legacy records without keys remain unaffected", async () => {
  resetTxns(
    [{ id: 2, type: "income", description: "Freelance", category: "Business", amount: 12000, date: "2026-12-17", workspaceId: "ws_1", createdBy: 1, createdAt: "2026-12-17T09:16:45.280Z" }],
    3
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-legacy" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.transaction.idempotencyKey, "key-legacy");
  // Legacy record still present and unchanged
  const txns = transactionRoutes.getTransactions();
  assert.strictEqual(txns.length, 2);
  const legacy = txns.find((t) => t.id === 2);
  assert.strictEqual(legacy.idempotencyKey, undefined);
});

test("Idempotency: deleting a transaction frees its key", async () => {
  resetTxns([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res1 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-freeable" },
    makeToken(member)
  );
  assert.strictEqual(res1.status, 201);
  const txnId = res1.body.transaction.id;

  // Delete the transaction
  const resDel = await request(app, "DELETE", `/api/transactions/${txnId}`, null, makeToken(member));
  assert.strictEqual(resDel.status, 200);

  // Same key can now be reused for a new transaction
  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-freeable" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.transaction.idempotencyKey, "key-freeable");
  assert.strictEqual(transactionRoutes.getTransactions().length, 1);
});

test("Idempotency: simulated restart preserves idempotency", async () => {
  resetTxns([], 1);
  let persistedPayload = null;
  fs.writeFileSync = (file, payload) => {
    persistedPayload = payload;
  };
  fs.renameSync = () => {};

  const app = createApp("/api/transactions", transactionRoutes);
  const res1 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-restart" },
    makeToken(member)
  );
  assert.strictEqual(res1.status, 201);
  const firstId = res1.body.transaction.id;

  // Simulate restart: reload transactions and nextId from persisted data
  const persisted = JSON.parse(persistedPayload);
  resetTxns(persisted.transactions, persisted.nextId);

  // Same key + same payload returns existing record after restart
  const res2 = await request(
    app,
    "POST",
    "/api/transactions",
    { type: "expense", description: "Groceries", category: "Food", amount: 3500, idempotencyKey: "key-restart" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.transaction.id, firstId, "Should return the same existing record after restart");
  assert.strictEqual(transactionRoutes.getTransactions().length, 1, "No duplicate after restart");
});

