// PesaTrack Phase 2 — Customer payments backend tests.
//
// Covers: POST /api/customers/:id/payments, GET /api/customers/:id/payments,
// validation, workspace isolation, outstanding-balance enforcement, currency
// consistency, idempotency keys, RBAC, persistence rollback.
//
// Uses Node.js built-in node:test, node:assert, http, express, jsonwebtoken.
// Mirrors the production middleware chain: authenticateToken + requireWorkspaceAccess().
// Mocks fs write operations so no persistent JSON files are modified.

// Set a deterministic JWT secret before requiring auth-dependent modules.
process.env.JWT_SECRET = "test-secret-customer-payments-phase-2";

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
const PAYMENTS_FILE = path.join(DATA_DIR, "customer-payments.json");
const CUSTOMERS_FILE = path.join(DATA_DIR, "customers.json");
const CHARGES_FILE = path.join(DATA_DIR, "customer-charges.json");
const TRANSACTIONS_FILE = path.join(DATA_DIR, "transactions.json");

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

// Mocks: empty payments data, dir exists.
// writeFileSync/renameSync throw by default so an unexpected saveData call
// fails loudly instead of touching disk. Success-oriented tests override to
// no-op mocks (never the real functions).
// customers.json / customer-charges.json return per-test seeded data so each
// request re-reads the latest seeded customers and charges.
let mockCustomers = { customers: [], nextId: 2 };
let mockCharges = { charges: [], nextId: 1 };

function installMocks() {
  fs.readFileSync = (file, encoding) => {
    const fileStr = String(file);
    if (fileStr.includes("customer-payments.json")) {
      return JSON.stringify({ payments: [], nextId: 1 });
    }
    if (fileStr.includes("customers.json")) {
      return JSON.stringify(mockCustomers);
    }
    if (fileStr.includes("customer-charges.json")) {
      return JSON.stringify(mockCharges);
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

const customerPaymentRoutes = require("../routes/customerPaymentRoutes");

// Restore read/exists/mkdir after module load (state already populated).
// writeFileSync/renameSync stay mocked until beforeEach re-installs.
fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

const { resetTestState: resetPayments, getPayments } = customerPaymentRoutes;

// ---------------------------------------------------------------------------
// Test users
// ---------------------------------------------------------------------------
const owner = { userId: 1, email: "owner@example.com", role: "owner", workspaceId: "ws_1" };
const admin = { userId: 2, email: "admin@example.com", role: "admin", workspaceId: "ws_1" };
const member = { userId: 3, email: "member@example.com", role: "member", workspaceId: "ws_1" };
const otherMember = { userId: 4, email: "othermember@example.com", role: "member", workspaceId: "ws_1" };
const viewer = { userId: 5, email: "viewer@example.com", role: "viewer", workspaceId: "ws_1" };
const otherWorkspaceUser = { userId: 6, email: "otherws@example.com", role: "member", workspaceId: "ws_2" };

const nowIso = () => new Date().toISOString();

function seedCustomers(customers) {
  mockCustomers = { customers, nextId: Math.max(0, ...customers.map((c) => c.id || 0)) + 1 };
}

function seedCharges(charges) {
  mockCharges = { charges, nextId: Math.max(0, ...charges.map((c) => c.id || 0)) + 1 };
}

const ws1Customers = [
  { id: 1, name: "Grace", email: "grace@example.com", workspaceId: "ws_1", createdBy: 1, createdAt: nowIso(), updatedAt: nowIso() },
];
const ws2Customers = [
  { id: 2, name: "Other WS Customer", workspaceId: "ws_2", createdBy: 6, createdAt: nowIso(), updatedAt: nowIso() },
];
const allCustomers = [...ws1Customers, ...ws2Customers];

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
// GET /api/customers/:id/payments
// ---------------------------------------------------------------------------
test("GET /api/customers/:id/payments returns empty list for customer with no payments", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "GET", "/api/customers/1/payments", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.customerId, 1);
  assert.deepStrictEqual(res.body.payments, []);
  assert.strictEqual(res.body.count, 0);
});

test("GET /api/customers/:id/payments returns only payments for the specified customer and workspace", async () => {
  resetPayments(
    [
      { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
      { id: 2, customerId: 1, workspaceId: "ws_2", amountMinor: 3000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-02T10:00:00.000Z", createdBy: 6, createdAt: "2026-12-02T10:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z" },
      { id: 3, customerId: 2, workspaceId: "ws_1", amountMinor: 1000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    ],
    4
  );
  seedCustomers(allCustomers);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "GET", "/api/customers/1/payments", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.count, 1);
  assert.strictEqual(res.body.payments[0].workspaceId, "ws_1");
  assert.strictEqual(res.body.payments[0].amountMinor, 5000);
});

test("GET /api/customers/:id/payments returns empty for cross-workspace customer payments", async () => {
  resetPayments(
    [{ id: 1, customerId: 1, workspaceId: "ws_2", amountMinor: 5000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-01T10:00:00.000Z", createdBy: 6, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }],
    2
  );
  seedCustomers(ws2Customers);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "GET", "/api/customers/1/payments", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.count, 0);
  assert.deepStrictEqual(res.body.payments, []);
});

test("GET /api/customers/:id/payments viewer can read → 200", async () => {
  resetPayments(
    [{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }],
    2
  );
  seedCustomers(ws1Customers);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "GET", "/api/customers/1/payments", null, makeToken(viewer));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.count, 1);
});

test("GET /api/customers/:id/payments without token → 401", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "GET", "/api/customers/1/payments", null, undefined);
  assert.strictEqual(res.status, 401, `Expected 401, got ${res.status}`);
});

