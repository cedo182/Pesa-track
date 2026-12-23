// Stage 7 Phase 1 — Integration tests for POST/PUT/DELETE budget routes
// Uses Node.js built-in node:test, node:assert, and http
// Does not modify any persistent financial JSON files.
// Uses fresh in-memory data for every test via resetTestState().

const { test } = require("node:test");
const assert = require("node:assert");
const http = require("http");
const express = require("express");
const fs = require("fs");

// ---------------------------------------------------------------------------
// Mock fs before requiring budgetRoutes so module-level loadData() does not
// read from persistent budgets.json.
// ---------------------------------------------------------------------------
const origReadFileSync = fs.readFileSync;
const origWriteFileSync = fs.writeFileSync;
const origRenameSync = fs.renameSync;
const origExistsSync = fs.existsSync;
const origMkdirSync = fs.mkdirSync;

fs.readFileSync = (file, encoding) => {
  const fileStr = String(file);
  if (fileStr.includes("budgets.json")) {
    return JSON.stringify({ budgets: [], nextId: 1 });
  }
  if (fileStr.includes("transactions.json")) {
    return JSON.stringify({ transactions: [], nextId: 1 });
  }
  return origReadFileSync(file, encoding);
};
fs.writeFileSync = () => {};
fs.renameSync = () => {};
fs.existsSync = () => true;
fs.mkdirSync = () => {};

const budgetRoutes = require("../routes/budgetRoutes");

fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

const { resetTestState } = budgetRoutes;

// ---------------------------------------------------------------------------
// Helper: make an HTTP request to the test server
// ---------------------------------------------------------------------------
function request(app, method, url, body, user) {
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

      // Simulate authentication middleware setting req.user
      if (user) {
        // We inject req.user via a wrapper below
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
// Helper: create a test Express app with budgetRoutes and mock auth
// ---------------------------------------------------------------------------
function createTestApp(userOverride) {
  const app = express();
  app.use(express.json({ limit: "10kb" }));

  // Mock authentication: set req.user before routes run
  app.use((req, res, next) => {
    req.user = {
      userId: userOverride?.userId ?? 1,
      email: "test@example.com",
      role: userOverride?.role ?? "member",
      workspaceId: userOverride?.workspaceId ?? "ws_1",
    };
    next();
  });

  app.use("/api/budgets", budgetRoutes);

  return app;
}

// ---------------------------------------------------------------------------
// Helper: make request with user context
// We need to inject req.user. Since http module can't set req.user directly,
// we wrap the app with a middleware that reads a special header.
// ---------------------------------------------------------------------------
function requestWithUser(app, method, url, body, user) {
  return new Promise((resolve) => {
    // Create a wrapper app that injects user from header
    const wrapper = express();
    wrapper.use(express.json({ limit: "10kb" }));
    wrapper.use((req, res, next) => {
      const headerUser = req.headers["x-test-user"];
      if (headerUser) {
        try {
          req.user = JSON.parse(headerUser);
        } catch (e) {
          req.user = user;
        }
      } else {
        req.user = user;
      }
      next();
    });
    wrapper.use("/api/budgets", budgetRoutes);

    const server = wrapper.listen(0, () => {
      const port = server.address().port;
      const options = {
        hostname: "localhost",
        port,
        path: url,
        method,
        headers: {
          "Content-Type": "application/json",
        },
      };

      if (user) {
        options.headers["x-test-user"] = JSON.stringify(user);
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

const user1 = { userId: 1, email: "user1@example.com", role: "member", workspaceId: "ws_1" };
const user2 = { userId: 2, email: "user2@example.com", role: "member", workspaceId: "ws_2" };

// ---------------------------------------------------------------------------
// POST /api/budgets
// ---------------------------------------------------------------------------
test("POST /api/budgets returns 201 for valid new budget", async () => {
  resetTestState([], 1);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "Food",
    limit: 10000,
    period: "monthly",
    isActive: true,
  }, user1);
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.budget.category, "Food");
  assert.strictEqual(res.body.budget.limit, 10000);
  assert.strictEqual(res.body.budget.workspaceId, "ws_1");
});

test("POST /api/budgets returns 400 for empty category", async () => {
  resetTestState([], 1);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "",
    limit: 10000,
    period: "monthly",
  }, user1);
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/budgets returns 400 for limit <= 0", async () => {
  resetTestState([], 1);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "Food",
    limit: 0,
    period: "monthly",
  }, user1);
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
});

test("POST /api/budgets returns 400 for custom period missing endDate", async () => {
  resetTestState([], 1);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "Food",
    limit: 1000,
    period: "custom",
    startDate: "2026-12-01",
  }, user1);
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.ok(res.body.message.includes("Custom period requires both"));
});

