// Integration + rollback tests for customerRoutes.js
// Covers: CRUD, validation, workspace isolation, RBAC, persistence rollback.
// Uses Node.js built-in node:test, node:assert, http, express, jsonwebtoken.
// Mirrors the production middleware chain: authenticateToken + requireWorkspaceAccess().
// Mocks fs so no persistent financial JSON files are modified.

// Set a deterministic JWT secret before requiring auth-dependent modules.
process.env.JWT_SECRET = "test-secret-customer-routes-phase-1";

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

// Mocks: empty customers data, dir exists.
// writeFileSync/renameSync throw by default so an unexpected saveData call
// fails loudly instead of touching disk. Success-oriented tests override to
// no-op mocks (never the real functions).
function installMocks() {
  fs.readFileSync = (file, encoding) => {
    const fileStr = String(file);
    if (fileStr.includes("customers.json")) {
      return JSON.stringify({ customers: [], nextId: 1 });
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

const customerRoutes = require("../routes/customerRoutes");

// Restore read/exists/mkdir after module load (state already populated).
// writeFileSync/renameSync stay mocked until beforeEach re-installs.
fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

const { resetTestState: resetCustomers } = customerRoutes;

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
// GET /api/customers
// ---------------------------------------------------------------------------
test("GET /api/customers returns empty list for workspace with no customers", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "GET", "/api/customers", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
  assert.deepStrictEqual(res.body.customers, []);
  assert.strictEqual(res.body.count, 0);
});

test("GET /api/customers returns only customers in the authenticated workspace", async () => {
  resetCustomers(
    [
      { id: 1, name: "Acme Corp", email: "acme@example.com", phone: "0712345678", address: "Nairobi", isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" },
      { id: 2, name: "Globex Ltd", email: "globex@example.com", phone: "0723456789", address: "Mombasa", isActive: true, workspaceId: "ws_2", createdBy: 6, createdAt: "2026-01-01", updatedAt: "2026-01-01" },
    ],
    3
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "GET", "/api/customers", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.count, 1);
  assert.strictEqual(res.body.customers[0].name, "Acme Corp");
  assert.strictEqual(res.body.customers[0].workspaceId, "ws_1");
});

// ---------------------------------------------------------------------------
// POST /api/customers
// ---------------------------------------------------------------------------
test("POST /api/customers returns 201 for valid new customer", async () => {
  resetCustomers([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers",
    { name: "Acme Corp", email: "acme@example.com", phone: "0712345678", address: "Nairobi", isActive: true },
    makeToken(member)
  );
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.customer.name, "Acme Corp");
  assert.strictEqual(res.body.customer.email, "acme@example.com");
  assert.strictEqual(res.body.customer.workspaceId, "ws_1");
  assert.strictEqual(res.body.customer.createdBy, 3);
  assert.strictEqual(res.body.customer.isActive, true);
  assert.strictEqual(res.body.customer.id, 1);
});

test("POST /api/customers creates customer with only name (optional fields omitted)", async () => {
  resetCustomers([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "Acme Corp" }, makeToken(member));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.customer.name, "Acme Corp");
  assert.strictEqual(res.body.customer.email, null);
  assert.strictEqual(res.body.customer.phone, null);
  assert.strictEqual(res.body.customer.address, null);
  assert.strictEqual(res.body.customer.isActive, true);
});

test("POST /api/customers returns 400 for missing name", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { email: "acme@example.com" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers returns 400 for empty name", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "   " }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers trims whitespace from name", async () => {
  resetCustomers([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "  Acme Corp  " }, makeToken(member));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.customer.name, "Acme Corp");
});

test("POST /api/customers returns 400 for non-string email", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "Acme Corp", email: 12345 }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers returns 400 for non-string phone", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "Acme Corp", phone: 12345 }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers returns 400 for non-string address", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "Acme Corp", address: 12345 }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers returns 400 for non-boolean isActive", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "Acme Corp", isActive: "yes" }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("POST /api/customers assigns correct workspaceId from authenticated user", async () => {
  resetCustomers([], 1);
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "Acme Corp" }, makeToken(otherWorkspaceUser));
  assert.strictEqual(res.status, 201, `Expected 201, got ${res.status}`);
  assert.strictEqual(res.body.customer.workspaceId, "ws_2");
});

test("POST /api/customers viewer is blocked → 403", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "Acme Corp" }, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

// ---------------------------------------------------------------------------
// PUT /api/customers/:id
// ---------------------------------------------------------------------------
test("PUT /api/customers/:id updates own customer", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: "0712345678", address: "Nairobi", isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/1", { name: "Acme Updated", email: "updated@example.com" }, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.customer.name, "Acme Updated");
  assert.strictEqual(res.body.customer.email, "updated@example.com");
  assert.strictEqual(res.body.customer.phone, "0712345678"); // unchanged
});

