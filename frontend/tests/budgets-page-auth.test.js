import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import React from "react";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

// Mock auth module — render the REAL BudgetsPage component
vi.mock("../app/lib/auth", () => ({
  useAuth: vi.fn(),
  canCreate: vi.fn(),
  canModifyRecord: vi.fn(),
  canContributeToGoal: vi.fn(),
}));

import { useAuth, canCreate, canModifyRecord } from "../app/lib/auth";
import BudgetsPage from "../app/budgets/page";

const mockUseAuth = useAuth;
const mockCanCreate = canCreate;
const mockCanModifyRecord = canModifyRecord;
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
};

const mockJsonResponse = (data, status = 200, ok = true) => ({
  ok,
  status,
  json: async () => data,
});

const API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/budgets";
const TRANSACTIONS_API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/transactions";

let previousRender;
const loadPage = (budgets = [], transactions = []) => {
  if (previousRender) {
    previousRender.unmount();
  }
  mockApiFetch.mockImplementation((url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET" && url === API) {
      return Promise.resolve(mockJsonResponse({ budgets }));
    }
    if (method === "GET" && url === TRANSACTIONS_API) {
      return Promise.resolve(mockJsonResponse({ transactions }));
    }
    return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
  });
  previousRender = render(React.createElement(BudgetsPage));
  return previousRender;
};

const ownerUser = mockUser({ role: "owner" });
const adminUser = mockUser({ role: "admin" });
const memberUser = mockUser({ role: "member" });
const viewerUser = mockUser({ role: "viewer" });

describe("BudgetsPage - Role-based UI Authorization", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    vi.clearAllMocks();
    previousRender = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const waitForBudgetsLoaded = () =>
    waitFor(() => {
      expect(screen.getByText(/Your Budgets/i)).toBeInTheDocument();
    });

  // ------------------------------------------------------------------
  // Owner
  // ------------------------------------------------------------------
  describe("Owner", () => {
    it("sees the Create Budget button", async () => {
      setupAuth({ user: ownerUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Create Budget/i })).toBeInTheDocument();
      });
    });

    it("sees Edit and Delete buttons on all budgets", async () => {
      setupAuth({ user: ownerUser }, { canCreate: true, canModifyRecord: true });
      const budgets = [
        { id: 1, category: "Food", limit: 1000, spent: 500, period: "monthly", isActive: true, workspaceId: "ws_1", createdBy: 2 },
        { id: 2, category: "Transport", limit: 500, spent: 100, period: "monthly", isActive: true, workspaceId: "ws_1", createdBy: 3 },
      ];
      loadPage(budgets);
      await waitForBudgetsLoaded();

      const editButtons = screen.getAllByRole("button", { name: /Edit/i });
      const deleteButtons = screen.getAllByRole("button", { name: /Delete/i });
      expect(editButtons).toHaveLength(2);
      expect(deleteButtons).toHaveLength(2);
    });
  });

  // ------------------------------------------------------------------
  // Admin
  // ------------------------------------------------------------------
  describe("Admin", () => {
    it("sees the Create Budget button", async () => {
      setupAuth({ user: adminUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Create Budget/i })).toBeInTheDocument();
      });
    });

    it("sees Edit and Delete buttons on all budgets", async () => {
      setupAuth({ user: adminUser }, { canCreate: true, canModifyRecord: true });
      const budgets = [
        { id: 1, category: "Food", limit: 1000, spent: 500, period: "monthly", isActive: true, workspaceId: "ws_1", createdBy: 2 },
      ];
      loadPage(budgets);
      await waitForBudgetsLoaded();

      const editButtons = screen.getAllByRole("button", { name: /Edit/i });
      const deleteButtons = screen.getAllByRole("button", { name: /Delete/i });
      expect(editButtons).toHaveLength(1);
      expect(deleteButtons).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------
  // Member
  // ------------------------------------------------------------------
  describe("Member", () => {
    it("sees the Create Budget button", async () => {
      setupAuth({ user: memberUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Create Budget/i })).toBeInTheDocument();
      });
    });

    it("sees Edit and Delete buttons only on their own budgets", async () => {
      const budgets = [
        { id: 1, category: "Food", limit: 1000, spent: 500, period: "monthly", isActive: true, workspaceId: "ws_1", createdBy: 1 },
        { id: 2, category: "Transport", limit: 500, spent: 100, period: "monthly", isActive: true, workspaceId: "ws_1", createdBy: 99 },
      ];
      setupAuth({ user: memberUser }, { canCreate: true });
      // Mock canModifyRecord to return true only for record createdBy === 1
      mockCanModifyRecord.mockImplementation((_user, record) => record.createdBy === 1);
      loadPage(budgets);
      await waitForBudgetsLoaded();

      const editButtons = screen.getAllByRole("button", { name: /Edit/i });
      const deleteButtons = screen.getAllByRole("button", { name: /Delete/i });
      // Only 1 edit/delete button pair should show (for the member's own budget)
      expect(editButtons).toHaveLength(1);
      expect(deleteButtons).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------
  // Viewer
  // ------------------------------------------------------------------
  describe("Viewer", () => {
    it("does NOT see the Create Budget button", async () => {
      setupAuth({ user: viewerUser }, { canCreate: false });
      loadPage([]);
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.queryByRole("button", { name: /Create Budget/i })).not.toBeInTheDocument();
    });

    it("does NOT see Edit or Delete buttons on any budget", async () => {
      setupAuth({ user: viewerUser }, { canCreate: false, canModifyRecord: false });
      const budgets = [
        { id: 1, category: "Food", limit: 1000, spent: 500, period: "monthly", isActive: true, workspaceId: "ws_1", createdBy: 1 },
      ];
      loadPage(budgets);
      await waitForBudgetsLoaded();

      expect(screen.queryByRole("button", { name: /Edit/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Delete/i })).not.toBeInTheDocument();
    });
  });
});
