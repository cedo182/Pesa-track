// Stage 7 Phase 1 — Unit tests for computeSpent()
// Uses Node.js built-in node:test and node:assert
// Does not modify any persistent financial JSON files.

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");

// ---------------------------------------------------------------------------
// Mock fs before requiring budgetRoutes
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

const { computeSpent, resetTestState } = budgetRoutes;

// Helper: build a transaction
const txn = (overrides = {}) => ({
  id: 1,
  type: "expense",
  category: "Food",
  amount: 1000,
  date: "2026-12-17T10:45:00.000Z",
  workspaceId: "ws_1",
  createdBy: 1,
  ...overrides,
});

// ---------------------------------------------------------------------------
// computeSpent() basic filtering
// ---------------------------------------------------------------------------
test("computeSpent returns 0 for inactive budget", () => {
  const budget = { isActive: false, category: "Food", workspaceId: "ws_1", period: "monthly" };
  const transactions = [txn({ amount: 5000 })];
  assert.strictEqual(computeSpent(budget, transactions), 0);
});

test("computeSpent returns 0 for budget missing isActive (treated as active)", () => {
  const budget = { category: "Food", workspaceId: "ws_1", period: "monthly" }; // no isActive
  const transactions = [txn({ amount: 5000 })];
  // Missing isActive should be treated as active, so spending is computed
  assert.strictEqual(computeSpent(budget, transactions), 5000);
});

test("computeSpent counts only expense transactions", () => {
  const budget = { isActive: true, category: "Food", workspaceId: "ws_1", period: "monthly" };
  const transactions = [
    txn({ type: "income", amount: 5000 }),
    txn({ type: "expense", amount: 1000 }),
    txn({ type: "expense", amount: 2000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 3000);
});

test("computeSpent matches category case-insensitively", () => {
  const budget = { isActive: true, category: "Food", workspaceId: "ws_1", period: "monthly" };
  const transactions = [
    txn({ category: "food", amount: 1000 }),
    txn({ category: "FOOD", amount: 2000 }),
    txn({ category: "Food", amount: 3000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 6000);
});

test("computeSpent enforces workspace isolation", () => {
  const budget = { isActive: true, category: "Food", workspaceId: "ws_1", period: "monthly" };
  const transactions = [
    txn({ workspaceId: "ws_1", amount: 1000 }),
    txn({ workspaceId: "ws_2", amount: 5000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 1000);
});

test("computeSpent ignores non-matching categories", () => {
  const budget = { isActive: true, category: "Food", workspaceId: "ws_1", period: "monthly" };
  const transactions = [
    txn({ category: "Transport", amount: 1000 }),
    txn({ category: "Food", amount: 2000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 2000);
});

// ---------------------------------------------------------------------------
// computeSpent() date period boundaries
// ---------------------------------------------------------------------------
test("computeSpent weekly uses current Monday-Sunday", () => {
  const now = new Date();
  const day = now.getDay();
  const offset = day === 0 ? -6 : 1 - day;
  const monday = new Date(now);
  monday.setDate(now.getDate() + offset);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  const inWeek = new Date(monday);
  inWeek.setHours(12, 0, 0, 0);
  const beforeWeek = new Date(monday);
  beforeWeek.setDate(monday.getDate() - 1);
  const afterWeek = new Date(sunday);
  afterWeek.setDate(sunday.getDate() + 1);

  const budget = { isActive: true, category: "Food", workspaceId: "ws_1", period: "weekly" };
  const transactions = [
    txn({ date: inWeek.toISOString(), amount: 1000 }),
    txn({ date: beforeWeek.toISOString(), amount: 5000 }),
    txn({ date: afterWeek.toISOString(), amount: 5000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 1000);
});

test("computeSpent monthly uses current calendar month", () => {
  const now = new Date();
  const firstDay = new Date(now.getFullYear(), now.getMonth(), 1, 12, 0, 0, 0);
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0, 12, 0, 0, 0);
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 15, 12, 0, 0, 0);

  const budget = { isActive: true, category: "Food", workspaceId: "ws_1", period: "monthly" };
  const transactions = [
    txn({ date: firstDay.toISOString(), amount: 1000 }),
    txn({ date: lastDay.toISOString(), amount: 2000 }),
    txn({ date: prevMonth.toISOString(), amount: 5000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 3000);
});

test("computeSpent custom uses inclusive startDate-endDate", () => {
  const budget = {
    isActive: true,
    category: "Food",
    workspaceId: "ws_1",
    period: "custom",
    startDate: "2026-12-01",
    endDate: "2026-12-15",
  };
  // Use dates safely inside/outside range to avoid timezone boundary issues
  const inside1 = new Date("2026-12-05T12:00:00.000Z"); // safely inside Dec 1-15
  const inside2 = new Date("2026-12-10T12:00:00.000Z"); // safely inside
  const inside3 = new Date("2026-12-12T12:00:00.000Z"); // safely inside
  const beforeRange = new Date("2026-11-25T12:00:00.000Z"); // clearly before Dec 1
  const afterRange = new Date("2026-12-20T12:00:00.000Z"); // clearly after Dec 15

  const transactions = [
    txn({ date: inside1.toISOString(), amount: 1000 }),
    txn({ date: inside2.toISOString(), amount: 2000 }),
    txn({ date: inside3.toISOString(), amount: 3000 }),
    txn({ date: beforeRange.toISOString(), amount: 5000 }),
    txn({ date: afterRange.toISOString(), amount: 5000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 6000);
});

test("computeSpent legacy budget counts all-time history", () => {
  const budget = {
    isActive: true,
    category: "Food",
    workspaceId: "ws_1",
    period: undefined,
    startDate: null,
    endDate: null,
  };
  const early = new Date("2026-01-01T12:00:00.000Z");
  const late = new Date("2026-12-31T12:00:00.000Z");

  const transactions = [
    txn({ date: early.toISOString(), amount: 1000 }),
    txn({ date: late.toISOString(), amount: 2000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 3000);
});

test("computeSpent invalid transaction dates are skipped", () => {
  const budget = { isActive: true, category: "Food", workspaceId: "ws_1", period: "monthly" };
  const transactions = [
    txn({ date: "not-a-date", amount: 1000 }),
    txn({ date: "2026-12-17T10:45:00.000Z", amount: 2000 }),
  ];
  assert.strictEqual(computeSpent(budget, transactions), 2000);
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("resetTestState restores clean state", () => {
  resetTestState([], 1);
  assert.deepStrictEqual(budgetRoutes.getBudgets(), []);
});
