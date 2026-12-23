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

// Mock auth module (render the REAL BusinessFinancePage component, only its API layer is mocked)
vi.mock("../app/lib/auth", () => ({
  useAuth: vi.fn(),
  canCreate: vi.fn(),
  canModifyRecord: vi.fn(),
  canContributeToGoal: vi.fn(),
}));

import { useAuth, canCreate, canModifyRecord } from "../app/lib/auth";
import BusinessFinancePage from "../app/business-finance/page";

const mockUseAuth = useAuth;
const mockCanCreate = canCreate;
const mockCanModifyRecord = canModifyRecord;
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
};

const mockJsonResponse = (data, status = 200, ok = true) => ({
  ok,
  status,
  json: async () => data,
});

const API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/customers";

describe("BusinessFinancePage - Customers module (real component, mocked API)", () => {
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

  const loadPageWithCustomers = (customers = []) => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(mockJsonResponse({ customers }));
      }
      if (method === "POST" && url === API) {
        const posted = JSON.parse(options.body);
        return Promise.resolve(
          mockJsonResponse(
            { success: true, customer: { id: 99, ...posted } },
            201,
            true
          )
        );
      }
      if (method === "PUT" && url.match(/\/api\/customers\/\d+$/)) {
        return Promise.resolve(mockJsonResponse({ success: true }, 200, true));
      }
      if (method === "DELETE" && url.match(/\/api\/customers\/\d+$/)) {
        return Promise.resolve(mockJsonResponse({ success: true }, 200, true));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    return render(React.createElement(BusinessFinancePage));
  };

  const switchToCustomers = async () => {
    await user.click(screen.getByRole("button", { name: /Customers/i }));
  };

  const fillCreateForm = async (overrides = {}) => {
    const nameInput = screen.getByPlaceholderText(/e\.g\. Acme Corp/i);
    await user.clear(nameInput);
    if (overrides.name !== undefined && overrides.name !== "") {
      await user.type(nameInput, overrides.name);
    } else if (overrides.name === "") {
      // Leave the field empty after clearing
    } else {
      await user.type(nameInput, "Acme Corp");
    }

    const emailInput = screen.getByPlaceholderText(/e\.g\. contact@acme\.com/i);
    await user.clear(emailInput);
    if (overrides.email !== undefined && overrides.email !== "") {
      await user.type(emailInput, overrides.email);
    } else if (overrides.email === "") {
      // Leave the field empty after clearing
    } else {
      await user.type(emailInput, "contact@acme.com");
    }

    const phoneInput = screen.getByPlaceholderText(/e\.g\. 0712345678/i);
    await user.clear(phoneInput);
    if (overrides.phone !== undefined && overrides.phone !== "") {
      await user.type(phoneInput, overrides.phone);
    } else if (overrides.phone === "") {
      // Leave the field empty after clearing
    } else {
      await user.type(phoneInput, "0712345678");
    }

    const addressInput = screen.getByPlaceholderText(/e\.g\. Nairobi, Kenya/i);
    await user.clear(addressInput);
    if (overrides.address !== undefined && overrides.address !== "") {
      await user.type(addressInput, overrides.address);
    } else if (overrides.address === "") {
      // Leave the field empty after clearing
    } else {
      await user.type(addressInput, "Nairobi, Kenya");
    }
  };

  // Scope queries to the Edit Customer form section (create form is always present too)
  const withinEditForm = () => {
    const section = screen.getByText(/Edit Customer/i).closest("section");
    return within(section);
  };

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------
  it("renders the Customers section when the Customers module button is clicked", async () => {
    loadPageWithCustomers([]);
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Create Customer/i })).toBeInTheDocument();
    });
    expect(screen.getByText(/Your Customers/i)).toBeInTheDocument();
  });

  it("shows an empty state when there are no customers", async () => {
    loadPageWithCustomers([]);
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText(/No customers found/i)).toBeInTheDocument();
    });
  });

  it("displays real customer records from the backend", async () => {
    loadPageWithCustomers([
      {
        id: 1,
        name: "Acme Corp",
        email: "contact@acme.com",
        phone: "0712345678",
        address: "Nairobi, Kenya",
        isActive: true,
        workspaceId: "ws_1",
        createdBy: 1,
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
      },
    ]);
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    expect(screen.getByText(/contact@acme\.com/)).toBeInTheDocument();
    expect(screen.getByText(/0712345678/)).toBeInTheDocument();
    expect(screen.getByText("Nairobi, Kenya")).toBeInTheDocument();
    // Scope to the customer list to avoid matching the create form's checkbox label
    const customerList = screen.getByText("Your Customers").closest("section");
    expect(within(customerList).getByText(/Active/i)).toBeInTheDocument();
  });

  it("shows loading state while customers are being fetched", async () => {
    mockApiFetch.mockImplementation(() => {
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(mockJsonResponse({ customers: [] }));
        }, 50);
      });
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToCustomers();
    expect(screen.getByText(/Loading customers/i)).toBeInTheDocument();
  });

  // ------------------------------------------------------------------
  // Create customer
  // ------------------------------------------------------------------
  it("creates a customer via POST /api/customers", async () => {
    let postedBody = null;
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(mockJsonResponse({ customers: [] }));
      }
      if (method === "POST" && url === API) {
        postedBody = JSON.parse(options.body);
        return Promise.resolve(
          mockJsonResponse(
            { success: true, customer: { id: 1, ...postedBody } },
            201,
            true
          )
        );
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToCustomers();

    await fillCreateForm({ name: "Test Customer", email: "test@example.com" });
    await user.click(screen.getByRole("button", { name: /Create Customer/i }));

    await waitFor(() => {
      expect(screen.getByText(/Customer created successfully/i)).toBeInTheDocument();
    });
    expect(postedBody.name).toBe("Test Customer");
    expect(postedBody.email).toBe("test@example.com");
  });

  it("keeps the create form and customer list visible after successful creation", async () => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(mockJsonResponse({ customers: [] }));
      }
      if (method === "POST" && url === API) {
        const posted = JSON.parse(options.body);
        return Promise.resolve(
          mockJsonResponse(
            { success: true, customer: { id: 1, ...posted } },
            201,
            true
          )
        );
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToCustomers();

    await fillCreateForm({ name: "Regression Customer" });
    await user.click(screen.getByRole("button", { name: /Create Customer/i }));

    await waitFor(() => {
      expect(screen.getByText(/Customer created successfully/i)).toBeInTheDocument();
    });

    // The create form should still be visible after creation
    expect(
      screen.getByRole("button", { name: /Create Customer/i })
    ).toBeInTheDocument();

    // The customer list section should still be visible after creation
    expect(screen.getByText(/Your Customers/i)).toBeInTheDocument();
  });

  it("shows a validation error when customer name is empty on create", async () => {
    loadPageWithCustomers([]);
    await switchToCustomers();
    await fillCreateForm({ name: "" });
    await user.click(screen.getByRole("button", { name: /Create Customer/i }));

    await waitFor(() => {
      expect(screen.getByText(/Customer name is required/i)).toBeInTheDocument();
    });
  });

  // ------------------------------------------------------------------
  // Edit customer
  // ------------------------------------------------------------------
  it("edits a customer via PUT /api/customers/:id", async () => {
    let putBody = null;
    let putUrl = null;
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({
            customers: [
              {
                id: 1,
                name: "Old Name",
                email: "old@example.com",
                phone: null,
                address: null,
                isActive: true,
                workspaceId: "ws_1",
                createdBy: 1,
                createdAt: "2026-01-01",
                updatedAt: "2026-01-01",
              },
            ],
          })
        );
      }
      if (method === "PUT" && url.match(/\/api\/customers\/\d+$/)) {
        putUrl = url;
        putBody = JSON.parse(options.body);
        return Promise.resolve(mockJsonResponse({ success: true }, 200, true));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText("Old Name")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Edit/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Update Customer/i })).toBeInTheDocument();
    });

    const nameInput = withinEditForm().getByPlaceholderText(/e\.g\. Acme Corp/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Updated Name");

    await user.click(screen.getByRole("button", { name: /Update Customer/i }));

    // Verify the PUT was made with the updated name (success message may be
    // replaced by loading state from the subsequent fetchCustomers() call).
    await waitFor(() => {
      expect(putBody).not.toBeNull();
      expect(putUrl).toBe(`${API}/1`);
    });
    expect(putBody.name).toBe("Updated Name");
  });

  it("shows a validation error when customer name is empty on edit", async () => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({
            customers: [
              {
                id: 1,
                name: "Old Name",
                email: null,
                phone: null,
                address: null,
                isActive: true,
                workspaceId: "ws_1",
                createdBy: 1,
                createdAt: "2026-01-01",
                updatedAt: "2026-01-01",
              },
            ],
          })
        );
      }
      if (method === "PUT" && url.match(/\/api\/customers\/\d+$/)) {
        return Promise.resolve(
          mockJsonResponse({ message: "Customer name cannot be empty" }, 400, false)
        );
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText("Old Name")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Edit/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Update Customer/i })).toBeInTheDocument();
    });

    const nameInput = withinEditForm().getByPlaceholderText(/e\.g\. Acme Corp/i);
    await user.clear(nameInput);
    // Leave the field empty (do not type an empty string)

    await user.click(screen.getByRole("button", { name: /Update Customer/i }));

    await waitFor(() => {
      expect(screen.getByText(/Customer name is required/i)).toBeInTheDocument();
    });
  });

  // ------------------------------------------------------------------
  // Delete customer
  // ------------------------------------------------------------------
  it("deletes a customer via DELETE /api/customers/:id", async () => {
    let deleteUrl = null;
    const windowConfirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({
            customers: [
              {
                id: 1,
                name: "To Delete",
                email: null,
                phone: null,
                address: null,
                isActive: true,
                workspaceId: "ws_1",
                createdBy: 1,
                createdAt: "2026-01-01",
                updatedAt: "2026-01-01",
              },
            ],
          })
        );
      }
      if (method === "DELETE" && url.match(/\/api\/customers\/\d+$/)) {
        deleteUrl = url;
        return Promise.resolve(mockJsonResponse({ success: true }, 200, true));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText("To Delete")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Delete/i }));

    await waitFor(() => {
      expect(screen.getByText(/Customer deleted successfully/i)).toBeInTheDocument();
    });
    expect(deleteUrl).toBe(`${API}/1`);
    windowConfirm.mockRestore();
  });

  it("does not delete when user cancels the confirmation dialog", async () => {
    const windowConfirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({
            customers: [
              {
                id: 1,
                name: "To Delete",
                email: null,
                phone: null,
                address: null,
                isActive: true,
                workspaceId: "ws_1",
                createdBy: 1,
                createdAt: "2026-01-01",
                updatedAt: "2026-01-01",
              },
            ],
          })
        );
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText("To Delete")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Delete/i }));

    // Customer should still be present
    await waitFor(() => {
      expect(screen.getByText("To Delete")).toBeInTheDocument();
    });
    windowConfirm.mockRestore();
  });

  // ------------------------------------------------------------------
  // RBAC: Viewer cannot create
  // ------------------------------------------------------------------
  it("hides the create form for viewers", async () => {
    setupAuth({
      user: { ...mockUser, role: "viewer" },
    });
    mockCanCreate.mockReturnValue(false);
    loadPageWithCustomers([]);
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText(/No customers found/i)).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: /Create Customer/i })
    ).not.toBeInTheDocument();
  });

  // ------------------------------------------------------------------
  // RBAC: Viewer cannot edit or delete
  // ------------------------------------------------------------------
  it("hides Edit and Delete buttons for viewers", async () => {
    setupAuth({
      user: { ...mockUser, role: "viewer" },
    });
    mockCanModifyRecord.mockReturnValue(false);
    loadPageWithCustomers([
      {
        id: 1,
        name: "Viewer Customer",
        email: null,
        phone: null,
        address: null,
        isActive: true,
        workspaceId: "ws_1",
        createdBy: 1,
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
      },
    ]);
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText("Viewer Customer")).toBeInTheDocument();
    });
    expect(
      screen.queryByRole("button", { name: /Edit/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Delete/i })
    ).not.toBeInTheDocument();
  });

  // ------------------------------------------------------------------
  // Regression: React Hooks ordering must be stable across renders.
  // Rendering with authLoading=true first, then switching to authenticated,
  // must not throw a "change in the order of Hooks" error.
  // ------------------------------------------------------------------
  it("does not throw a Hooks ordering error when auth state changes", async () => {
    // Start in loading state: hooks after the conditional return must NOT run yet.
    mockUseAuth.mockReturnValue({
      isAuthenticated: false,
      loading: true,
      user: null,
      apiFetch: mockApiFetch,
    });
    mockCanCreate.mockReturnValue(true);
    mockCanModifyRecord.mockReturnValue(true);

    // Mock the API before switching to authenticated so fetchCustomers() can run.
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(mockJsonResponse({ customers: [] }));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });

    const { rerender } = render(React.createElement(BusinessFinancePage));

    // Should show the loading screen
    expect(screen.getByText(/Loading\.\.\./i)).toBeInTheDocument();

    // Switch to authenticated state — same hooks must now run in the same order.
    // If hooks are ordered incorrectly, React throws here.
    mockUseAuth.mockReturnValue({
      isAuthenticated: true,
      loading: false,
      user: mockUser,
      apiFetch: mockApiFetch,
    });
    rerender(React.createElement(BusinessFinancePage));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Customers/i })).toBeInTheDocument();
    });
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Create Customer/i })).toBeInTheDocument();
    });
  });

  // ------------------------------------------------------------------
  // Customer search
  // ------------------------------------------------------------------
  const seedSearchCustomers = () => [
    {
      id: 1,
      name: "Acme Corp",
      email: "contact@acme.com",
      phone: "0712345678",
      isActive: true,
      workspaceId: "ws_1",
      createdBy: 1,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
    {
      id: 2,
      name: "Globex Limited",
      email: "info@globex.com",
      phone: "0723456789",
      isActive: true,
      workspaceId: "ws_1",
      createdBy: 1,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
    {
      id: 3,
      name: "Soylent Corp",
      email: "hello@soylent.com",
      phone: "0734567890",
      isActive: true,
      workspaceId: "ws_1",
      createdBy: 1,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
  ];

  const loadPageWithSearchCustomers = (customers = seedSearchCustomers()) => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(mockJsonResponse({ customers }));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    return render(React.createElement(BusinessFinancePage));
  };

  const typeSearch = async (text) => {
    const input = screen.getByPlaceholderText(/Search by name, email or phone/i);
    await user.clear(input);
    await user.type(input, text);
  };

  it("searches customers by name", async () => {
    loadPageWithSearchCustomers();
    await switchToCustomers();
    await typeSearch("Acme");
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    expect(screen.queryByText("Globex Limited")).not.toBeInTheDocument();
    expect(screen.queryByText("Soylent Corp")).not.toBeInTheDocument();
  });

  it("searches customers by email", async () => {
    loadPageWithSearchCustomers();
    await switchToCustomers();
    await typeSearch("globex");
    await waitFor(() => {
      expect(screen.getByText("Globex Limited")).toBeInTheDocument();
    });
    expect(screen.queryByText("Acme Corp")).not.toBeInTheDocument();
    expect(screen.queryByText("Soylent Corp")).not.toBeInTheDocument();
  });

  it("searches customers by phone", async () => {
    loadPageWithSearchCustomers();
    await switchToCustomers();
    await typeSearch("0734567890");
    await waitFor(() => {
      expect(screen.getByText("Soylent Corp")).toBeInTheDocument();
    });
    expect(screen.queryByText("Acme Corp")).not.toBeInTheDocument();
    expect(screen.queryByText("Globex Limited")).not.toBeInTheDocument();
  });

  it("search is case-insensitive", async () => {
    loadPageWithSearchCustomers();
    await switchToCustomers();
    await typeSearch("ACME");
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    expect(screen.queryByText("Globex Limited")).not.toBeInTheDocument();
  });

  it("shows no matching results when search finds nothing", async () => {
    loadPageWithSearchCustomers();
    await switchToCustomers();
    await typeSearch("zzz");
    await waitFor(() => {
      expect(screen.getByText(/No matching results/i)).toBeInTheDocument();
    });
    expect(screen.queryByText("Acme Corp")).not.toBeInTheDocument();
  });

  it("clearing the search restores the full customer list", async () => {
    loadPageWithSearchCustomers();
    await switchToCustomers();
    await typeSearch("Acme");
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    const input = screen.getByPlaceholderText(/Search by name, email or phone/i);
    await user.clear(input);
    await waitFor(() => {
      expect(screen.getByText("Globex Limited")).toBeInTheDocument();
      expect(screen.getByText("Soylent Corp")).toBeInTheDocument();
    });
  });

  // ------------------------------------------------------------------
  // Customer detail view
  // ------------------------------------------------------------------
  const statementResponse = {
    success: true,
    customer: {
      id: 1,
      name: "Acme Corp",
      email: "contact@acme.com",
      phone: "0712345678",
      address: "Nairobi, Kenya",
      isActive: true,
      workspaceId: "ws_1",
      createdBy: 1,
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
    workspaceId: "ws_1",
    charges: [
      {
        id: 1,
        customerId: 1,
        workspaceId: "ws_1",
        amountMinor: 5000,
        currency: "KES",
        chargeDate: "2026-12-01T10:00:00.000Z",
        description: "Office supplies",
        reference: "INV-001",
        createdBy: 1,
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    ],
    payments: [
      {
        id: 1,
        customerId: 1,
        workspaceId: "ws_1",
        amountMinor: -2000,
        currency: "KES",
        paymentDate: "2026-12-05T10:00:00.000Z",
        description: "Partial payment",
        reference: "RCPT-001",
        createdBy: 1,
        createdAt: "2026-12-05T10:00:00.000Z",
        updatedAt: "2026-12-05T10:00:00.000Z",
      },
    ],
    history: [
      {
        type: "charge",
        id: 1,
        amountMinor: 5000,
        currency: "KES",
        date: "2026-12-01T10:00:00.000Z",
        description: "Office supplies",
        reference: "INV-001",
        runningBalance: 5000,
      },
      {
        type: "payment",
        id: 1,
        amountMinor: -2000,
        currency: "KES",
        date: "2026-12-05T10:00:00.000Z",
        description: "Partial payment",
        reference: "RCPT-001",
        runningBalance: 3000,
      },
    ],
    totals: {
      totalChargesByCurrency: { KES: 5000 },
      totalPaymentsByCurrency: { KES: 2000 },
      outstandingByCurrency: { KES: 3000 },
    },
    outstandingByCurrency: { KES: 3000 },
  };

  const loadPageWithStatement = (customers = [statementResponse.customer]) => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(mockJsonResponse({ customers }));
      }
      if (method === "GET" && url === `${API}/1/statement`) {
        return Promise.resolve(mockJsonResponse(statementResponse));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    return render(React.createElement(BusinessFinancePage));
  };

  const openCustomerDetails = async (customerName = "Acme Corp") => {
    await switchToCustomers();
    await waitFor(() => {
      expect(screen.getByText(customerName)).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /View Details/i }));
  };

  it("opens a customer detail view when View Details is clicked", async () => {
    loadPageWithStatement();
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    expect(screen.getByText(/Back to Customers/i)).toBeInTheDocument();
  });

  it("makes a GET request to the customer statement API", async () => {
    let statementUrl = null;
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({ customers: [statementResponse.customer] })
        );
      }
      if (method === "GET" && url === `${API}/1/statement`) {
        statementUrl = url;
        return Promise.resolve(mockJsonResponse(statementResponse));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    expect(statementUrl).toBe(`${API}/1/statement`);
  });

  it("displays customer information", async () => {
    loadPageWithStatement();
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    expect(screen.getByText(/contact@acme\.com/)).toBeInTheDocument();
    expect(screen.getByText(/0712345678/)).toBeInTheDocument();
    expect(screen.getByText(/Nairobi, Kenya/)).toBeInTheDocument();
    const detailSection = screen.getByText("Acme Corp").closest("section");
    expect(within(detailSection).getByText(/Active/i)).toBeInTheDocument();
  });

  it("displays account summary with currency-specific totals", async () => {
    loadPageWithStatement();
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText("Account Summary")).toBeInTheDocument();
    });
    const summary = screen.getByText("Account Summary").closest("section");
    expect(within(summary).getByText("KES")).toBeInTheDocument();
    expect(within(summary).getByText(/KSh 5,000/)).toBeInTheDocument();
    expect(within(summary).getByText(/KSh 2,000/)).toBeInTheDocument();
    expect(within(summary).getByText(/KSh 3,000/)).toBeInTheDocument();
  });

  it("displays charges and payments in account history", async () => {
    loadPageWithStatement();
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText("Account History")).toBeInTheDocument();
    });
    expect(screen.getByText(/Office supplies/i)).toBeInTheDocument();
    expect(screen.getByText(/Partial payment/i)).toBeInTheDocument();
    expect(screen.getByText("INV-001")).toBeInTheDocument();
    expect(screen.getByText("RCPT-001")).toBeInTheDocument();
  });

  it("distinguishes charges from payments with +/- signs", async () => {
    loadPageWithStatement();
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText("Account History")).toBeInTheDocument();
    });
    const chargeEntry = screen.getByText("INV-001").closest(".history-entry");
    expect(chargeEntry).toHaveTextContent("Charge");
    expect(chargeEntry).toHaveTextContent("KSh 5,000");
    const paymentEntry = screen.getByText("RCPT-001").closest(".history-entry");
    expect(paymentEntry).toHaveTextContent("Payment");
    expect(paymentEntry).toHaveTextContent("KSh 2,000");
  });

  it("shows empty history state when no transactions exist", async () => {
    const emptyStatement = {
      ...statementResponse,
      history: [],
      totals: {
        totalChargesByCurrency: {},
        totalPaymentsByCurrency: {},
        outstandingByCurrency: {},
      },
      outstandingByCurrency: {},
    };
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({ customers: [statementResponse.customer] })
        );
      }
      if (method === "GET" && url === `${API}/1/statement`) {
        return Promise.resolve(mockJsonResponse(emptyStatement));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText(/No transaction history/i)).toBeInTheDocument();
    });
  });

  it("shows loading state while statement is being fetched", async () => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({ customers: [statementResponse.customer] })
        );
      }
      if (method === "GET" && url === `${API}/1/statement`) {
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(mockJsonResponse(statementResponse));
          }, 50);
        });
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToCustomers();
    await user.click(screen.getByRole("button", { name: /View Details/i }));
    expect(screen.getByText(/Loading statement/i)).toBeInTheDocument();
  });

  it("shows error state when statement fetch fails", async () => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({ customers: [statementResponse.customer] })
        );
      }
      if (method === "GET" && url === `${API}/1/statement`) {
        return Promise.resolve(
          mockJsonResponse({ error: "Server error" }, 500, false)
        );
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText(/Unable to load statement/i)).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
  });

  it("retries statement fetch when Retry is clicked", async () => {
    let callCount = 0;
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === API) {
        return Promise.resolve(
          mockJsonResponse({ customers: [statementResponse.customer] })
        );
      }
      if (method === "GET" && url === `${API}/1/statement`) {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockJsonResponse({ error: "Server error" }, 500, false)
          );
        }
        return Promise.resolve(mockJsonResponse(statementResponse));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText(/Unable to load statement/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Unable to load statement/i)).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText("Account Summary")).toBeInTheDocument();
    });
    expect(callCount).toBe(2);
  });

  it("returns to customer list when Back to Customers is clicked", async () => {
    loadPageWithStatement();
    await openCustomerDetails();
    await waitFor(() => {
      expect(screen.getByText("Account Summary")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Back to Customers/i }));
    await waitFor(() => {
      expect(screen.getByText("Your Customers")).toBeInTheDocument();
    });
    expect(screen.queryByText("Account Summary")).not.toBeInTheDocument();
  });

  it("preserves search when returning to customer list", async () => {
    loadPageWithStatement();
    await switchToCustomers();
    const input = screen.getByPlaceholderText(/Search by name, email or phone/i);
    await user.clear(input);
    await user.type(input, "Acme");
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /View Details/i }));
    await waitFor(() => {
      expect(screen.getByText("Account Summary")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Back to Customers/i }));
    await waitFor(() => {
      expect(screen.getByText("Your Customers")).toBeInTheDocument();
    });
    expect(screen.getByText("Acme Corp")).toBeInTheDocument();
  });

  // ------------------------------------------------------------------
  // Receivables overview
  // ------------------------------------------------------------------
  const receivablesResponse = {
    success: true,
    workspaceId: "ws_1",
    customers: [
      {
        customerId: 1,
        customerName: "Acme Corp",
        totalChargesByCurrency: { KES: 5000 },
        totalPaymentsByCurrency: { KES: 2000 },
        outstandingByCurrency: { KES: 3000 },
        aging: {
          current: { KES: 1000 },
          "1-30": { KES: 2000 },
          "31-60": {},
          "61-90": {},
          "over 90": {},
        },
      },
      {
        customerId: 2,
        customerName: "Globex Limited",
        totalChargesByCurrency: { KES: 4000 },
        totalPaymentsByCurrency: { KES: 4000 },
        outstandingByCurrency: { KES: 0 },
        aging: {
          current: {},
          "1-30": {},
          "31-60": {},
          "61-90": {},
          "over 90": {},
        },
      },
    ],
    summary: {
      customersWithOutstanding: 1,
      totalOutstandingByCurrency: { KES: 3000 },
    },
  };

  const loadPageWithReceivables = (data = receivablesResponse) => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === "/api/receivables") {
        return Promise.resolve(mockJsonResponse(data));
      }
      if (method === "GET" && url.match(/\/api\/customers\/\d+\/statement$/)) {
        return Promise.resolve(
          mockJsonResponse({
            success: true,
            customer: { id: 1, name: "Acme Corp" },
            workspaceId: "ws_1",
            charges: [],
            payments: [],
            history: [],
            totals: {
              totalChargesByCurrency: {},
              totalPaymentsByCurrency: {},
              outstandingByCurrency: {},
            },
            outstandingByCurrency: {},
          })
        );
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    return render(React.createElement(BusinessFinancePage));
  };

  const switchToReceivables = async () => {
    await user.click(screen.getByRole("button", { name: /Receivables/i }));
  };

  it("makes a GET request to /api/receivables", async () => {
    let receivablesUrl = null;
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === "/api/receivables") {
        receivablesUrl = url;
        return Promise.resolve(mockJsonResponse(receivablesResponse));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText("Receivables Overview")).toBeInTheDocument();
    });
    expect(receivablesUrl).toBe("/api/receivables");
  });

  it("displays outstanding totals by currency", async () => {
    loadPageWithReceivables();
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText("Receivables Overview")).toBeInTheDocument();
    });
    expect(screen.getByText("Customers with Outstanding")).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
    const summary = screen.getByText("Receivables Overview").closest("section");
    expect(within(summary).getByText(/KSh 3,000/)).toBeInTheDocument();
  });

  it("displays customer balances with charges, payments, and outstanding", async () => {
    loadPageWithReceivables();
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText("Customer Balances")).toBeInTheDocument();
    });
    expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    expect(screen.getByText("Globex Limited")).toBeInTheDocument();
    const acmeRow = screen.getByText("Acme Corp").closest("tr");
    expect(acmeRow.children[1]).toHaveTextContent(/KSh 5,000/); // Total Charges
    expect(acmeRow.children[2]).toHaveTextContent(/KSh 2,000/); // Total Payments
    expect(acmeRow.children[3]).toHaveTextContent(/KSh 3,000/); // Outstanding
  });

  it("displays aging buckets by currency", async () => {
    loadPageWithReceivables();
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText("Customer Balances")).toBeInTheDocument();
    });
    const acmeRow = screen.getByText("Acme Corp").closest("tr");
    expect(acmeRow).toHaveTextContent(/current/);
    expect(acmeRow).toHaveTextContent(/1-30/);
    expect(acmeRow).toHaveTextContent(/KSh 1,000/);
    expect(acmeRow).toHaveTextContent(/KSh 2,000/);
  });

  it("opens customer details from receivables list", async () => {
    loadPageWithReceivables();
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /View Details/i }));
    await waitFor(() => {
      expect(screen.getByText("Account Summary")).toBeInTheDocument();
    });
    expect(screen.getByText(/Email:/i)).toBeInTheDocument();
  });

  it("shows empty workspace when no customers exist", async () => {
    const emptyData = {
      ...receivablesResponse,
      customers: [],
      summary: { customersWithOutstanding: 0, totalOutstandingByCurrency: {} },
    };
    loadPageWithReceivables(emptyData);
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText(/No customers found in this workspace/i)).toBeInTheDocument();
    });
  });

  it("shows no outstanding balances when all customers are settled", async () => {
    const settledData = {
      success: true,
      workspaceId: "ws_1",
      customers: [
        {
          customerId: 1,
          customerName: "Acme Corp",
          totalChargesByCurrency: { KES: 5000 },
          totalPaymentsByCurrency: { KES: 5000 },
          outstandingByCurrency: { KES: 0 },
          aging: {
            current: {},
            "1-30": {},
            "31-60": {},
            "61-90": {},
            "over 90": {},
          },
        },
      ],
      summary: { customersWithOutstanding: 0, totalOutstandingByCurrency: {} },
    };
    loadPageWithReceivables(settledData);
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText(/No outstanding receivables/i)).toBeInTheDocument();
    });
  });

  it("shows loading state while receivables are being fetched", async () => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === "/api/receivables") {
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve(mockJsonResponse(receivablesResponse));
          }, 50);
        });
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToReceivables();
    expect(screen.getByText(/Loading receivables/i)).toBeInTheDocument();
  });

  it("shows error state with retry when receivables fetch fails", async () => {
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === "/api/receivables") {
        return Promise.resolve(
          mockJsonResponse({ error: "Server error" }, 500, false)
        );
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText(/Unable to load receivables/i)).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /Retry/i })).toBeInTheDocument();
  });

  it("retries receivables fetch when Retry is clicked", async () => {
    let callCount = 0;
    mockApiFetch.mockImplementation((url, options = {}) => {
      const method = options.method || "GET";
      if (method === "GET" && url === "/api/receivables") {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve(
            mockJsonResponse({ error: "Server error" }, 500, false)
          );
        }
        return Promise.resolve(mockJsonResponse(receivablesResponse));
      }
      return Promise.resolve(mockJsonResponse({ error: "Unknown" }, 404, false));
    });
    setupAuth();
    render(React.createElement(BusinessFinancePage));
    await switchToReceivables();
    await waitFor(() => {
      expect(screen.getByText(/Unable to load receivables/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /Retry/i }));
    await waitFor(() => {
      expect(screen.getByText("Receivables Overview")).toBeInTheDocument();
    });
    expect(callCount).toBe(2);
  });

  // ------------------------------------------------------------------
  // Receivables mobile cards (< 600px)
  // ------------------------------------------------------------------
  describe("Receivables mobile cards (< 600px)", () => {
    const setInnerWidth = (width) => {
      Object.defineProperty(window, "innerWidth", {
        writable: true,
        configurable: true,
        value: width,
      });
    };

    beforeEach(() => {
      setInnerWidth(375);
    });

    afterEach(() => {
      setInnerWidth(0);
    });

    it("renders receivables cards instead of table on mobile", async () => {
      loadPageWithReceivables();
      await switchToReceivables();
      await waitFor(() => {
        expect(screen.getByText("Customer Balances")).toBeInTheDocument();
      });
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
    });

    it("displays customer name on mobile card", async () => {
      loadPageWithReceivables();
      await switchToReceivables();
      await waitFor(() => {
        expect(screen.getByText("Customer Balances")).toBeInTheDocument();
      });
      expect(screen.getByText("Acme Corp")).toBeInTheDocument();
      expect(screen.getByText("Globex Limited")).toBeInTheDocument();
    });

    it("displays all financial fields on mobile cards", async () => {
      loadPageWithReceivables();
      await switchToReceivables();
      await waitFor(() => {
        expect(screen.getByText("Customer Balances")).toBeInTheDocument();
      });
      // Scope to the Acme Corp card to avoid duplicate labels across cards
      const acmeCard = screen
        .getAllByText("Acme Corp")[0]
        .closest(".receivable-card");
      expect(within(acmeCard).getByText(/Total Charges:/i)).toBeInTheDocument();
      expect(
        within(acmeCard).getByText(/Total Payments:/i)
      ).toBeInTheDocument();
      expect(within(acmeCard).getByText(/Outstanding:/i)).toBeInTheDocument();
    });

    it("displays all aging buckets on mobile cards", async () => {
      loadPageWithReceivables();
      await switchToReceivables();
      await waitFor(() => {
        expect(screen.getByText("Customer Balances")).toBeInTheDocument();
      });
      const acmeCard = screen
        .getAllByText("Acme Corp")[0]
        .closest(".receivable-card");
      expect(within(acmeCard).getByText(/Aging:/i)).toBeInTheDocument();
      expect(within(acmeCard).getByText(/Current:/i)).toBeInTheDocument();
      expect(within(acmeCard).getByText(/1-30 days:/i)).toBeInTheDocument();
      expect(within(acmeCard).getByText(/31-60 days:/i)).toBeInTheDocument();
      expect(within(acmeCard).getByText(/61-90 days:/i)).toBeInTheDocument();
      expect(
        within(acmeCard).getByText(/Over 90 days:/i)
      ).toBeInTheDocument();
    });

    it("keeps multiple currencies separate on mobile cards", async () => {
      const multiCurrencyData = {
        ...receivablesResponse,
        customers: [
          {
            customerId: 1,
            customerName: "Acme Corp",
            totalChargesByCurrency: { KES: 5000, USD: 100 },
            totalPaymentsByCurrency: { KES: 2000, USD: 50 },
            outstandingByCurrency: { KES: 3000, USD: 50 },
            aging: {
              current: { KES: 1000, USD: 10 },
              "1-30": { KES: 2000, USD: 20 },
              "31-60": {},
              "61-90": {},
              "over 90": {},
            },
          },
        ],
        summary: {
          customersWithOutstanding: 1,
          totalOutstandingByCurrency: { KES: 3000, USD: 50 },
        },
      };
      loadPageWithReceivables(multiCurrencyData);
      await switchToReceivables();
      await waitFor(() => {
        expect(screen.getByText("Customer Balances")).toBeInTheDocument();
      });
      // KES and USD appear as separate labels, not summed
      expect(screen.getAllByText("KES").length).toBeGreaterThan(0);
      expect(screen.getAllByText("USD").length).toBeGreaterThan(0);
      // Each currency amount shown individually (not summed: not KSh 5,100)
      expect(screen.getByText(/KSh 5,000/)).toBeInTheDocument();
      expect(screen.getByText(/USD 100/)).toBeInTheDocument();
    });

    it("opens customer detail from mobile card", async () => {
      loadPageWithReceivables();
      await switchToReceivables();
      await waitFor(() => {
        expect(screen.getByText("Acme Corp")).toBeInTheDocument();
      });
      await user.click(screen.getByRole("button", { name: "Acme Corp" }));
      await waitFor(() => {
        expect(screen.getByText("Account Summary")).toBeInTheDocument();
      });
      expect(screen.getByText(/Email:/i)).toBeInTheDocument();
    });

    it("desktop table remains available at 600px and above", async () => {
      setInnerWidth(768);
      loadPageWithReceivables();
      await switchToReceivables();
      await waitFor(() => {
        expect(screen.getByText("Customer Balances")).toBeInTheDocument();
      });
      expect(screen.getByRole("table")).toBeInTheDocument();
      expect(screen.queryAllByText("Acme Corp").length).toBeGreaterThan(0);
      setInnerWidth(0);
    });
  });
});