// ---------------------------------------------------------------------------
// POST /api/customers/:id/payments — valid payments
// ---------------------------------------------------------------------------
test("POST /api/customers/:id/payments returns 201 for valid full payment", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    {
      amountMinor: 10000,
      paymentDate: "2026-12-01T10:00:00.000Z",
      paymentMethod: "bank_transfer",
      currency: "KES",
      description: "Invoice payment",
      reference: "RCPT-001",
    },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.payment.customerId, 1);
  assert.strictEqual(res.body.payment.amountMinor, 10000);
  assert.strictEqual(res.body.payment.workspaceId, "ws_1");
  assert.strictEqual(res.body.payment.currency, "KES");
  assert.strictEqual(res.body.payment.paymentMethod, "bank_transfer");
  assert.strictEqual(res.body.payment.paymentDate, "2026-12-01T10:00:00.000Z");
  assert.strictEqual(res.body.payment.description, "Invoice payment");
  assert.strictEqual(res.body.payment.reference, "RCPT-001");
  assert.strictEqual(res.body.payment.createdBy, 3);
  assert.strictEqual(res.body.payment.id, 1);
  assert.strictEqual(res.body.payment.idempotencyKey, undefined);
  assert.ok(res.body.payment.createdAt);
  assert.ok(res.body.payment.updatedAt);
});

test("POST /api/customers/:id/payments returns 201 for valid partial payment", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 4000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.payment.amountMinor, 4000);
  assert.strictEqual(res.body.payment.currency, "KES");
});

test("POST /api/customers/:id/payments defaults currency to KES", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.payment.currency, "KES");
});

test("POST /api/customers/:id/payments accepts all supported payment methods", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const methods = ["cash", "mobile_money", "bank_transfer", "cheque", "card"];
  let outstanding = 10000;
  for (const method of methods) {
    const res = await request(
      app,
      "POST",
      "/api/customers/1/payments",
      { amountMinor: 1000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: method },
      makeToken(member)
    );
    assert.strictEqual(res.status, 201, `Expected 201 for ${method}, got ${res.status}: ${JSON.stringify(res.body)}`);
    assert.strictEqual(res.body.payment.paymentMethod, method);
    outstanding -= 1000;
    assert.ok(outstanding >= 0);
  }
  assert.strictEqual(getPayments().length, 5);
});

test("POST /api/customers/:id/payments allows today's paymentDate", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const today = new Date();
  const todayISO = today.toISOString();
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 5000, paymentDate: todayISO, paymentMethod: "cash" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
});

test("POST /api/customers/:id/payments assigns workspaceId and createdBy from authenticated user", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.payment.workspaceId, "ws_1");
  assert.strictEqual(res.body.payment.createdBy, 3);
});

test("POST /api/customers/:id/payments full payment exhausts outstanding balance, next payment is rejected", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);

  const r1 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 6000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(r1.status, 201, `Expected 201, got ${r1.status}`);

  const r2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 4000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(r2.status, 201, `Expected 201, got ${r2.status}`);

  // Outstanding balance is now 0: any further payment exceeds it.
  const r3 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 1, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(r3.status, 400, `Expected 400, got ${r3.status}: ${JSON.stringify(r3.body)}`);
  assert.ok(r3.body.message.includes("outstanding"));
  assert.strictEqual(getPayments().length, 2);
});

test("POST /api/customers/:id/payments rejects payment exceeding outstanding balance → 400", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 15000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
  assert.ok(res.body.message.includes("outstanding"), `Expected message to mention outstanding balance: ${res.body.message}`);
  assert.strictEqual(getPayments().length, 0);
});

