// PesaTrack Phase 3 — Statements and receivables backend tests.
//
// Covers: GET /api/customers/:id/statement, GET /api/receivables,
// statement chronology and running balances, same-date deterministic ordering,
// partial and full payments, FIFO aging allocation, multiple customers and
// currencies, cross-workspace isolation, empty workspaces, customers with no
// charges, all four roles, no changes to existing financial data.
//
// Uses Node.js built-in node:test, node:assert, http, express, jsonwebtoken.
// Mirrors the production middleware chain: authenticateToken + requireWorkspaceAccess().
// Mocks fs read operations so no persistent JSON files are modified.

// Set a deterministic JWT secret before requiring auth-dependent modules.
process.env.JWT_SECRET = "test-secret-receivables-phase-3";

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
const CUSTOMERS_FILE = path.join(DATA_DIR, "customers.json");
const CHARGES_FILE = path.join(DATA_DIR, "customer-charges.json");
const PAYMENTS_FILE = path.join(DATA_DIR, "customer-payments.json");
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

// Mocks: read-only data returns per-test seeded values.
// writeFileSync/renameSync throw by default so an unexpected write call
// fails loudly instead of touching disk.
let mockCustomers = { customers: [], nextId: 2 };
let mockCharges = { charges: [], nextId: 1 };
let mockPayments = { payments: [], nextId: 1 };

function installMocks() {
  fs.readFileSync = (file, encoding) => {
    const fileStr = String(file);
    if (fileStr.includes("customers.json")) {
      return JSON.stringify(mockCustomers);
    }
    if (fileStr.includes("customer-charges.json")) {
      return JSON.stringify(mockCharges);
    }
    if (fileStr.includes("customer-payments.json")) {
      return JSON.stringify(mockPayments);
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

const receivablesRoutes = require("../routes/receivablesRoutes");

// Restore read/exists/mkdir after module load (state already populated).
// writeFileSync/renameSync stay mocked until beforeEach re-installs.
fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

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

function seedPayments(payments) {
  mockPayments = { payments, nextId: Math.max(0, ...payments.map((p) => p.id || 0)) + 1 };
}

const ws1Customers = [
  { id: 1, name: "Grace", workspaceId: "ws_1", createdBy: 1, createdAt: nowIso(), updatedAt: nowIso() },
  { id: 2, name: "Sam", workspaceId: "ws_1", createdBy: 1, createdAt: nowIso(), updatedAt: nowIso() },
];
const ws2Customers = [
  { id: 3, name: "Other WS Customer", workspaceId: "ws_2", createdBy: 6, createdAt: nowIso(), updatedAt: nowIso() },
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
// Statement date helpers
// ---------------------------------------------------------------------------

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

function daysBetween(dateA, dateB) {
  const a = startOfDay(dateA);
  const b = startOfDay(dateB);
  return Math.round((a - b) / (1000 * 60 * 60 * 24));
}

// ---------------------------------------------------------------------------
// GET /api/customers/:id/statement
// ---------------------------------------------------------------------------
test("GET /api/customers/:id/statement returns customer info and empty lists for no activity", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.customer.id, 1);
  assert.strictEqual(res.body.customer.name, "Grace");
  assert.strictEqual(res.body.workspaceId, "ws_1");
  assert.deepStrictEqual(res.body.charges, []);
  assert.deepStrictEqual(res.body.payments, []);
  assert.deepStrictEqual(res.body.history, []);
  assert.deepStrictEqual(res.body.totals.totalChargesByCurrency, {});
  assert.deepStrictEqual(res.body.totals.totalPaymentsByCurrency, {});
  assert.deepStrictEqual(res.body.outstandingByCurrency, {});
});

test("GET /api/customers/:id/statement returns customer with charges and payments", async () => {
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 4000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-05T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-05T10:00:00.000Z", updatedAt: "2026-12-05T10:00:00.000Z" },
  ]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.charges.length, 1);
  assert.strictEqual(res.body.charges[0].amountMinor, 10000); // positive
  assert.strictEqual(res.body.payments.length, 1);
  assert.strictEqual(res.body.payments[0].amountMinor, -4000); // negative (statement view)
  assert.strictEqual(res.body.history.length, 2);
  // History: charge first (earlier date), then payment
  assert.strictEqual(res.body.history[0].type, "charge");
  assert.strictEqual(res.body.history[0].amountMinor, 10000);
  assert.strictEqual(res.body.history[0].runningBalance, 10000);
  assert.strictEqual(res.body.history[1].type, "payment");
  assert.strictEqual(res.body.history[1].amountMinor, -4000);
  assert.strictEqual(res.body.history[1].runningBalance, 6000);
  assert.deepStrictEqual(res.body.outstandingByCurrency, { KES: 6000 });
});

