// Stage 8 Phase 3E — Unit tests for canAccessRecord() authorization helper.
// Uses Node.js built-in node:test and node:assert.
// Does not modify any persistent financial JSON files.

const { test } = require("node:test");
const assert = require("node:assert");

const { canAccessRecord } = require("../middleware/rbacMiddleware");

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------
const owner = { userId: 1, email: "owner@example.com", role: "owner", workspaceId: "ws_1" };
const admin = { userId: 2, email: "admin@example.com", role: "admin", workspaceId: "ws_1" };
const member = { userId: 3, email: "member@example.com", role: "member", workspaceId: "ws_1" };
const otherMember = { userId: 4, email: "othermember@example.com", role: "member", workspaceId: "ws_1" };
const viewer = { userId: 5, email: "viewer@example.com", role: "viewer", workspaceId: "ws_1" };
const otherWorkspaceUser = { userId: 6, email: "otherws@example.com", role: "member", workspaceId: "ws_2" };

const recordOwnedByMember = {
  id: 1,
  workspaceId: "ws_1",
  createdBy: 3,
};
const recordOwnedByOwner = {
  id: 2,
  workspaceId: "ws_1",
  createdBy: 1,
};
const recordOtherWorkspace = {
  id: 3,
  workspaceId: "ws_2",
  createdBy: 6,
};

// ---------------------------------------------------------------------------
// 1. Missing user or record
// ---------------------------------------------------------------------------
test("canAccessRecord returns false when record is missing", () => {
  assert.strictEqual(canAccessRecord(null, member), false);
  assert.strictEqual(canAccessRecord(undefined, member), false);
});

test("canAccessRecord returns false when user is missing", () => {
  assert.strictEqual(canAccessRecord(recordOwnedByMember, null), false);
  assert.strictEqual(canAccessRecord(recordOwnedByMember, undefined), false);
});

test("canAccessRecord returns false when both are missing", () => {
  assert.strictEqual(canAccessRecord(null, undefined), false);
  assert.strictEqual(canAccessRecord(undefined, null), false);
});

// ---------------------------------------------------------------------------
// 2. Owner access within workspace
// ---------------------------------------------------------------------------
test("owner can access any record within their workspace", () => {
  assert.strictEqual(canAccessRecord(recordOwnedByMember, owner), true);
  assert.strictEqual(canAccessRecord(recordOwnedByOwner, owner), true);
});

// ---------------------------------------------------------------------------
// 3. Admin access within workspace
// ---------------------------------------------------------------------------
test("admin can access any record within their workspace", () => {
  assert.strictEqual(canAccessRecord(recordOwnedByMember, admin), true);
  assert.strictEqual(canAccessRecord(recordOwnedByOwner, admin), true);
});

// ---------------------------------------------------------------------------
// 4. Member accessing own record
// ---------------------------------------------------------------------------
test("member can access their own record", () => {
  assert.strictEqual(canAccessRecord(recordOwnedByMember, member), true);
});

// ---------------------------------------------------------------------------
// 5. Member accessing another member's record
// ---------------------------------------------------------------------------
test("member cannot access another member's record", () => {
  const recordOwnedByOther = { id: 9, workspaceId: "ws_1", createdBy: 4 };
  assert.strictEqual(canAccessRecord(recordOwnedByOther, member), false);
});

// ---------------------------------------------------------------------------
// 6. Viewer helper behavior
// ---------------------------------------------------------------------------
test("viewer follows the same ownership rule as member (own record allowed)", () => {
  assert.strictEqual(canAccessRecord(recordOwnedByOwner, viewer), false);
});

test("viewer can access their own record per the helper", () => {
  const viewerOwned = { id: 5, workspaceId: "ws_1", createdBy: 5 };
  assert.strictEqual(canAccessRecord(viewerOwned, viewer), true);
});

// ---------------------------------------------------------------------------
// 7. Missing createdBy
// ---------------------------------------------------------------------------
test("member is denied when record is missing createdBy", () => {
  const recordNoCreator = { id: 8, workspaceId: "ws_1" };
  assert.strictEqual(canAccessRecord(recordNoCreator, member), false);
});

test("viewer is denied when record is missing createdBy", () => {
  const recordNoCreator = { id: 8, workspaceId: "ws_1" };
  assert.strictEqual(canAccessRecord(recordNoCreator, viewer), false);
});

test("owner can access a record missing createdBy within workspace", () => {
  const recordNoCreator = { id: 8, workspaceId: "ws_1" };
  assert.strictEqual(canAccessRecord(recordNoCreator, owner), true);
});

test("admin can access a record missing createdBy within workspace", () => {
  const recordNoCreator = { id: 8, workspaceId: "ws_1" };
  assert.strictEqual(canAccessRecord(recordNoCreator, admin), true);
});

// ---------------------------------------------------------------------------
// 8. Cross-workspace access
// ---------------------------------------------------------------------------
test("cross-workspace access is denied for all roles", () => {
  assert.strictEqual(canAccessRecord(recordOtherWorkspace, owner), false);
  assert.strictEqual(canAccessRecord(recordOtherWorkspace, admin), false);
  assert.strictEqual(canAccessRecord(recordOtherWorkspace, member), false);
  assert.strictEqual(canAccessRecord(recordOtherWorkspace, viewer), false);
  assert.strictEqual(canAccessRecord(recordOtherWorkspace, otherWorkspaceUser), true);
});

// ---------------------------------------------------------------------------
// 9. Missing workspaceId
// ---------------------------------------------------------------------------
test("record missing workspaceId is denied when user has a workspaceId", () => {
  const recordNoWorkspace = { id: 7, createdBy: 3 };
  assert.strictEqual(canAccessRecord(recordNoWorkspace, member), false);
});

test("user missing workspaceId is denied when record has a workspaceId", () => {
  const userNoWorkspace = { userId: 3, role: "member" };
  assert.strictEqual(canAccessRecord(recordOwnedByMember, userNoWorkspace), false);
});

test("both record and user missing workspaceId: helper compares undefined === undefined", () => {
  const recordNoWorkspace = { id: 7, createdBy: 3 };
  const userNoWorkspace = { userId: 3, role: "member" };
  // Existing behavior: undefined !== undefined is false, so workspace check passes;
  // ownership then governs. createdBy matches userId -> true.
  assert.strictEqual(canAccessRecord(recordNoWorkspace, userNoWorkspace), true);
});
