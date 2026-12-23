import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import React from "react";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

// Mock auth module — render the real Home component, only its API layer is mocked
vi.mock("../app/lib/auth", () => ({
  useAuth: vi.fn(),
}));

import { useAuth } from "../app/lib/auth";

const mockUseAuth = useAuth;
const mockApiFetch = vi.fn();

const mockUser = {
  id: 1,
  email: "test@example.com",
  role: "member",
  workspaceId: "ws_1",
};

const setupAuth = (authOverrides = {}) => {
  mockUseAuth.mockReturnValue({
    isAuthenticated: true,
    loading: false,
    user: mockUser,
    apiFetch: mockApiFetch,
    ...authOverrides,
  });
};

const mockJsonResponse = (data, status = 200, ok = true) => ({
  ok,
  status,
  json: async () => data,
});

const loadPage = async (budgets = [], transactions = [], savingsGoals = []) => {
  mockApiFetch.mockImplementation((url, options = {}) => {
    const method = options.method || "GET";
    if (method === "GET" && url === "/api/budgets") {
      return Promise.resolve(mockJsonResponse({ budgets }));
    }
    if (method === "GET" && url === "/api/transactions") {
      return Promise.resolve(mockJsonResponse({ transactions }));
    }
    if (method === "GET" && url === "/api/savings-goals") {
      return Promise.resolve(mockJsonResponse({ savingsGoals }));
    }
    return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
  });
  // Dynamic import after mocks are hoisted, to avoid Vite import-analysis
  // choking on JSX inside frontend/app/page.jsx.
  const { default: Home } = await import("../app/page");
  return render(React.createElement(Home));
};

const waitForDashboard = () =>
  waitFor(() => {
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeInTheDocument();
  });

// Scope a query to the Budget Overview section so stat-card text doesn't
// collide with the same text in Recent Transactions.
const budgetOverview = () => within(screen.getByText("Budget Overview").closest("section"));

describe("Dashboard - Category Normalization (case-insensitive)", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    setupAuth();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("matches categories case-insensitively (budget 'Food' vs transaction 'food')", async () => {
    await loadPage(
      [
        {
          id: 1,
          category: "Food",
          limit: 10000,
          spent: 0,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: true,
        },
      ],
      [
        {
          id: 1,
          type: "expense",
          category: "food",
          amount: 500,
          date: "2026-12-17T10:00:00.000Z",
          workspaceId: "ws_1",
        },
      ],
      []
    );
    await waitForDashboard();

    // Budget spending should include the transaction (500), not exclude it (0)
    expect(budgetOverview().getByText("- KSh 500")).toBeInTheDocument();
    // Remaining = 10000 - 500 = 9500
    expect(budgetOverview().getByText("+ KSh 9,500")).toBeInTheDocument();
  });

  it("matches categories case-insensitively (budget 'FOOD' vs transaction 'Food')", async () => {
    await loadPage(
      [
        {
          id: 1,
          category: "FOOD",
          limit: 10000,
          spent: 0,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: true,
        },
      ],
      [
        {
          id: 1,
          type: "expense",
          category: "Food",
          amount: 250,
          date: "2026-12-17T10:00:00.000Z",
          workspaceId: "ws_1",
        },
      ],
      []
    );
    await waitForDashboard();

    expect(budgetOverview().getByText("- KSh 250")).toBeInTheDocument();
  });
});

describe("Dashboard - Whitespace-Normalized Category Matching", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    setupAuth();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizes whitespace in category names (budget '  Transport  ' vs transaction 'Transport')", async () => {
    await loadPage(
      [
        {
          id: 1,
          category: "  Transport  ",
          limit: 5000,
          spent: 0,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: true,
        },
      ],
      [
        {
          id: 1,
          type: "expense",
          category: "Transport",
          amount: 300,
          date: "2026-12-17T10:00:00.000Z",
          workspaceId: "ws_1",
        },
      ],
      []
    );
    await waitForDashboard();

    expect(budgetOverview().getByText("- KSh 300")).toBeInTheDocument();
    // Remaining = 5000 - 300 = 4700
    expect(budgetOverview().getByText("+ KSh 4,700")).toBeInTheDocument();
  });
});