test("POST /api/customers/:id/payments rejects payment when customer has no charges (outstanding is 0) → 400", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 1000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(getPayments().length, 0);
});

test("POST /api/customers/:id/payments outstanding balance is workspace-scoped", async () => {
  resetPayments([], 1);
  // Customer 1 exists in both workspaces (same id, different workspaceId).
  seedCustomers([
    { id: 1, name: "Grace", workspaceId: "ws_1", createdBy: 1, createdAt: nowIso(), updatedAt: nowIso() },
    { id: 1, name: "Grace", workspaceId: "ws_2", createdBy: 6, createdAt: nowIso(), updatedAt: nowIso() },
  ]);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_2", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 6, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);

  const r1 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 10000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(r1.status, 201, `Expected 201, got ${r1.status}`);

  // Same customer id, different workspace: separate outstanding balance.
  const r2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 10000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(otherWorkspaceUser));
  assert.strictEqual(r2.status, 201, `Expected 201, got ${r2.status}: ${JSON.stringify(r2.body)}`);
  assert.strictEqual(r2.body.payment.workspaceId, "ws_2");
  assert.strictEqual(getPayments().length, 2);
});

// ---------------------------------------------------------------------------
// POST /api/customers/:id/payments — validation errors
// ---------------------------------------------------------------------------
test("POST /api/customers/:id/payments returns 400 for missing amount", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for amount <= 0", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 0, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for negative amount", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: -100, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for non-integer amount", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000.50, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for amount that is not a safe integer", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: Number.MAX_SAFE_INTEGER + 1, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for missing paymentDate", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for invalid paymentDate", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "not-a-date", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for future paymentDate", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2030-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.ok(res.body.message.includes("future"));
});

test("POST /api/customers/:id/payments returns 400 for unsupported payment method", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "paypal" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for non-string payment method", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: 123 }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments returns 400 for non-string currency", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", currency: 123 }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

// ---------------------------------------------------------------------------
// Customer ownership validation (POST)
// ---------------------------------------------------------------------------
test("POST /api/customers/:id/payments rejects nonexistent customer → 404", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/999/payments",
    { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Customer not found");
  assert.deepStrictEqual(getPayments(), []);
});

test("POST /api/customers/:id/payments rejects customer in different workspace → 404", async () => {
  resetPayments([], 1);
  seedCustomers(allCustomers);
  seedCharges([]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/2/payments",
    { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Customer not found");
  assert.deepStrictEqual(getPayments(), []);
});

test("POST /api/customers/:id/payments rejects cross-workspace user → 404", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" },
    makeToken(otherWorkspaceUser)
  );
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.deepStrictEqual(getPayments(), []);
});

test("POST /api/customers/:id/payments rejected request does not create a payment", async () => {
  resetPayments([], 1);
  seedCustomers(allCustomers);
  seedCharges([]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);

  await request(app, "POST", "/api/customers/999/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  await request(app, "POST", "/api/customers/2/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(otherWorkspaceUser));

  assert.deepStrictEqual(getPayments(), []);
});

test("POST /api/customers/:id/payments existing records unchanged after rejected request", async () => {
  resetPayments(
    [{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 4000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }],
    2
  );
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);

  assert.strictEqual(getPayments().length, 1);

  await request(app, "POST", "/api/customers/999/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  await request(app, "POST", "/api/customers/2/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));

  const after = getPayments();
  assert.strictEqual(after.length, 1);
  assert.strictEqual(after[0].id, 1);
  assert.strictEqual(after[0].amountMinor, 4000);
});

// ---------------------------------------------------------------------------
// Currency consistency
// ---------------------------------------------------------------------------
test("POST /api/customers/:id/payments rejects currency that does not match existing charges → 400", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", currency: "USD" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
  assert.ok(res.body.message.includes("KES"), `Expected currency mismatch message: ${res.body.message}`);
  assert.strictEqual(getPayments().length, 0);
});

test("POST /api/customers/:id/payments accepts payment in the charge currency → 201", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers/1/payments",
    { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", currency: "KES" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.payment.currency, "KES");
});