test("GET /api/customers/:id/statement running balance is chronological", async () => {
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_1", amountMinor: 3000, currency: "KES", chargeDate: "2026-12-10T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 2000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-05T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-05T10:00:00.000Z", updatedAt: "2026-12-05T10:00:00.000Z" },
  ]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.history.length, 3);
  // Order: charge(Dec 1), payment(Dec 5), charge(Dec 10)
  assert.strictEqual(res.body.history[0].type, "charge");
  assert.strictEqual(res.body.history[0].runningBalance, 5000);
  assert.strictEqual(res.body.history[1].type, "payment");
  assert.strictEqual(res.body.history[1].runningBalance, 3000);
  assert.strictEqual(res.body.history[2].type, "charge");
  assert.strictEqual(res.body.history[2].runningBalance, 6000);
  assert.deepStrictEqual(res.body.outstandingByCurrency, { KES: 6000 });
});

test("GET /api/customers/:id/statement same-date deterministic ordering (charge before payment)", async () => {
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 1000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 500, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.history.length, 2);
  assert.strictEqual(res.body.history[0].type, "charge");
  assert.strictEqual(res.body.history[0].amountMinor, 1000);
  assert.strictEqual(res.body.history[1].type, "payment");
  assert.strictEqual(res.body.history[1].amountMinor, -500);
  assert.strictEqual(res.body.history[1].runningBalance, 500);
});

test("GET /api/customers/:id/statement handles multiple currencies independently", async () => {
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "USD", chargeDate: "2026-12-02T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-02T10:00:00.000Z", updatedAt: "2026-12-02T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 3000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-03T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-03T10:00:00.000Z", updatedAt: "2026-12-03T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_1", amountMinor: 1000, currency: "USD", paymentMethod: "cash", paymentDate: "2026-12-04T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-04T10:00:00.000Z", updatedAt: "2026-12-04T10:00:00.000Z" },
  ]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.deepStrictEqual(res.body.outstandingByCurrency, { KES: 7000, USD: 4000 });
  assert.deepStrictEqual(res.body.totals.totalChargesByCurrency, { KES: 10000, USD: 5000 });
  assert.deepStrictEqual(res.body.totals.totalPaymentsByCurrency, { KES: 3000, USD: 1000 });
  // Running balances are per-currency
  const kesEntries = res.body.history.filter((e) => e.currency === "KES");
  const usdEntries = res.body.history.filter((e) => e.currency === "USD");
  assert.strictEqual(kesEntries[0].runningBalance, 10000);
  assert.strictEqual(kesEntries[1].runningBalance, 7000);
  assert.strictEqual(usdEntries[0].runningBalance, 5000);
  assert.strictEqual(usdEntries[1].runningBalance, 4000);
});

// ---------------------------------------------------------------------------
// Statement: customer ownership and workspace isolation
// ---------------------------------------------------------------------------
test("GET /api/customers/:id/statement returns 404 for nonexistent customer", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/999/statement", null, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Customer not found");
});

test("GET /api/customers/:id/statement returns 404 for customer in different workspace", async () => {
  seedCustomers(allCustomers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/3/statement", null, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Customer not found");
});

test("GET /api/customers/:id/statement returns 404 for cross-workspace user", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(otherWorkspaceUser));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("GET /api/customers/:id/statement filters by workspaceId only", async () => {
  seedCustomers(allCustomers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_2", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 6, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.charges.length, 1);
  assert.strictEqual(res.body.charges[0].workspaceId, "ws_1");
});

// ---------------------------------------------------------------------------
// Statement: RBAC
// ---------------------------------------------------------------------------
test("GET /api/customers/:id/statement viewer can read → 200", async () => {
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(viewer));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
});

test("GET /api/customers/:id/statement member can read → 200", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(member));
  assert.strictEqual(res.status, 200);
});

test("GET /api/customers/:id/statement admin can read → 200", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(admin));
  assert.strictEqual(res.status, 200);
});