test("POST /api/budgets returns 400 for custom period missing startDate", async () => {
  resetTestState([], 1);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "Food",
    limit: 1000,
    period: "custom",
    endDate: "2026-12-31",
  }, user1);
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
});

test("POST /api/budgets returns 400 for startDate > endDate", async () => {
  resetTestState([], 1);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "Food",
    limit: 1000,
    period: "custom",
    startDate: "2026-12-20",
    endDate: "2026-12-01",
  }, user1);
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
});

test("POST /api/budgets returns 409 for duplicate active category in same workspace", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-01" },
  ], 2);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "food", // lowercase - case-insensitive match
    limit: 5000,
    period: "monthly",
    isActive: true,
  }, user1);
  assert.strictEqual(res.status, 409, `Expected 409, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/budgets allows inactive budget with no conflict", async () => {
  resetTestState([], 1);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "Food",
    limit: 5000,
    period: "monthly",
    isActive: false,
  }, user1);
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.budget.isActive, false);
});

test("POST /api/budgets allows active budget when existing inactive budget conflicts", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: false, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-01" },
  ], 2);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "Food",
    limit: 5000,
    period: "monthly",
    isActive: true,
  }, user1);
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("POST /api/budgets allows same category in different workspace", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-01" },
  ], 2);
  const app = createTestApp(user2); // ws_2
  const res = await requestWithUser(app, "POST", "/api/budgets", {
    category: "Food",
    limit: 5000,
    period: "monthly",
    isActive: true,
  }, user2);
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.budget.workspaceId, "ws_2");
});

// ---------------------------------------------------------------------------
// PUT /api/budgets/:id
// ---------------------------------------------------------------------------
test("PUT /api/budgets/:id limit-only edit succeeds despite pre-existing conflicts", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-01" },
    { id: 2, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-02" },
  ], 3);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "PUT", "/api/budgets/1", {
    limit: 5000,
  }, user1);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.budget.limit, 5000);
  assert.strictEqual(res.body.budget.category, "Food");
});

test("PUT /api/budgets/:id deactivation succeeds", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-01" },
  ], 2);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "PUT", "/api/budgets/1", {
    isActive: false,
  }, user1);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.budget.isActive, false);
});

test("PUT /api/budgets/:id category change removing conflict succeeds", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-01" },
    { id: 2, category: "Transport", limit: 5000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-02" },
  ], 3);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "PUT", "/api/budgets/2", {
    category: "Entertainment",
  }, user1);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.budget.category, "Entertainment");
});

test("PUT /api/budgets/:id returns 409 for newly introduced conflict", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-01" },
    { id: 2, category: "Transport", limit: 5000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-02" },
  ], 3);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "PUT", "/api/budgets/2", {
    category: "Food", // conflicts with budget id 1
  }, user1);
  assert.strictEqual(res.status, 409, `Expected 409, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("PUT /api/budgets/:id returns 404 for non-existent budget", async () => {
  resetTestState([], 1);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "PUT", "/api/budgets/999", {
    limit: 5000,
  }, user1);
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
});

test("PUT /api/budgets/:id returns 403 for member editing another user's budget", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 99, createdAt: "2026-01-01" },
  ], 2);
  const app = createTestApp(user1); // userId: 1, but budget createdBy: 99
  const res = await requestWithUser(app, "PUT", "/api/budgets/1", {
    limit: 5000,
  }, user1);
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}: ${JSON.stringify(res.body)}`);
});

test("PUT /api/budgets/:id returns 404 for budget in different workspace", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_2", createdBy: 2, createdAt: "2026-01-01" },
  ], 2);
  const app = createTestApp(user1); // ws_1
  const res = await requestWithUser(app, "PUT", "/api/budgets/1", {
    limit: 5000,
  }, user1);
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
});

// ---------------------------------------------------------------------------
// DELETE /api/budgets/:id
// ---------------------------------------------------------------------------
test("DELETE /api/budgets/:id removes own budget", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_1", createdBy: 1, createdAt: "2026-01-01" },
  ], 2);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "DELETE", "/api/budgets/1", null, user1);
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
});

test("DELETE /api/budgets/:id returns 404 for different workspace", async () => {
  resetTestState([
    { id: 1, category: "Food", limit: 10000, period: "monthly", startDate: null, endDate: null, isActive: true, workspaceId: "ws_2", createdBy: 2, createdAt: "2026-01-01" },
  ], 2);
  const app = createTestApp(user1);
  const res = await requestWithUser(app, "DELETE", "/api/budgets/1", null, user1);
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("resetTestState restores clean state", () => {
  resetTestState([], 1);
  assert.deepStrictEqual(budgetRoutes.getBudgets(), []);
});
