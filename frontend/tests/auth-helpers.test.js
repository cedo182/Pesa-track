import { describe, it, expect } from "vitest";

import {
  getUserId,
  canCreate,
  canModifyRecord,
  canContributeToGoal,
} from "../app/lib/auth-helpers";

describe("Auth helpers - getUserId", () => {
  it("returns user.id when present", () => {
    expect(getUserId({ id: 7, role: "member" })).toBe(7);
  });

  it("falls back to user.userId when id is absent", () => {
    expect(getUserId({ userId: 3, role: "member" })).toBe(3);
  });

  it("returns undefined for null/undefined user", () => {
    expect(getUserId(null)).toBeUndefined();
    expect(getUserId(undefined)).toBeUndefined();
  });

  it("returns undefined when neither id nor userId is present", () => {
    expect(getUserId({ role: "member" })).toBeUndefined();
  });
});

describe("Auth helpers - canCreate", () => {
  it("allows owner to create", () => {
    expect(canCreate({ id: 1, role: "owner" })).toBe(true);
  });

  it("allows admin to create", () => {
    expect(canCreate({ id: 1, role: "admin" })).toBe(true);
  });

  it("allows member to create", () => {
    expect(canCreate({ id: 1, role: "member" })).toBe(true);
  });

  it("denies viewer from creating", () => {
    expect(canCreate({ id: 1, role: "viewer" })).toBe(false);
  });

  it("denies null/undefined user", () => {
    expect(canCreate(null)).toBe(false);
    expect(canCreate(undefined)).toBe(false);
  });

  it("denies user with no role", () => {
    expect(canCreate({ id: 1 })).toBe(false);
  });
});

describe("Auth helpers - canModifyRecord", () => {
  const record = { id: 10, createdBy: 5 };

  it("allows owner to modify any record", () => {
    expect(canModifyRecord({ id: 1, role: "owner" }, record)).toBe(true);
  });

  it("allows admin to modify any record", () => {
    expect(canModifyRecord({ id: 1, role: "admin" }, record)).toBe(true);
  });

  it("allows member to modify their own record", () => {
    expect(canModifyRecord({ id: 5, role: "member" }, record)).toBe(true);
  });

  it("denies member from modifying another member's record", () => {
    expect(canModifyRecord({ id: 99, role: "member" }, record)).toBe(false);
  });

  it("denies viewer from modifying any record", () => {
    expect(canModifyRecord({ id: 1, role: "viewer" }, record)).toBe(false);
  });

  it("denies member when record has no createdBy", () => {
    expect(canModifyRecord({ id: 5, role: "member" }, { id: 10 })).toBe(false);
  });

  it("denies member when user has no id", () => {
    expect(canModifyRecord({ role: "member" }, record)).toBe(false);
  });

  it("denies null/undefined user", () => {
    expect(canModifyRecord(null, record)).toBe(false);
    expect(canModifyRecord(undefined, record)).toBe(false);
  });

  it("denies null/undefined record", () => {
    expect(canModifyRecord({ id: 1, role: "owner" }, null)).toBe(false);
    expect(canModifyRecord({ id: 1, role: "owner" }, undefined)).toBe(false);
  });
});

describe("Auth helpers - canContributeToGoal", () => {
  const goal = { id: 20, createdBy: 42 };

  it("allows owner to contribute to any goal", () => {
    expect(canContributeToGoal({ id: 1, role: "owner" }, goal)).toBe(true);
  });

  it("allows admin to contribute to any goal", () => {
    expect(canContributeToGoal({ id: 1, role: "admin" }, goal)).toBe(true);
  });

  it("allows member to contribute to their own goal", () => {
    expect(canContributeToGoal({ id: 42, role: "member" }, goal)).toBe(true);
  });

  it("denies member from contributing to another member's goal", () => {
    expect(canContributeToGoal({ id: 99, role: "member" }, goal)).toBe(false);
  });

  it("denies viewer from contributing to any goal", () => {
    expect(canContributeToGoal({ id: 1, role: "viewer" }, goal)).toBe(false);
  });
});