test("GET /api/customers/:id/statement owner can read → 200", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, makeToken(owner));
  assert.strictEqual(res.status, 200);
});

test("GET /api/customers/:id/statement without token → 401", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/customers/:id/statement", receivablesRoutes);
  const res = await request(app, "GET", "/api/customers/1/statement", null, undefined);
  assert.strictEqual(res.status, 401, `Expected 401, got ${res.status}`);
});

// ---------------------------------------------------------------------------
// GET /api/receivables
// ---------------------------------------------------------------------------
test("GET /api/receivables returns empty for workspace with no customers", async () => {
  seedCustomers([]);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.workspaceId, "ws_1");
  assert.deepStrictEqual(res.body.customers, []);
  assert.strictEqual(res.body.summary.customersWithOutstanding, 0);
  assert.deepStrictEqual(res.body.summary.totalOutstandingByCurrency, {});
});

test("GET /api/receivables returns customer receivables with totals and aging", async () => {
  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 2, workspaceId: "ws_1", amountMinor: 5000, currency: "USD", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 4000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-05T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-05T10:00:00.000Z", updatedAt: "2026-12-05T10:00:00.000Z" },
  ]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.workspaceId, "ws_1");
  assert.strictEqual(res.body.customers.length, 2);

  const grace = res.body.customers.find((c) => c.customerId === 1);
  assert.strictEqual(grace.customerName, "Grace");
  assert.deepStrictEqual(grace.totalChargesByCurrency, { KES: 10000 });
  assert.deepStrictEqual(grace.totalPaymentsByCurrency, { KES: 4000 });
  assert.deepStrictEqual(grace.outstandingByCurrency, { KES: 6000 });

  const sam = res.body.customers.find((c) => c.customerId === 2);
  assert.strictEqual(sam.customerName, "Sam");
  assert.deepStrictEqual(sam.totalChargesByCurrency, { USD: 5000 });
  assert.deepStrictEqual(sam.totalPaymentsByCurrency, {});
  assert.deepStrictEqual(sam.outstandingByCurrency, { USD: 5000 });

  assert.strictEqual(res.body.summary.customersWithOutstanding, 2);
  assert.deepStrictEqual(res.body.summary.totalOutstandingByCurrency, { KES: 6000, USD: 5000 });
});

test("GET /api/receivables customer with no charges has zero outstanding", async () => {
  seedCustomers([{ id: 5, name: "No Activity", workspaceId: "ws_1", createdBy: 1, createdAt: nowIso(), updatedAt: nowIso() }]);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  const customer = res.body.customers.find((c) => c.customerId === 5);
  assert.deepStrictEqual(customer.totalChargesByCurrency, {});
  assert.deepStrictEqual(customer.totalPaymentsByCurrency, {});
  assert.deepStrictEqual(customer.outstandingByCurrency, {});
  assert.deepStrictEqual(customer.aging.current, {});
  assert.strictEqual(res.body.summary.customersWithOutstanding, 0);
});

test("GET /api/receivables is workspace-scoped", async () => {
  seedCustomers(allCustomers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 3, workspaceId: "ws_2", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 6, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.customers.length, 2);
  // Only ws_1 customers should appear (customer 1 and 2, both in ws_1)
  const ws1CustomerIds = res.body.customers.map((c) => c.customerId);
  assert.ok(ws1CustomerIds.includes(1));
  assert.ok(ws1CustomerIds.includes(2));
  assert.ok(!ws1CustomerIds.includes(3));
  assert.deepStrictEqual(res.body.summary.totalOutstandingByCurrency, { KES: 10000 });
});