test("PUT /api/customers/:id owner can modify another member's customer", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/1", { name: "Acme Updated" }, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

test("PUT /api/customers/:id admin can modify another member's customer", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/1", { name: "Acme Updated" }, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

test("PUT /api/customers/:id member cannot modify another member's customer → 403", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 4, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/1", { name: "Acme Updated" }, makeToken(member));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Insufficient permissions to edit this customer");
});

test("PUT /api/customers/:id viewer is blocked → 403", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/1", { name: "Acme Updated" }, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("PUT /api/customers/:id returns 404 for non-existent customer", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/999", { name: "Acme Updated" }, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.message, "Customer not found");
});

test("PUT /api/customers/:id returns 404 for customer in different workspace", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_2", createdBy: 6, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/1", { name: "Acme Updated" }, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.message, "Customer not found");
});

test("PUT /api/customers/:id returns 400 for empty name", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/1", { name: "   " }, makeToken(member));
  assert.strictEqual(res.status, 400, `Expected 400, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

// ---------------------------------------------------------------------------
// DELETE /api/customers/:id
// ---------------------------------------------------------------------------
test("DELETE /api/customers/:id removes own customer", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "DELETE", "/api/customers/1", null, makeToken(member));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
  assert.deepStrictEqual(customerRoutes.getCustomers(), []);
});

test("DELETE /api/customers/:id owner can delete another member's customer", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "DELETE", "/api/customers/1", null, makeToken(owner));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

test("DELETE /api/customers/:id admin can delete another member's customer", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "DELETE", "/api/customers/1", null, makeToken(admin));
  assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}`);
  assert.strictEqual(res.body.success, true);
});

test("DELETE /api/customers/:id member cannot delete another member's customer → 403", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 4, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "DELETE", "/api/customers/1", null, makeToken(member));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.message, "Insufficient permissions to delete this customer");
});

test("DELETE /api/customers/:id viewer is blocked → 403", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "DELETE", "/api/customers/1", null, makeToken(viewer));
  assert.strictEqual(res.status, 403, `Expected 403, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
});

test("DELETE /api/customers/:id returns 404 for non-existent customer", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "DELETE", "/api/customers/999", null, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.message, "Customer not found");
});

test("DELETE /api/customers/:id returns 404 for customer in different workspace", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_2", createdBy: 6, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "DELETE", "/api/customers/1", null, makeToken(member));
  assert.strictEqual(res.status, 404, `Expected 404, got ${res.status}`);
  assert.strictEqual(res.body.message, "Customer not found");
});

// ---------------------------------------------------------------------------
// Persistence rollback
// ---------------------------------------------------------------------------
test("Failed POST restores collection and nextId (writeFileSync throws)", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(
    app,
    "POST",
    "/api/customers",
    { name: "Acme Corp" },
    makeToken(member)
  );
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.strictEqual(res.body.success, false);
  assert.deepStrictEqual(customerRoutes.getCustomers(), []);

  // Retry succeeds when persistence is restored
  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "POST", "/api/customers", { name: "Acme Corp" }, makeToken(member));
  assert.strictEqual(res2.status, 201);
  assert.strictEqual(res2.body.customer.id, 1);
});

test("Failed PUT restores previous customer fields", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: "0712345678", address: "Nairobi", isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "PUT", "/api/customers/1", { name: "Acme Updated", email: "updated@example.com" }, makeToken(member));
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);

  const c = customerRoutes.getCustomers()[0];
  assert.strictEqual(c.name, "Acme Corp");       // restored
  assert.strictEqual(c.email, "acme@example.com"); // restored
  assert.strictEqual(c.phone, "0712345678");      // untouched field preserved

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "PUT", "/api/customers/1", { name: "Acme Updated", email: "updated@example.com" }, makeToken(member));
  assert.strictEqual(res2.status, 200);
  assert.strictEqual(customerRoutes.getCustomers()[0].name, "Acme Updated");
});

test("Failed DELETE restores the record", async () => {
  resetCustomers(
    [{ id: 1, name: "Acme Corp", email: "acme@example.com", phone: null, address: null, isActive: true, workspaceId: "ws_1", createdBy: 3, createdAt: "2026-01-01", updatedAt: "2026-01-01" }],
    2
  );
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "DELETE", "/api/customers/1", null, makeToken(member));
  assert.strictEqual(res.status, 500, `Expected 500, got ${res.status}`);
  assert.strictEqual(customerRoutes.getCustomers().length, 1);

  fs.writeFileSync = () => {};
  fs.renameSync = () => {};
  const res2 = await request(app, "DELETE", "/api/customers/1", null, makeToken(member));
  assert.strictEqual(res2.status, 200);
  assert.deepStrictEqual(customerRoutes.getCustomers(), []);
});

test("Failed writes never return a successful HTTP response", async () => {
  resetCustomers([], 1);
  const app = createApp("/api/customers", customerRoutes);
  const res = await request(app, "POST", "/api/customers", { name: "Acme Corp" }, makeToken(member));
  assert.strictEqual(res.status, 500);
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("resetTestState restores clean state", () => {
  resetCustomers([], 1);
  assert.deepStrictEqual(customerRoutes.getCustomers(), []);
});
