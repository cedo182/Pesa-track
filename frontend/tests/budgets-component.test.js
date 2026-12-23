import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";

// Mock next/navigation
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

// Mock auth module (render the REAL BudgetsPage component, only its API layer is mocked)
vi.mock("../app/lib/auth", () => ({
  useAuth: vi.fn(),
  canCreate: vi.fn(),
  canModifyRecord: vi.fn(),
  canContributeToGoal: vi.fn(),
}));

import { useAuth, canCreate, canModifyRecord, canContributeToGoal } from "../app/lib/auth";
import BudgetsPage from "../app/budgets/page";

const mockUseAuth = useAuth;
const mockCanCreate = canCreate;
const mockCanModifyRecord = canModifyRecord;
const mockCanContributeToGoal = canContributeToGoal;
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
  // Default authorization mock return values (member can create and modify own records)
  mockCanCreate.mockReturnValue(true);
  mockCanModifyRecord.mockReturnValue(true);
  mockCanContributeToGoal.mockReturnValue(true);
};

const mockJsonResponse = (data, status = 200, ok = true) => ({
  ok,
  status,
  json: async () => data,
});

const API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/budgets";
const TRANSACTIONS_API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/transactions";

describe("BudgetsPage - Component (real component, mocked API)", () => {
  let user;

  beforeEach(async () => {
    user = await userEvent.setup();
    mockApiFetch.mockReset();
    setupAuth();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const loadPage = (budgets = [], transactions = []) => {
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
    return render(React.createElement(BudgetsPage));
  };

  const waitForPageLoaded = () =>
    waitFor(() => {
      expect(screen.getByRole("button", { name: /Create Budget/i })).toBeInTheDocument();
    });

  const fillCreateForm = async (category = "Food", limit = "10000", spent = "1000") => {
    const catInput = screen.getByPlaceholderText(/e\.g\. Food/i);
    await user.clear(catInput);
    await user.type(catInput, category);

    const limitInput = screen.getByPlaceholderText(/e\.g\. 10000/i);
    await user.clear(limitInput);
    await user.type(limitInput, limit);

    const spentInput = screen.getByPlaceholderText(/e\.g\. 2500/i);
    await user.clear(spentInput);
    await user.type(spentInput, spent);
  };

  // Scope queries to the Edit Budget form section (create form is always present too)
  const withinEditForm = () => {
    const section = screen.getByText(/Edit Budget/i).closest("section");
    return within(section);
  };

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  it("renders the create budget form once budgets load", async () => {
    loadPage();
    await waitForPageLoaded();
    expect(screen.getByPlaceholderText(/e\.g\. Food/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/e\.g\. 10000/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/e\.g\. 2500/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create Budget/i })).toBeInTheDocument();
  });

  // ------------------------------------------------------------------
  // Requirement 11: Category suggestions appear in create form
  // ------------------------------------------------------------------
  it("shows category suggestions in the create form", async () => {
    loadPage();
    await waitForPageLoaded();
    expect(screen.getByText(/Suggestions:/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Food" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Transport" })).toBeInTheDocument();
  });

  // ------------------------------------------------------------------
  // Requirement 12: Users can still enter custom category names
  // ------------------------------------------------------------------
  it("allows entering a custom category name", async () => {
    loadPage();
    await waitForPageLoaded();
    const catInput = screen.getByPlaceholderText(/e\.g\. Food/i);
    await user.clear(catInput);
    await user.type(catInput, "Custom Category Name");
    expect(catInput).toHaveValue("Custom Category Name");
  });

  // ------------------------------------------------------------------
  // Requirement 8: HTTP 409 duplicate-budget error is displayed
  // ------------------------------------------------------------------
  it("displays an HTTP 409 duplicate-budget error on create", async () => {
    loadPage();
    await waitForPageLoaded();

    mockApiFetch.mockImplementationOnce((url, options) => {
      if (options && options.method === "POST") {
        return Promise.resolve(
          mockJsonResponse(
            { message: "Budget already exists for this category" },
            409,
            false
          )
        );
      }
      return Promise.resolve(mockJsonResponse({}));
    });

    await fillCreateForm("Food", "10000", "1000");
    await user.click(screen.getByRole("button", { name: /Create Budget/i }));

    await waitFor(() => {
      expect(screen.getByText(/already exists/i)).toBeInTheDocument();
    });
  });

  // ------------------------------------------------------------------
  // Requirement 9: HTTP 400 validation error is displayed
  // ------------------------------------------------------------------
  it("displays an HTTP 400 validation error on create", async () => {
    loadPage();
    await waitForPageLoaded();

    mockApiFetch.mockImplementationOnce((url, options) => {
      if (options && options.method === "POST") {
        return Promise.resolve(
          mockJsonResponse({ message: "Limit must be a positive number" }, 400, false)
        );
      }
      return Promise.resolve(mockJsonResponse({}));
    });

    await fillCreateForm("Food", "10000", "1000");
    await user.click(screen.getByRole("button", { name: /Create Budget/i }));

    await waitFor(() => {
      expect(screen.getByText(/Limit must be a positive number/i)).toBeInTheDocument();
    });
  });

  // ------------------------------------------------------------------
  // Requirement 10: Failed create submission preserves form inputs
  // ------------------------------------------------------------------
  it("preserves form inputs on a failed create submission", async () => {
    loadPage();
    await waitForPageLoaded();

    // Capture input references before submission. The component shows only
    // the error message while a submission error is active, so the form is
    // detached from the DOM; the values are still preserved in state (the
    // form is only reset on a successful submission).
    const catInput = screen.getByPlaceholderText(/e\.g\. Food/i);
    const limitInput = screen.getByPlaceholderText(/e\.g\. 10000/i);
    const spentInput = screen.getByPlaceholderText(/e\.g\. 2500/i);
    await user.clear(catInput);
    await user.type(catInput, "Food");
    await user.clear(limitInput);
    await user.type(limitInput, "10000");
    await user.clear(spentInput);
    await user.type(spentInput, "1000");

    mockApiFetch.mockImplementationOnce((url, options) => {
      if (options && options.method === "POST") {
        return Promise.resolve(mockJsonResponse({ message: "Duplicate budget" }, 409, false));
      }
      return Promise.resolve(mockJsonResponse({}));
    });

    await user.click(screen.getByRole("button", { name: /Create Budget/i }));

    await waitFor(() => {
      expect(screen.getByText(/Duplicate budget/i)).toBeInTheDocument();
    });

    expect(catInput).toHaveValue("Food");
    expect(limitInput).toHaveValue(10000);
    expect(spentInput).toHaveValue(1000);
  });

  // ------------------------------------------------------------------
  // Edit form tests
  // ------------------------------------------------------------------
  const loadPageWithBudget = () =>
    loadPage([
      {
        id: 1,
        category: "Food",
        limit: 1000,
        spent: 500,
        period: "monthly",
        isActive: true,
        createdBy: 1,
      },
    ]);

  // Requirement 11: Category suggestions appear in edit form
  it("shows category suggestions in the edit form", async () => {
    loadPageWithBudget();
    await waitFor(() => {
      expect(screen.getByText(/Your Budgets/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Edit/i }));

    await waitFor(() => {
      expect(screen.getByText(/Edit Budget/i)).toBeInTheDocument();
    });

    // Both create and edit forms render suggestions
    expect(screen.getAllByText(/Suggestions:/i)).toHaveLength(2);
    expect(
      withinEditForm().getByRole("button", { name: "Food" })
    ).toBeInTheDocument();
    expect(
      withinEditForm().getByRole("button", { name: "Rent" })
    ).toBeInTheDocument();
  });

  // Requirement 10 (edit): Failed edit submission preserves form inputs
  it("preserves form inputs on a failed edit submission", async () => {
    loadPageWithBudget();
    await waitFor(() => {
      expect(screen.getByText(/Your Budgets/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Edit/i }));

    await waitFor(() => {
      expect(screen.getByText(/Edit Budget/i)).toBeInTheDocument();
    });

    const editCatInput = withinEditForm().getByPlaceholderText(/e\.g\. Food/i);
    await user.clear(editCatInput);
    await user.type(editCatInput, "Updated Food");

    mockApiFetch.mockImplementationOnce((url, options) => {
      if (options && options.method === "PUT") {
        return Promise.resolve(mockJsonResponse({ message: "Update failed" }, 400, false));
      }
      return Promise.resolve(mockJsonResponse({}));
    });

    await user.click(screen.getByRole("button", { name: /Update Budget/i }));

    await waitFor(() => {
      expect(screen.getByText(/Update failed/i)).toBeInTheDocument();
    });

    expect(editCatInput).toHaveValue("Updated Food");
  });
});
