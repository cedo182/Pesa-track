import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import React from "react";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

// Mock auth module — render the REAL SavingsGoalsPage component
vi.mock("../app/lib/auth", () => ({
  useAuth: vi.fn(),
  canCreate: vi.fn(),
  canModifyRecord: vi.fn(),
  canContributeToGoal: vi.fn(),
}));

import { useAuth, canCreate, canModifyRecord, canContributeToGoal } from "../app/lib/auth";
import SavingsGoalsPage from "../app/savings-goals/page";

const mockUseAuth = useAuth;
const mockCanCreate = canCreate;
const mockCanModifyRecord = canModifyRecord;
const mockCanContributeToGoal = canContributeToGoal;
const mockApiFetch = vi.fn();

const mockUser = (overrides = {}) => ({
  id: 1,
  email: "test@example.com",
  role: "member",
  workspaceId: "ws_1",
  ...overrides,
});

const setupAuth = (authOverrides = {}, authzOverrides = {}) => {
  mockUseAuth.mockReturnValue({
    isAuthenticated: true,
    loading: false,
    user: mockUser(authOverrides),
    apiFetch: mockApiFetch,
    ...authOverrides,
  });
  mockCanCreate.mockReturnValue(authzOverrides.canCreate ?? true);
  mockCanModifyRecord.mockReturnValue(authzOverrides.canModifyRecord ?? true);
  mockCanContributeToGoal.mockReturnValue(authzOverrides.canContributeToGoal ?? true);
};

const mockJsonResponse = (data, status = 200, ok = true) => ({
  ok,
  status,
  json: async () => data,
});

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

let previousRender;
const loadPage = (goals = []) => {
  if (previousRender) {
    previousRender.unmount();
  }
  mockApiFetch.mockImplementation((url) => {
    if (url === `${API_URL}/api/savings-goals` || url.endsWith("/api/savings-goals")) {
      return Promise.resolve(mockJsonResponse({ savingsGoals: goals }));
    }
    return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
  });
  previousRender = render(React.createElement(SavingsGoalsPage));
  return previousRender;
};

const ownerUser = mockUser({ role: "owner" });
const adminUser = mockUser({ role: "admin" });
const memberUser = mockUser({ role: "member" });
const viewerUser = mockUser({ role: "viewer" });

describe("SavingsGoalsPage - Role-based UI Authorization", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    vi.clearAllMocks();
    previousRender = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const waitForGoalsLoaded = () =>
    waitFor(() => {
      expect(screen.getByText(/Your Savings Goals/i)).toBeInTheDocument();
    });

  // ------------------------------------------------------------------
  // Owner
  // ------------------------------------------------------------------
  describe("Owner", () => {
    it("sees the Create Savings Goal button", async () => {
      setupAuth({ user: ownerUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Create Savings Goal/i })).toBeInTheDocument();
      });
    });

    it("sees Add Money, Edit, and Delete buttons on all goals", async () => {
      setupAuth({ user: ownerUser }, { canCreate: true, canModifyRecord: true, canContributeToGoal: true });
      const goals = [
        { id: 1, name: "Emergency Fund", category: "Emergency Fund", targetAmount: 10000, currentAmount: 3000, targetDate: "2026-12-31", description: "", status: "Active", workspaceId: "ws_1", createdBy: 2 },
        { id: 2, name: "Travel", category: "Travel", targetAmount: 5000, currentAmount: 1000, targetDate: "2026-12-31", description: "", status: "Active", workspaceId: "ws_1", createdBy: 3 },
      ];
      loadPage(goals);
      await waitForGoalsLoaded();

      const addMoneyButtons = screen.getAllByRole("button", { name: /Add Money/i });
      const editButtons = screen.getAllByRole("button", { name: /Edit/i });
      const deleteButtons = screen.getAllByRole("button", { name: /Delete/i });
      expect(addMoneyButtons).toHaveLength(2);
      expect(editButtons).toHaveLength(2);
      expect(deleteButtons).toHaveLength(2);
    });
  });

  // ------------------------------------------------------------------
  // Admin
  // ------------------------------------------------------------------
  describe("Admin", () => {
    it("sees the Create Savings Goal button", async () => {
      setupAuth({ user: adminUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Create Savings Goal/i })).toBeInTheDocument();
      });
    });

    it("sees Add Money, Edit, and Delete buttons on all goals", async () => {
      setupAuth({ user: adminUser }, { canCreate: true, canModifyRecord: true, canContributeToGoal: true });
      const goals = [
        { id: 1, name: "Emergency Fund", category: "Emergency Fund", targetAmount: 10000, currentAmount: 3000, targetDate: "2026-12-31", description: "", status: "Active", workspaceId: "ws_1", createdBy: 2 },
      ];
      loadPage(goals);
      await waitForGoalsLoaded();

      expect(screen.getAllByRole("button", { name: /Add Money/i })).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: /Edit/i })).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: /Delete/i })).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------
  // Member
  // ------------------------------------------------------------------
  describe("Member", () => {
    it("sees the Create Savings Goal button", async () => {
      setupAuth({ user: memberUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Create Savings Goal/i })).toBeInTheDocument();
      });
    });

    it("sees Add Money, Edit, and Delete buttons only on their own goals", async () => {
      const goals = [
        { id: 1, name: "Own Goal", category: "Emergency Fund", targetAmount: 10000, currentAmount: 3000, targetDate: "2026-12-31", description: "", status: "Active", workspaceId: "ws_1", createdBy: 1 },
        { id: 2, name: "Other Goal", category: "Travel", targetAmount: 5000, currentAmount: 1000, targetDate: "2026-12-31", description: "", status: "Active", workspaceId: "ws_1", createdBy: 99 },
      ];
      setupAuth({ user: memberUser }, { canCreate: true });
      // Mock authorization to return true only for records createdBy === 1
      mockCanModifyRecord.mockImplementation((_user, record) => record.createdBy === 1);
      mockCanContributeToGoal.mockImplementation((_user, record) => record.createdBy === 1);
      loadPage(goals);
      await waitForGoalsLoaded();

      const addMoneyButtons = screen.getAllByRole("button", { name: /Add Money/i });
      const editButtons = screen.getAllByRole("button", { name: /Edit/i });
      const deleteButtons = screen.getAllByRole("button", { name: /Delete/i });

      // Only 1 of each button should show (for the member's own goal)
      expect(addMoneyButtons).toHaveLength(1);
      expect(editButtons).toHaveLength(1);
      expect(deleteButtons).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------
  // Viewer
  // ------------------------------------------------------------------
  describe("Viewer", () => {
    it("does NOT see the Create Savings Goal button", async () => {
      setupAuth({ user: viewerUser }, { canCreate: false });
      loadPage([]);
      expect(screen.queryByRole("button", { name: /Create Savings Goal/i })).not.toBeInTheDocument();
    });

    it("does NOT see Add Money, Edit, or Delete buttons on any goal", async () => {
      setupAuth({ user: viewerUser }, { canCreate: false, canModifyRecord: false, canContributeToGoal: false });
      const goals = [
        { id: 1, name: "Emergency Fund", category: "Emergency Fund", targetAmount: 10000, currentAmount: 3000, targetDate: "2026-12-31", description: "", status: "Active", workspaceId: "ws_1", createdBy: 1 },
      ];
      loadPage(goals);
      await waitForGoalsLoaded();

      expect(screen.queryByRole("button", { name: /Add Money/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Edit/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Delete/i })).not.toBeInTheDocument();
    });
  });
});
