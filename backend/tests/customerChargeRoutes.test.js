// Stage 8 Phase 4A — Customer charges backend tests.
// Covers: POST /api/customers/:id/charges, GET /api/customers/:id/charges,
// validation, workspace isolation, RBAC, persistence rollback.
// Uses Node.js built-in node:test, node:assert, http, express, jsonwebtoken.
// Mirrors the production middleware chain: authenticateToken + requireWorkspaceAccess().
// Mocks fs write operations so no persistent charge JSON files are modified.

// Set a deterministic JWT secret before requiring auth-dependent modules.
process.env.JWT_SECRET = "test-secret-customer-charges-phase-4a";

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
const CHARGES_FILE = path.join(DATA_DIR, "customer-charges.json");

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

// Mocks: empty charges data, dir exists.
// writeFileSync/renameSync throw by default so an unexpected saveData call
// fails loudly instead of touching disk. Success-oriented tests override to
// no-op mocks (never the real functions).
function installMocks() {
  fs.readFileSync = (file, encoding) => {
    const fileStr = String(file);
    if (fileStr.includes("customer-charges.json")) {
      return JSON.stringify({ charges: [], nextId: 1 });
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

const customerChargeRoutes = require("../routes/customerChargeRoutes");

// Restore read/exists/mkdir after module load (state already populated).
// writeFileSync/renameSync stay mocked until beforeEach re-installs.
fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

const { resetTestState: resetCharges } = customerChargeRoutes;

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
// GET /api/customers/:id/charges
// ---------------------------------------------------------------------------
test("GET /api/customers/:id/charges returns empty list for customer with no charges", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(app, "GET", "/api/customers/1/charges", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.customerId, 1);
  assert.deepStrictEqual(res.body.charges, []);
  assert.strictEqual(res.body.count, 0);
});

test("GET /api/customers/:id/charges returns only charges for the specified customer and workspace", async () => {
  resetCharges(
    [
      { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
      { id: 2, customerId: 1, workspaceId: "ws_2", amountMinor: 3000, chargeDate: "2026-12-02T10:00:00.000Z", createdBy: 6, createdAt: "2026-12-02T10:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z" },
    ],
    3
  );
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(app, "GET", "/api/customers/1/charges", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.count, 1);
  assert.strictEqual(res.body.charges[0].workspaceId, "ws_1");
  assert.strictEqual(res.body.charges[0].amountMinor, 5000);
});

test("GET /api/customers/:id/charges returns empty for cross-workspace customerId", async () => {
  resetCharges(
    [{ id: 1, customerId: 1, workspaceId: "ws_2", amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 6, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }],
    2
  );
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(app, "GET", "/api/customers/1/charges", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.count, 0);
  assert.deepStrictEqual(res.body.charges, []);
});

test("GET /api/customers/:id/charges viewer can read → 200", async () => {
  resetCharges(
    [{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }],
    2
  );
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(app, "GET", "/api/customers/1/charges", null, makeToken(viewer));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.count, 1);
});

// ---------------------------------------------------------------------------
// POST /api/customers/:id/charges
// ---------------------------------------------------------------------------
test("POST /api/customers/:id/charges returns 201 for valid new charge", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    {
      amountMinor: 5000,
      chargeDate: "2026-12-01T10:00:00.000Z",
      currency: "KES",
      description: "Office supplies",
      reference: "INV-001",
    },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.charge.customerId, 1);
  assert.strictEqual(res.body.charge.amountMinor, 5000);
  assert.strictEqual(res.body.charge.workspaceId, "ws_1");
  assert.strictEqual(res.body.charge.createdBy, 3);
  assert.strictEqual(res.body.charge.id, 1);
  assert.strictEqual(res.body.charge.currency, "KES");
  assert.strictEqual(res.body.charge.description, "Office supplies");
  assert.strictEqual(res.body.charge.reference, "INV-001");
});

test("POST /api/customers/:id/charges defaults currency to KES", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.charge.currency, "KES");
});

test("POST /api/customers/:id/charges assigns correct workspaceId from authenticated user", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.charge.workspaceId, "ws_1");
});

test("POST /api/customers/:id/charges returns 400 for missing amount", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/charges returns 400 for amount <= 0", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 0, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/charges returns 400 for non-integer amount", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000.50, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/charges returns 400 for missing chargeDate", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000 },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/charges returns 400 for invalid chargeDate", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "not-a-date" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/charges returns 400 for future chargeDate", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2030-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.ok(res.body.message.includes("future"));
});

test("POST /api/customers/:id/charges allows today's date", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const today = new Date();
  const todayISO = today.toISOString();
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: todayISO },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
});

test("POST /api/customers/:id/charges viewer is blocked → 403", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(viewer)
  );
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/charges owner can create → 201", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(owner)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

test("POST /api/customers/:id/charges admin can create → 201", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(admin)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

// ---------------------------------------------------------------------------
// Customer ownership validation (POST)
// ---------------------------------------------------------------------------
test("POST /api/customers/:id/charges rejects nonexistent customer → 404", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/999/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Customer not found");
  // No charge was created
  assert.deepStrictEqual(customerChargeRoutes.getCharges(), []);
});

test("POST /api/customers/:id/charges rejects customer in different workspace → 404", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/2/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(otherWorkspaceUser)
  );
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Customer not found");
  // No charge was created
  assert.deepStrictEqual(customerChargeRoutes.getCharges(), []);
});

test("POST /api/customers/:id/charges rejected request does not create a charge", async () => {
  resetCharges([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);

  // Attempt with nonexistent customer
  await request(
    app,
    "POST",
    "/api/customers/999/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );

  // Attempt with cross-workspace customer
  await request(
    app,
    "POST",
    "/api/customers/2/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(otherWorkspaceUser)
  );

  // Collection remains empty
  assert.deepStrictEqual(customerChargeRoutes.getCharges(), []);
});

test("POST /api/customers/:id/charges existing records unchanged after rejected request", async () => {
  resetCharges(
    [
      {
        id: 1,
        customerId: 1,
        workspaceId: "ws_1",
        amountMinor: 5000,
        chargeDate: "2026-12-01T10:00:00.000Z",
        createdBy: 3,
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ],
    2
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);

  const before = customerChargeRoutes.getCharges();
  assert.strictEqual(before.length, 1);

  // Rejected POST (nonexistent customer)
  await request(
    app,
    "POST",
    "/api/customers/999/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );

  // Rejected POST (cross-workspace customer)
  await request(
    app,
    "POST",
    "/api/customers/2/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(otherWorkspaceUser)
  );

  // Existing record unchanged
  const after = customerChargeRoutes.getCharges();
  assert.strictEqual(after.length, 1);
  assert.strictEqual(after[0].id, 1);
  assert.strictEqual(after[0].amountMinor, 5000);
});

// ---------------------------------------------------------------------------
// Persistence rollback
// ---------------------------------------------------------------------------
test("Failed POST restores collection and nextId (writeFileSync throws)", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.deepStrictEqual(customerChargeRoutes.getCharges(), []);

  // Retry succeeds when persistence is restored
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.charge.id, 1);
});

test("Failed writes never return a successful HTTP response", async () => {
  resetCharges([], 1);
  const app = createApp("/api/customers/:id/charges", customerChargeRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/charges",
    { amountMinor: 5000, chargeDate: "2026-12-01T10:00:00.000Z" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500);
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("resetTestState restores clean state", () => {
  resetCharges([], 1);
  assert.deepStrictEqual(customerChargeRoutes.getCharges(), []);
});