// ---------------------------------------------------------------------------
// Receivables: FIFO aging allocation
// ---------------------------------------------------------------------------
test("GET /api/receivables FIFO aging: full payment clears oldest charge first", async () => {
  // Charge 1: 5000 KES on Dec 1. Charge 2: 5000 KES on Dec 5.
  // Payment: 5000 KES on Dec 10 → allocated to Charge 1 (oldest first).
  // Result: Charge 1 fully paid, Charge 2 fully unpaid (ages from Dec 5).
  const today = new Date("2026-12-21T12:00:00.000Z");
  const charge1Days = daysBetween(today, "2026-12-01T10:00:00.000Z"); // 20 days → 1-30
  const charge2Days = daysBetween(today, "2026-12-05T10:00:00.000Z"); // 16 days → 1-30

  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-05T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-05T10:00:00.000Z", updatedAt: "2026-12-05T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-10T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" },
  ]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  const customer = res.body.customers.find((c) => c.customerId === 1);
  assert.deepStrictEqual(customer.outstandingByCurrency, { KES: 5000 });
  // Charge 1 fully paid (FIFO), Charge 2 unpaid → aging from Charge 2 date (Dec 5, 16 days → 1-30)
  assert.deepStrictEqual(customer.aging["1-30"], { KES: 5000 });
  assert.deepStrictEqual(customer.aging.current, {});
  assert.deepStrictEqual(customer.aging["31-60"], {});
  assert.deepStrictEqual(customer.aging["61-90"], {});
  assert.deepStrictEqual(customer.aging["over 90"], {});
});

test("GET /api/receivables FIFO aging: partial payment reduces oldest charge", async () => {
  // Charge: 10000 KES on Dec 1. Payment: 3000 KES on Dec 10.
  // Remaining: 7000 KES on Charge 1 → ages from Dec 1.
  const today = new Date("2026-12-21T12:00:00.000Z");
  const chargeDays = daysBetween(today, "2026-12-01T10:00:00.000Z"); // 20 days → 1-30

  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 3000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-10T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" },
  ]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  const customer = res.body.customers.find((c) => c.customerId === 1);
  assert.deepStrictEqual(customer.outstandingByCurrency, { KES: 7000 });
  assert.deepStrictEqual(customer.aging["1-30"], { KES: 7000 });
});

test("GET /api/receivables FIFO aging: payment does not allocate across currencies", async () => {
  // Charge: 5000 KES on Dec 1. Charge: 5000 USD on Dec 1.
  // Payment: 5000 KES on Dec 10 → only offsets KES charge, USD charge untouched.
  const today = new Date("2026-12-21T12:00:00.000Z");
  const chargeDays = daysBetween(today, "2026-12-01T10:00:00.000Z"); // 20 days → 1-30

  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 2, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "USD", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-10T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-10T10:00:00.000Z" },
  ]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  const customer = res.body.customers.find((c) => c.customerId === 1);
  assert.deepStrictEqual(customer.outstandingByCurrency, { KES: 0, USD: 5000 });
  assert.deepStrictEqual(customer.aging["1-30"], { USD: 5000 });
  assert.deepStrictEqual(customer.aging.current, {});
});

test("GET /api/receivables aging buckets: current / 1-30 / 31-60 / 61-90 / over 90", async () => {
  const today = new Date("2026-12-21T12:00:00.000Z");
  // current: 0 days (charged today)
  // 1-30: 20 days (Dec 1)
  // 31-60: 45 days (Nov 6)
  // 61-90: 75 days (Oct 7)
  // over 90: 100 days (Sep 12)

  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 1000, currency: "KES", chargeDate: today.toISOString(), createdBy: 3, createdAt: today.toISOString(), updatedAt: today.toISOString() },
    { id: 2, customerId: 1, workspaceId: "ws_1", amountMinor: 2000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
    { id: 3, customerId: 1, workspaceId: "ws_1", amountMinor: 3000, currency: "KES", chargeDate: "2026-11-06T10:00:00.000Z", createdBy: 3, createdAt: "2026-11-06T10:00:00.000Z", updatedAt: "2026-11-06T10:00:00.000Z" },
    { id: 4, customerId: 1, workspaceId: "ws_1", amountMinor: 4000, currency: "KES", chargeDate: "2026-10-07T10:00:00.000Z", createdBy: 3, createdAt: "2026-10-07T10:00:00.000Z", updatedAt: "2026-10-07T10:00:00.000Z" },
    { id: 5, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-09-12T10:00:00.000Z", createdBy: 3, createdAt: "2026-09-12T10:00:00.000Z", updatedAt: "2026-09-12T10:00:00.000Z" },
  ]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  const customer = res.body.customers.find((c) => c.customerId === 1);
  assert.deepStrictEqual(customer.aging.current, { KES: 1000 });
  assert.deepStrictEqual(customer.aging["1-30"], { KES: 2000 });
  assert.deepStrictEqual(customer.aging["31-60"], { KES: 3000 });
  assert.deepStrictEqual(customer.aging["61-90"], { KES: 4000 });
  assert.deepStrictEqual(customer.aging["over 90"], { KES: 5000 });
});

