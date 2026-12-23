// Stage 7 Phase 1 — Unit tests for budget helper functions
// Uses Node.js built-in node:test and node:assert
// Does not modify any persistent financial JSON files.

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

// ---------------------------------------------------------------------------
// Mock fs before requiring budgetRoutes so module-level loadData() does not
// read from persistent budgets.json. Test data stays in memory only.
// ---------------------------------------------------------------------------
const origReadFileSync = fs.readFileSync;
const origWriteFileSync = fs.writeFileSync;
const origRenameSync = fs.renameSync;
const origExistsSync = fs.existsSync;
const origMkdirSync = fs.mkdirSync;

let mockBudgets = [];
let mockNextId = 1;

fs.readFileSync = (file, encoding) => {
  const fileStr = String(file);
  if (fileStr.includes("budgets.json")) {
    return JSON.stringify({ budgets: mockBudgets, nextId: mockNextId });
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

// Restore read/exists/mkdir after module load (budgets array already populated).
// Keep writeFileSync and renameSync mocked as no-ops so saveData() during route
// handler execution does not write to persistent JSON files.
fs.readFileSync = origReadFileSync;
fs.existsSync = origExistsSync;
fs.mkdirSync = origMkdirSync;

const {
  normalizeCategory,
  effectiveRange,
  rangesOverlap,
  findConflicts,
  resetTestState,
} = budgetRoutes;

// ---------------------------------------------------------------------------
// normalizeCategory()
// ---------------------------------------------------------------------------
test("normalizeCategory trims and lowercases", () => {
  assert.strictEqual(normalizeCategory("Food"), "food");
  assert.strictEqual(normalizeCategory("  Food  "), "food");
  assert.strictEqual(normalizeCategory("FOOD"), "food");
  assert.strictEqual(normalizeCategory("Groceries"), "groceries");
  assert.strictEqual(normalizeCategory("  Transport  "), "transport");
});

test("normalizeCategory handles empty strings", () => {
  assert.strictEqual(normalizeCategory(""), "");
  assert.strictEqual(normalizeCategory("   "), "");
});

// ---------------------------------------------------------------------------
// effectiveRange()
// ---------------------------------------------------------------------------
test("effectiveRange weekly returns current Monday-Sunday", () => {
  const now = new Date();
  const day = now.getDay(); // 0 = Sunday
  const offset = day === 0 ? -6 : 1 - day;
  const expectedMonday = new Date(now);
  expectedMonday.setDate(now.getDate() + offset);
  const expectedStart = new Date(
    expectedMonday.getFullYear(),
    expectedMonday.getMonth(),
    expectedMonday.getDate()
  );
  const expectedEnd = new Date(
    expectedMonday.getFullYear(),
    expectedMonday.getMonth(),
    expectedMonday.getDate() + 6,
    23, 59, 59, 999
  );

  const range = effectiveRange({ period: "weekly" });
  assert.ok(range.start.getTime() === expectedStart.getTime());
  assert.ok(range.end.getTime() === expectedEnd.getTime());
});

test("effectiveRange monthly returns first-last day of current month", () => {
  const now = new Date();
  const expectedStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    1
  );
  const expectedEnd = new Date(
    now.getFullYear(),
    now.getMonth() + 1,
    0,
    23, 59, 59, 999
  );

  const range = effectiveRange({ period: "monthly" });
  assert.ok(range.start.getTime() === expectedStart.getTime());
  assert.ok(range.end.getTime() === expectedEnd.getTime());
});

test("effectiveRange custom returns inclusive startDate-endDate", () => {
  const range = effectiveRange({
    period: "custom",
    startDate: "2026-12-01",
    endDate: "2026-12-15",
  });
  assert.strictEqual(range.start.getFullYear(), 2026);
  assert.strictEqual(range.start.getMonth(), 11);
  assert.strictEqual(range.start.getDate(), 1);
  assert.strictEqual(range.end.getFullYear(), 2026);
  assert.strictEqual(range.end.getMonth(), 11);
  assert.strictEqual(range.end.getDate(), 15);
  assert.strictEqual(range.end.getHours(), 23);
  assert.strictEqual(range.end.getMinutes(), 59);
  assert.strictEqual(range.end.getSeconds(), 59);
});

test("effectiveRange custom missing dates returns unbounded", () => {
  const range1 = effectiveRange({ period: "custom", startDate: "2026-12-01" });
  assert.strictEqual(range1.start, null);
  assert.strictEqual(range1.end, null);

  const range2 = effectiveRange({ period: "custom", endDate: "2026-12-15" });
  assert.strictEqual(range2.start, null);
  assert.strictEqual(range2.end, null);

  const range3 = effectiveRange({ period: "custom" });
  assert.strictEqual(range3.start, null);
  assert.strictEqual(range3.end, null);
});

test("effectiveRange legacy (no period) returns unbounded", () => {
  const range = effectiveRange({});
  assert.strictEqual(range.start, null);
  assert.strictEqual(range.end, null);

  const range2 = effectiveRange({ period: undefined });
  assert.strictEqual(range2.start, null);
  assert.strictEqual(range2.end, null);
});

// ---------------------------------------------------------------------------
// rangesOverlap()
// ---------------------------------------------------------------------------
test("rangesOverlap returns true for overlapping ranges", () => {
  assert.strictEqual(
    rangesOverlap(
      { start: new Date("2026-12-01"), end: new Date("2026-12-10") },
      { start: new Date("2026-12-05"), end: new Date("2026-12-15") }
    ),
    true
  );
});

test("rangesOverlap returns true for inclusive boundary overlap", () => {
  assert.strictEqual(
    rangesOverlap(
      { start: new Date("2026-12-01"), end: new Date("2026-12-10") },
      { start: new Date("2026-12-10"), end: new Date("2026-12-15") }
    ),
    true
  );
});

test("rangesOverlap returns false for non-overlapping ranges", () => {
  assert.strictEqual(
    rangesOverlap(
      { start: new Date("2026-12-01"), end: new Date("2026-12-05") },
      { start: new Date("2026-12-10"), end: new Date("2026-12-15") }
    ),
    false
  );
});

test("rangesOverlap returns true when either range is unbounded", () => {
  assert.strictEqual(
    rangesOverlap(
      { start: null, end: null },
      { start: new Date("2026-12-01"), end: new Date("2026-12-15") }
    ),
    true
  );
  assert.strictEqual(
    rangesOverlap(
      { start: new Date("2026-12-01"), end: new Date("2026-12-15") },
      { start: null, end: null }
    ),
    true
  );
  assert.strictEqual(
    rangesOverlap({ start: null, end: null }, { start: null, end: null }),
    true
  );
});

// ---------------------------------------------------------------------------
// findConflicts()
// ---------------------------------------------------------------------------
const baseBudgets = [
  { id: 1, category: "Food", workspaceId: "ws_1", isActive: true, period: "monthly", startDate: null, endDate: null },
  { id: 2, category: "food", workspaceId: "ws_1", isActive: true, period: "monthly", startDate: null, endDate: null },
  { id: 3, category: "Transport", workspaceId: "ws_1", isActive: true, period: "monthly", startDate: null, endDate: null },
  { id: 4, category: "Food", workspaceId: "ws_2", isActive: true, period: "monthly", startDate: null, endDate: null },
  { id: 5, category: "Food", workspaceId: "ws_1", isActive: false, period: "monthly", startDate: null, endDate: null },
  { id: 6, category: "Food", workspaceId: "ws_1", isActive: true, period: "custom", startDate: "2026-12-01", endDate: "2026-12-15" },
  { id: 7, category: "Food", workspaceId: "ws_1", isActive: true, period: "custom", startDate: "2026-12-20", endDate: "2026-12-31" },
];

test("findConflicts returns empty for no conflicts", () => {
  resetTestState(baseBudgets, 8);
  const result = findConflicts(
    { id: 99, category: "Entertainment", workspaceId: "ws_1", isActive: true, period: "monthly", startDate: null, endDate: null },
    baseBudgets
  );
  assert.deepStrictEqual(result, []);
});

test("findConflicts detects same category case-insensitive", () => {
  resetTestState(baseBudgets, 8);
  // Proposed: monthly (December 2026). Overlaps legacy (1, 2) and custom
  // December ranges (6: Dec 1-15, 7: Dec 20-31).
  const result = findConflicts(
    { id: 99, category: "FOOD", workspaceId: "ws_1", isActive: true, period: "monthly", startDate: null, endDate: null },
    baseBudgets
  );
  assert.deepStrictEqual(result.sort(), [1, 2, 6, 7].sort());
});

test("findConflicts excludes different workspace", () => {
  resetTestState(baseBudgets, 8);
  const result = findConflicts(
    { id: 99, category: "Food", workspaceId: "ws_2", isActive: true, period: "monthly", startDate: null, endDate: null },
    baseBudgets
  );
  // Budget id 4 is in ws_2 with category Food, active
  assert.deepStrictEqual(result, [4]);
});

test("findConflicts excludes inactive budgets", () => {
  resetTestState(baseBudgets, 8);
  const result = findConflicts(
    { id: 99, category: "Food", workspaceId: "ws_1", isActive: true, period: "monthly", startDate: null, endDate: null },
    baseBudgets
  );
  // id 5 is inactive, should be excluded
  assert.ok(!result.includes(5));
  assert.ok(result.includes(1));
  assert.ok(result.includes(2));
});

test("findConflicts excludes self", () => {
  resetTestState(baseBudgets, 8);
  const result = findConflicts(
    { id: 1, category: "Food", workspaceId: "ws_1", isActive: true, period: "monthly", startDate: null, endDate: null },
    baseBudgets
  );
  // id 1 is self, should be excluded; id 2 is same category case-insensitive
  assert.ok(!result.includes(1));
  assert.ok(result.includes(2));
});

test("findConflicts detects custom date overlap", () => {
  resetTestState(baseBudgets, 8);
  // Budget id 6: custom Dec 1-15. Proposed: custom Dec 10-20 -> overlap
  const result = findConflicts(
    { id: 99, category: "Food", workspaceId: "ws_1", isActive: true, period: "custom", startDate: "2026-12-10", endDate: "2026-12-20" },
    baseBudgets
  );
  assert.ok(result.includes(6));
  // Budget id 7: custom Dec 20-31. Proposed ends Dec 20 -> inclusive boundary overlap
  assert.ok(result.includes(7));
});

test("findConflicts excludes custom date non-overlap", () => {
  resetTestState(baseBudgets, 8);
  // Budget id 6: custom Dec 1-15. Proposed: custom Dec 20-31 -> no overlap
  const result = findConflicts(
    { id: 99, category: "Food", workspaceId: "ws_1", isActive: true, period: "custom", startDate: "2026-12-20", endDate: "2026-12-31" },
    baseBudgets
  );
  assert.ok(!result.includes(6));
  // Budget id 7: custom Dec 20-31. Proposed: custom Dec 20-31 -> inclusive overlap
  assert.ok(result.includes(7));
});

test("findConflicts legacy budget overlaps everything", () => {
  resetTestState(baseBudgets, 8);
  // Budget id 1: legacy (no period), active, Food, ws_1. Overlaps any dated range.
  const result = findConflicts(
    { id: 99, category: "Food", workspaceId: "ws_1", isActive: true, period: "custom", startDate: "2026-12-01", endDate: "2026-12-31" },
    baseBudgets
  );
  assert.ok(result.includes(1));
  assert.ok(result.includes(2));
});

// ---------------------------------------------------------------------------
// Reset state after tests
// ---------------------------------------------------------------------------
test("resetTestState restores clean state", () => {
  resetTestState([], 1);
  assert.deepStrictEqual(budgetRoutes.getBudgets(), []);
});