// ---------------------------------------------------------------------------
// Multi-currency regression (identified during Phase 2 verification)
// ---------------------------------------------------------------------------
test("POST /api/customers/:id/payments multi-currency: charges in KES and USD tracked separately", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "USD", chargeDate: "2026-12-02T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-02T10:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);

  // KES payment only offsets KES charge
  const r1 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 4000, paymentDate: "2026-12-03T10:00:00.000Z", paymentMethod: "cash", currency: "KES" }, makeToken(member));
  assert.strictEqual(r1.status, 201, `Expected 201, got ${r1.status}: ${JSON.stringify(r1.body)}`);

  // USD payment only offsets USD charge
  const r2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 2000, paymentDate: "2026-12-04T10:00:00.000Z", paymentMethod: "cash", currency: "USD" }, makeToken(member));
  assert.strictEqual(r2.status, 201, `Expected 201, got ${r2.status}: ${JSON.stringify(r2.body)}`);

  // USD payment cannot be applied to KES charge (would exceed USD outstanding)
  const r3 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 10000, paymentDate: "2026-12-05T10:00:00.000Z", paymentMethod: "cash", currency: "USD" }, makeToken(member));
  assert.strictEqual(r3.status, 400, `Expected 400, got ${r3.status}: ${JSON.stringify(r3.body)}`);
  assert.ok(r3.body.message.includes("outstanding"));

  // KES payment cannot exceed remaining KES outstanding
  const r4 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-06T10:00:00.000Z", paymentMethod: "cash", currency: "KES" }, makeToken(member));
  assert.strictEqual(r4.status, 400, `Expected 400, got ${r4.status}: ${JSON.stringify(r4.body)}`);

  assert.strictEqual(getPayments().length, 2);
});

// ---------------------------------------------------------------------------
// Idempotency
// ---------------------------------------------------------------------------
test("Idempotency: same key + same payload returns existing payment, no duplicate", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 20000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const payload = { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-dup" };

  const res1 = await request(app, "POST", "/api/customers/1/payments", payload, makeToken(member));
  assert.strictEqual(res1.status, 201, `Expected 201, got ${res1.status}`);
  const firstId = res1.body.payment.id;

  const res2 = await request(app, "POST", "/api/customers/1/payments", payload, makeToken(member));
  assert.strictEqual(res2.status, 201, `Expected 201, got ${res2.status}: ${JSON.stringify(res2.body)}`);
  assert.strictEqual(res2.body.payment.id, firstId, "Should return the same existing record");
  assert.strictEqual(res2.body.payment.idempotencyKey, "key-dup");
  assert.strictEqual(getPayments().length, 1, "No duplicate record should be created");

  // nextId was not incremented by the duplicate: a key-less create reuses id 2.
  const res3 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 1000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res3.status, 201);
  assert.strictEqual(res3.body.payment.id, 2, "nextId should not have been incremented by the duplicate");
});

test("Idempotency: same key + different payload returns 409", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 20000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res1 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-conflict" }, makeToken(member));
  assert.strictEqual(res1.status, 201);

  const res2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 9000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-conflict" }, makeToken(member));
  assert.strictEqual(res2.status, 409, `Expected 409, got ${res2.status}: ${JSON.stringify(res2.body)}`);
  assert.strictEqual(res2.body.success, false);
  assert.strictEqual(res2.body.message, "Idempotency key already used with a different payment");
  assert.strictEqual(getPayments().length, 1);
});

test("Idempotency: same key + different payment date returns 409", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 20000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-date" }, makeToken(member));

  const res2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-02T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-date" }, makeToken(member));
  assert.strictEqual(res2.status, 409, `Expected 409, got ${res2.status}: ${JSON.stringify(res2.body)}`);
  assert.strictEqual(getPayments().length, 1);
});

test("Idempotency: same key across different workspaces creates separate payments", async () => {
  resetPayments([], 1);
  // Customer 1 exists in both workspaces (same id, different workspaceId).
  seedCustomers([
    { id: 1, name: "Grace", workspaceId: "ws_1", createdBy: 1, createdAt: nowIso(), updatedAt: nowIso() },
    { id: 1, name: "Grace", workspaceId: "ws_2", createdBy: 6, createdAt: nowIso(), updatedAt: nowIso() },
  ]);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 20000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_2", amountMinor: 20000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 6, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res1 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-shared" }, makeToken(member));
  assert.strictEqual(res1.status, 201);

  const res2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-shared" }, makeToken(otherWorkspaceUser));
  assert.strictEqual(res2.status, 201, `Expected 201, got ${res2.status}: ${JSON.stringify(res2.body)}`);
  assert.notStrictEqual(res2.body.payment.id, res1.body.payment.id);
  assert.strictEqual(res2.body.payment.workspaceId, "ws_2");
  assert.strictEqual(getPayments().length, 2);
});

test("Idempotency: missing key creates a new payment every time", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 20000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res1 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res1.status, 201);
  assert.strictEqual(res1.body.payment.idempotencyKey, undefined);

  const res2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res2.status, 201);
  assert.notStrictEqual(res2.body.payment.id, res1.body.payment.id);
  assert.strictEqual(getPayments().length, 2);
});