test("GET /api/receivables aging uses original charge date, not payment date", async () => {
  // Charge: 10000 KES on Dec 1. Payment: 3000 KES on Dec 20.
  // Remaining: 7000 KES → still ages from Dec 1 (charge date), not Dec 20 (payment date).
  const today = new Date("2026-12-21T12:00:00.000Z");
  const chargeDays = daysBetween(today, "2026-12-01T10:00:00.000Z"); // 20 days → 1-30

  seedCustomers(ws1Customers);
  seedCharges([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 10000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" },
  ]);
  seedPayments([
    { id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 3000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-20T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z" },
  ]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200);
  const customer = res.body.customers.find((c) => c.customerId === 1);
  assert.deepStrictEqual(customer.outstandingByCurrency, { KES: 7000 });
  // Ages from charge date (Dec 1, 20 days) → 1-30 bucket, not from payment date
  assert.deepStrictEqual(customer.aging["1-30"], { KES: 7000 });
});

// ---------------------------------------------------------------------------
// Receivables: RBAC
// ---------------------------------------------------------------------------
test("GET /api/receivables viewer can read → 200", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(viewer));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
});

test("GET /api/receivables member can read → 200", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(member));
  assert.strictEqual(res.status, 200);
});

test("GET /api/receivables admin can read → 200", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(admin));
  assert.strictEqual(res.status, 200);
});

test("GET /api/receivables owner can read → 200", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, makeToken(owner));
  assert.strictEqual(res.status, 200);
});

test("GET /api/receivables without token → 401", async () => {
  seedCustomers(ws1Customers);
  seedCharges([]);
  seedPayments([]);
  const app = createApp("/api/receivables", receivablesRoutes);
  const res = await request(app, "GET", "/api/receivables", null, undefined);
  assert.strictEqual(res.status, 401, `Expected 401, got ${res.status}`);
});

// ---------------------------------------------------------------------------
// No changes to existing financial data
// ---------------------------------------------------------------------------
test("Statement and receivables never modify transactions.json", async () => {
  seedCustomers(ws1Customers);
  seedCharges([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 5000, currency: "KES", chargeDate: "2026-12-01T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" }]);
  seedPayments([{ id: 1, customerId: 1, workspaceId: "ws_1", amountMinor: 2000, currency: "KES", paymentMethod: "cash", paymentDate: "2026-12-05T10:00:00.000Z", createdBy: 3, createdAt: "2026-12-05T10:00:00.000Z", updatedAt: "2026-12-05T10:00:00.000Z" }]);

  const readJson = (file) => JSON.parse(origReadFileSync(file, "utf8"));
  const transactionsBefore = readJson(TRANSACTIONS_FILE);
  const chargesBefore = readJson(CHARGES_FILE);
  const paymentsBefore = readJson(PAYMENTS_FILE);
  const customersBefore = readJson(CUSTOMERS_FILE);

  const statementApp = createApp("/api/customers/:id/statement", receivablesRoutes);
  await request(statementApp, "GET", "/api/customers/1/statement", null, makeToken(member));

  const receivablesApp = createApp("/api/receivables", receivablesRoutes);
  await request(receivablesApp, "GET", "/api/receivables", null, makeToken(member));

  const transactionsAfter = readJson(TRANSACTIONS_FILE);
  const chargesAfter = readJson(CHARGES_FILE);
  const paymentsAfter = readJson(PAYMENTS_FILE);
  const customersAfter = readJson(CUSTOMERS_FILE);

  assert.deepStrictEqual(transactionsAfter, transactionsBefore, "transactions.json must be unchanged");
  assert.deepStrictEqual(chargesAfter, chargesBefore, "customer-charges.json must be unchanged");
  assert.deepStrictEqual(paymentsAfter, paymentsBefore, "customer-payments.json must be unchanged");
  assert.deepStrictEqual(customersAfter, customersBefore, "customers.json must be unchanged");
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("resetTestState restores clean state", () => {
  seedCustomers([]);
  seedCharges([]);
  seedPayments([]);
  assert.deepStrictEqual(mockCustomers.customers, []);
  assert.deepStrictEqual(mockCharges.charges, []);
  assert.deepStrictEqual(mockPayments.payments, []);
});