describe("Dashboard - Legacy Active Status (missing isActive)", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    setupAuth();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("treats a budget without isActive as active (included in totals)", async () => {
    await loadPage(
      [
        {
          id: 1,
          category: "Food",
          limit: 10000,
          spent: 0,
          period: "monthly",
          workspaceId: "ws_1",
          // no isActive property
        },
      ],
      [],
      []
    );
    await waitForDashboard();

    // Legacy budget is included: Total Budget = 10000
    // Scope to the Total Budget stat card specifically (sibling of "Total Budget" label)
    const totalBudgetCard = within(
      screen.getByText("Total Budget").closest("div")
    );
    expect(totalBudgetCard.getByText("+ KSh 10,000")).toBeInTheDocument();
    // Not "No active budgets found"
    expect(screen.queryByText("No active budgets found.")).not.toBeInTheDocument();
  });

  it("excludes explicitly inactive budgets (isActive: false)", async () => {
    await loadPage(
      [
        {
          id: 1,
          category: "Food",
          limit: 10000,
          spent: 0,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: false,
        },
      ],
      [],
      []
    );
    await waitForDashboard();

    // Explicitly inactive budget excluded: no active budgets
    expect(screen.getByText("No active budgets found.")).toBeInTheDocument();
    expect(screen.queryByText("+ KSh 10,000")).not.toBeInTheDocument();
  });
});

describe("Dashboard - Individual Budget Progress Uses Server-Computed Spent", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    setupAuth();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("displays server-computed budget.spent for individual progress", async () => {
    // Server returns spent: 750 (computed by backend computeSpent())
    await loadPage(
      [
        {
          id: 1,
          category: "Food",
          limit: 1000,
          spent: 750,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: true,
        },
      ],
      [],
      []
    );
    await waitForDashboard();

    // 750 / 1000 = 75%
    expect(screen.getByText("75% used")).toBeInTheDocument();
    expect(screen.getByText("KSh 750 spent of KSh 1,000")).toBeInTheDocument();
    // Remaining = 1000 - 750 = 250
    expect(screen.getByText("KSh 250 remaining")).toBeInTheDocument();
  });

  it("displays over-limit indicator when server-computed spent exceeds limit", async () => {
    await loadPage(
      [
        {
          id: 1,
          category: "Food",
          limit: 1000,
          spent: 1200,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: true,
        },
      ],
      [],
      []
    );
    await waitForDashboard();

    expect(screen.getByText("120% used")).toBeInTheDocument();
    expect(screen.getByText("KSh 1,200 spent of KSh 1,000")).toBeInTheDocument();
    expect(screen.getByText("Over by KSh 200")).toBeInTheDocument();
  });
});

describe("Dashboard - Existing Totals Remain Correct", () => {
  beforeEach(() => {
    mockApiFetch.mockReset();
    setupAuth();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("computes income, expenses, net savings and savings rate correctly", async () => {
    await loadPage(
      [
        {
          id: 1,
          category: "Food",
          limit: 10000,
          spent: 2000,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: true,
        },
      ],
      [
        {
          id: 1,
          type: "income",
          category: "Salary",
          amount: 12000,
          date: "2026-12-17T10:00:00.000Z",
          workspaceId: "ws_1",
        },
        {
          id: 2,
          type: "expense",
          category: "Food",
          amount: 3000,
          date: "2026-12-17T10:00:00.000Z",
          workspaceId: "ws_1",
        },
      ],
      []
    );
    await waitForDashboard();

    // Total Income stat card (scope to stats section to avoid collision with
    // the transaction row which also shows "+ KSh 12,000")
    const statsSection = within(screen.getByText("Total Income").closest("section"));
    expect(statsSection.getByText("+ KSh 12,000")).toBeInTheDocument();
    expect(statsSection.getByText("- KSh 3,000")).toBeInTheDocument();
    // Total Balance = 12000 - 3000 = 9000 (balance-card is unique)
    expect(screen.getByText("+ KSh 9,000.00")).toBeInTheDocument();
    // Savings Rate = 9000 / 12000 * 100 = 75%
    expect(screen.getByText("75.0%")).toBeInTheDocument();
  });

  it("computes budget aggregate metrics correctly (deduplicated spending)", async () => {
    await loadPage(
      [
        {
          id: 1,
          category: "Food",
          limit: 10000,
          spent: 500,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: true,
        },
        {
          id: 2,
          category: "Food",
          limit: 5000,
          spent: 500,
          period: "monthly",
          workspaceId: "ws_1",
          isActive: true,
        },
      ],
      [
        {
          id: 1,
          type: "expense",
          category: "Food",
          amount: 500,
          date: "2026-12-17T10:00:00.000Z",
          workspaceId: "ws_1",
        },
      ],
      []
    );
    await waitForDashboard();

    // Total Budget = 10000 + 5000 = 15000
    expect(budgetOverview().getByText("+ KSh 15,000")).toBeInTheDocument();
    // Deduplicated spending = 500 (transaction counted once across both Food budgets)
    expect(budgetOverview().getByText("- KSh 500")).toBeInTheDocument();
    // Remaining = 15000 - 500 = 14500
    expect(budgetOverview().getByText("+ KSh 14,500")).toBeInTheDocument();
    // Utilization = 500 / 15000 * 100 = 3.33...%
    expect(budgetOverview().getByText("3.3%")).toBeInTheDocument();
  });
});
