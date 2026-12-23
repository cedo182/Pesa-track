import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import React from "react";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

// Mock auth module — render the REAL TransactionsPage component
vi.mock("../app/lib/auth", () => ({
  useAuth: vi.fn(),
  canCreate: vi.fn(),
  canModifyRecord: vi.fn(),
}));

import { useAuth, canCreate, canModifyRecord } from "../app/lib/auth";
import TransactionsPage from "../app/transactions/page";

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

let previousRender;
const loadPage = (transactions = []) => {
  if (previousRender) {
    previousRender.unmount();
  }
  mockApiFetch.mockImplementation((url) => {
    if (url === "/api/transactions" || url.endsWith("/api/transactions")) {
      return Promise.resolve(mockJsonResponse({ transactions }));
    }
    return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
  });
  previousRender = render(React.createElement(TransactionsPage));
  return previousRender;
};

const ownerUser = mockUser({ role: "owner" });
const adminUser = mockUser({ role: "admin" });
const memberUser = mockUser({ role: "member" });
const viewerUser = mockUser({ role: "viewer" });

describe("TransactionsPage - Role-based UI Authorization", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    vi.clearAllMocks();
    previousRender = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ------------------------------------------------------------------
  // Owner
  // ------------------------------------------------------------------
  describe("Owner", () => {
    it("sees the create transaction form", async () => {
      setupAuth({ user: ownerUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Save Transaction/i })).toBeInTheDocument();
      });
    });

    it("sees Delete button on all transactions", async () => {
      setupAuth({ user: ownerUser }, { canCreate: true, canModifyRecord: true });
      const txs = [
        { id: 1, description: "Salary", category: "Income", type: "income", amount: 5000, date: "2026-12-01", workspaceId: "ws_1", createdBy: 2 },
        { id: 2, description: "Groceries", category: "Food", type: "expense", amount: 300, date: "2026-12-02", workspaceId: "ws_1", createdBy: 3 },
      ];
      loadPage(txs);
      await waitFor(() => {
        expect(screen.getByText("Salary")).toBeInTheDocument();
      });
      const deleteButtons = screen.getAllByRole("button", { name: /Delete/i });
      expect(deleteButtons).toHaveLength(2);
    });
  });

  // ------------------------------------------------------------------
  // Admin
  // ------------------------------------------------------------------
  describe("Admin", () => {
    it("sees the create transaction form", async () => {
      setupAuth({ user: adminUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Save Transaction/i })).toBeInTheDocument();
      });
    });

    it("sees Delete button on all transactions", async () => {
      setupAuth({ user: adminUser }, { canCreate: true, canModifyRecord: true });
      const txs = [
        { id: 1, description: "Salary", category: "Income", type: "income", amount: 5000, date: "2026-12-01", workspaceId: "ws_1", createdBy: 2 },
      ];
      loadPage(txs);
      await waitFor(() => {
        expect(screen.getByText("Salary")).toBeInTheDocument();
      });
      const deleteButtons = screen.getAllByRole("button", { name: /Delete/i });
      expect(deleteButtons).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------
  // Member
  // ------------------------------------------------------------------
  describe("Member", () => {
    it("sees the create transaction form", async () => {
      setupAuth({ user: memberUser }, { canCreate: true });
      loadPage([]);
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /Save Transaction/i })).toBeInTheDocument();
      });
    });

    it("sees Delete button only on their own transactions", async () => {
      const txs = [
        { id: 1, description: "Own Tx", category: "Food", type: "expense", amount: 300, date: "2026-12-01", workspaceId: "ws_1", createdBy: 1 },
        { id: 2, description: "Other Tx", category: "Food", type: "expense", amount: 200, date: "2026-12-02", workspaceId: "ws_1", createdBy: 99 },
      ];
      setupAuth({ user: memberUser }, { canCreate: true });
      // Mock canModifyRecord to return true only for record createdBy === 1
      mockCanModifyRecord.mockImplementation((_user, record) => record.createdBy === 1);
      loadPage(txs);
      await waitFor(() => {
        expect(screen.getByText("Own Tx")).toBeInTheDocument();
        expect(screen.getByText("Other Tx")).toBeInTheDocument();
      });

      const deleteButtons = screen.getAllByRole("button", { name: /Delete/i });
      // Only 1 delete button should show (for the member's own transaction)
      expect(deleteButtons).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------
  // Viewer
  // ------------------------------------------------------------------
  describe("Viewer", () => {
    it("does NOT see the create transaction form", async () => {
      setupAuth({ user: viewerUser }, { canCreate: false });
      loadPage([]);
      expect(screen.queryByRole("button", { name: /Save Transaction/i })).not.toBeInTheDocument();
    });

    it("does NOT see Delete buttons on any transaction", async () => {
      setupAuth({ user: viewerUser }, { canCreate: false, canModifyRecord: false });
      const txs = [
        { id: 1, description: "Salary", category: "Income", type: "income", amount: 5000, date: "2026-12-01", workspaceId: "ws_1", createdBy: 1 },
      ];
      loadPage(txs);
      await waitFor(() => {
        expect(screen.getByText("Salary")).toBeInTheDocument();
      });
      expect(screen.queryByRole("button", { name: /Delete/i })).not.toBeInTheDocument();
    });
  });
});