test("Idempotency: null and empty-string keys preserve old behavior", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 20000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res1 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: null }, makeToken(member));
  assert.strictEqual(res1.status, 201);
  assert.strictEqual(res1.body.payment.idempotencyKey, undefined);

  const res2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 7000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "" }, makeToken(member));
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.payment.idempotencyKey, undefined);
  assert.strictEqual(getPayments().length, 2);
});

test("Idempotency: invalid key type returns 400", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: 12345 }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
});

test("Idempotency: excessive key length returns 400", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  const longKey = "a".repeat(129);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: longKey }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, false);
});

test("Idempotency: key exactly 128 characters is accepted", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const key128 = "a".repeat(128);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: key128 }, makeToken(member));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.payment.idempotencyKey, key128);
});

test("Idempotency: idempotency key is stored on the payment record", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-stored" }, makeToken(member));
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.payment.idempotencyKey, "key-stored");
  assert.strictEqual(getPayments()[0].idempotencyKey, "key-stored");
});

test("Idempotency: failed write rolls back and does not cache the key", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-fail-persist" }, makeToken(member));
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.deepStrictEqual(getPayments(), []);

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-fail-persist" }, makeToken(member));
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.payment.idempotencyKey, "key-fail-persist");
  assert.strictEqual(getPayments().length, 1);
});

test("Idempotency: simulated restart preserves idempotency", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  let persistedPayload = null;
  fs.writeFileSync = (file, payload) => { persistedPayload = payload; };
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res1 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-restart" }, makeToken(member));
  assert.strictEqual(res1.status, 201);
  const firstId = res1.body.payment.id;

  const persisted = JSON.parse(persistedPayload);
  resetPayments(persisted.payments, persisted.nextId);

  const res2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash", idempotencyKey: "key-restart" }, makeToken(member));
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.payment.id, firstId, "Should return the same existing record after restart");
  assert.strictEqual(getPayments().length, 1, "No duplicate after restart");
});

// ---------------------------------------------------------------------------
// RBAC
// ---------------------------------------------------------------------------
test("POST /api/customers/:id/payments viewer is blocked → 403", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers/:id/payments member can create → 201", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

test("POST /api/customers/:id/payments admin can create → 201", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(admin));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

test("POST /api/customers/:id/payments owner can create → 201", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(owner));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

test("POST /api/customers/:id/payments other member in same workspace can create → 201", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(otherMember));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

// ---------------------------------------------------------------------------
// Persistence rollback
// ---------------------------------------------------------------------------
test("Failed POST restores collection and nextId (writeFileSync throws)", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.deepStrictEqual(getPayments(), []);

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.payment.id, 1);
});

test("Failed renameSync returns 500 and restores state", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => { throw new Error("cross-device link"); };
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.deepStrictEqual(getPayments(), []);
});

test("Failed writes never return a successful HTTP response", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 5000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.notStrictEqual(res.status, 200);
  assert.notStrictEqual(res.status, 201);
  assert.strictEqual(res.status, 500);
});

// ---------------------------------------------------------------------------
// No Transaction records are created from customer payments
// ---------------------------------------------------------------------------
test("Customer payments never create Transaction records", async () => {
  resetPayments([], 1);
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};

  const readJson = (file) => JSON.parse(origReadFileSync(file, "utf8"));
  const transactionsBefore = readJson(TRANSACTIONS_FILE);
  const chargesBefore = readJson(CHARGES_FILE);
  const customersBefore = readJson(CUSTOMERS_FILE);

  const app = createApp("/api/customers/:id/payments", customerPaymentRoutes);
  const res = await request(app, "POST", "/api/customers/1/payments", { amountMinor: 4000, paymentDate: "2026-12-01T10:00:00.000Z", paymentMethod: "cash" }, makeToken(member));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);

  const transactionsAfter = readJson(TRANSACTIONS_FILE);
  const chargesAfter = readJson(CHARGES_FILE);
  const customersAfter = readJson(CUSTOMERS_FILE);

  assert.deepStrictEqual(transactionsAfter, transactionsBefore, "transactions.json must be unchanged");
  assert.deepStrictEqual(chargesAfter, chargesBefore, "customer-charges.json must be unchanged");
  assert.deepStrictEqual(customersAfter, customersBefore, "customers.json must be unchanged");
  assert.strictEqual(getPayments().length, 1);
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("resetTestState restores clean state", () => {
  resetPayments([], 1);
  assert.deepStrictEqual(getPayments(), []);
});
