"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import {
  useAuth,
  canCreate,
  canModifyRecord,
} from "../lib/auth";
import { LogoutButton } from "../components/LogoutButton";

const API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/customers";

export default function BusinessFinancePage() {
  const {
    isAuthenticated,
    loading: authLoading,
    apiFetch,
    user,
  } = useAuth();
  const [activeSection, setActiveSection] = useState("overview");
  const router = useRouter();

  // ------------------------------------------------------------------
  // Customers module state
  // ------------------------------------------------------------------
  const [customers, setCustomers] = useState([]);
  const [customersLoading, setCustomersLoading] = useState(true);
  const [customersError, setCustomersError] = useState("");
  const [customersSuccess, setCustomersSuccess] = useState("");

  // ------------------------------------------------------------------
  // Customers: search
  // ------------------------------------------------------------------
  const [searchQuery, setSearchQuery] = useState("");

  // ------------------------------------------------------------------
  // Customers: filtered list (case-insensitive search by name, email, phone)
  // ------------------------------------------------------------------
  const filteredCustomers = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return customers;
    return customers.filter((customer) => {
      const name = (customer.name || "").toLowerCase();
      const email = (customer.email || "").toLowerCase();
      const phone = (customer.phone || "").toLowerCase();
      return name.includes(query) || email.includes(query) || phone.includes(query);
    });
  }, [customers, searchQuery]);

  const [createForm, setCreateForm] = useState({
    name: "",
    email: "",
    phone: "",
    address: "",
    isActive: true,
  });
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({
    name: "",
    email: "",
    phone: "",
    address: "",
    isActive: true,
  });
  const [editing, setEditing] = useState(false);

  // ------------------------------------------------------------------
  // Customers: detail view
  // ------------------------------------------------------------------
  const [viewingCustomerId, setViewingCustomerId] = useState(null);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [statement, setStatement] = useState(null);
  const [statementLoading, setStatementLoading] = useState(false);
  const [statementError, setStatementError] = useState("");

  // ------------------------------------------------------------------
  // Receivables overview state
  // ------------------------------------------------------------------
  const [receivables, setReceivables] = useState([]);
  const [receivablesSummary, setReceivablesSummary] = useState(null);
  const [receivablesLoading, setReceivablesLoading] = useState(false);
  const [receivablesError, setReceivablesError] = useState("");
  const [receivablesSuccess, setReceivablesSuccess] = useState("");

  // ------------------------------------------------------------------
  // Auth redirect (must run before any conditional return)
  // ------------------------------------------------------------------
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      router.push("/login");
    }
  }, [authLoading, isAuthenticated, router]);

  // ------------------------------------------------------------------
  // Customers: fetch callback (must be declared before conditional returns
  // so hook order is stable across renders)
  // ------------------------------------------------------------------
  const fetchCustomers = useCallback(async () => {
    try {
      setCustomersLoading(true);
      setCustomersError("");
      const res = await apiFetch(API, { cache: "no-store" });
      if (!res.ok) throw new Error("Unable to load customers");
      const data = await res.json();
      setCustomers(Array.isArray(data.customers) ? data.customers : []);
    } catch (err) {
      setCustomersError(err.message || "Failed to load customers");
      setCustomers([]);
    } finally {
      setCustomersLoading(false);
    }
  }, [apiFetch]);

  // ------------------------------------------------------------------
  // Customers: fetch statement
  // ------------------------------------------------------------------
  const fetchStatement = useCallback(async (customerId) => {
    try {
      setStatementLoading(true);
      setStatementError("");
      const res = await apiFetch(`${API}/${customerId}/statement`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Unable to load statement");
      const data = await res.json();
      setStatement(data);
    } catch (err) {
      setStatementError(err.message || "Failed to load statement");
      setStatement(null);
    } finally {
      setStatementLoading(false);
    }
  }, [apiFetch]);

  // ------------------------------------------------------------------
  // Receivables: fetch overview
  // ------------------------------------------------------------------
  const fetchReceivables = useCallback(async () => {
    try {
      setReceivablesLoading(true);
      setReceivablesError("");
      setReceivablesSuccess("");
      const res = await apiFetch("/api/receivables", { cache: "no-store" });
      if (!res.ok) throw new Error("Unable to load receivables");
      const data = await res.json();
      if (!data.success) throw new Error(data.message || "Unable to load receivables");
      setReceivables(Array.isArray(data.customers) ? data.customers : []);
      setReceivablesSummary(data.summary || null);
      setReceivablesSuccess("Receivables loaded.");
    } catch (err) {
      setReceivablesError(err.message || "Failed to load receivables");
      setReceivables([]);
      setReceivablesSummary(null);
    } finally {
      setReceivablesLoading(false);
    }
  }, [apiFetch]);

  // ------------------------------------------------------------------
  // Customers: refetch whenever the Customers section becomes active
  // ------------------------------------------------------------------
  useEffect(() => {
    if (activeSection === "customers") {
      fetchCustomers();
    }
  }, [fetchCustomers, activeSection]);

  // ------------------------------------------------------------------
  // Receivables: refetch whenever the Receivables section becomes active
  // ------------------------------------------------------------------
  useEffect(() => {
    if (activeSection === "receivables") {
      fetchReceivables();
    }
  }, [fetchReceivables, activeSection]);

  // ------------------------------------------------------------------
  // Mobile view detection for receivables cards (< 600px)
  // ------------------------------------------------------------------
  const [isMobileView, setIsMobileView] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    // jsdom sets innerWidth to 0 by default; only update for real viewports
    const width = window.innerWidth;
    if (width > 0) {
      setIsMobileView(width < 600);
    }
  }, []);

  // ------------------------------------------------------------------
  // Conditional returns (after ALL hooks so hook order is stable)
  // ------------------------------------------------------------------
  if (authLoading) {
    return <main className="business-finance-page"><p>Loading...</p></main>;
  }
  if (!isAuthenticated) {
    return null;
  }

  const sections = [
    { key: "overview", label: "Overview", icon: "📊" },
    { key: "sales", label: "Sales", icon: "💰" },
    { key: "customers", label: "Customers", icon: "👥" },
    { key: "receivables", label: "Receivables", icon: "📄" },
    { key: "suppliers", label: "Suppliers", icon: "🏭" },
    { key: "payments", label: "Payments", icon: "💳" },
    { key: "invoices", label: "Invoices", icon: "🧾" },
  ];

  const currentSection = sections.find((s) => s.key === activeSection);

  // ------------------------------------------------------------------
  // Customers: create
  // ------------------------------------------------------------------
  async function handleCreateSubmit(e) {
    e.preventDefault();
    setCustomersError("");
    setCustomersSuccess("");

    if (!createForm.name || !createForm.name.trim()) {
      setCustomersError("Customer name is required.");
      return;
    }

    try {
      setCreating(true);
      const res = await apiFetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createForm.name.trim(),
          email: createForm.email.trim() || null,
          phone: createForm.phone.trim() || null,
          address: createForm.address.trim() || null,
          isActive: createForm.isActive,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to create customer");

      setCreateForm({
        name: "",
        email: "",
        phone: "",
        address: "",
        isActive: true,
      });
      setCustomersSuccess("Customer created successfully.");
      fetchCustomers();
    } catch (err) {
      setCustomersError(err.message);
    } finally {
      setCreating(false);
    }
  }

  // ------------------------------------------------------------------
  // Customers: delete
  // ------------------------------------------------------------------
  async function handleDelete(id) {
    if (!window.confirm("Delete this customer?")) return;
    try {
      const res = await apiFetch(`${API}/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Could not delete customer");
      setCustomersSuccess("Customer deleted successfully.");
      fetchCustomers();
    } catch (err) {
      setCustomersError(err.message);
    }
  }

  // ------------------------------------------------------------------
  // Customers: edit open / close
  // ------------------------------------------------------------------
  function openEdit(customer) {
    setEditingId(customer.id);
    setEditForm({
      name: customer.name,
      email: customer.email || "",
      phone: customer.phone || "",
      address: customer.address || "",
      isActive: customer.isActive !== undefined ? customer.isActive : true,
    });
    setCustomersError("");
    setCustomersSuccess("");
  }

  function closeEdit() {
    setEditingId(null);
    setEditForm({
      name: "",
      email: "",
      phone: "",
      address: "",
      isActive: true,
    });
    setCustomersError("");
    setCustomersSuccess("");
  }

  // ------------------------------------------------------------------
  // Customers: update
  // ------------------------------------------------------------------
  async function handleEditSubmit(e) {
    e.preventDefault();
    setCustomersError("");
    setCustomersSuccess("");

    if (!editingId) return;
    if (!editForm.name || !editForm.name.trim()) {
      setCustomersError("Customer name is required.");
      return;
    }

    try {
      setEditing(true);
      const res = await apiFetch(`${API}/${editingId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editForm.name.trim(),
          email: editForm.email.trim() || null,
          phone: editForm.phone.trim() || null,
          address: editForm.address.trim() || null,
          isActive: editForm.isActive,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.message || "Failed to update customer");

      setCustomersSuccess("Customer updated successfully.");
      closeEdit();
      fetchCustomers();
    } catch (err) {
      setCustomersError(err.message);
    } finally {
      setEditing(false);
    }
  }

  // ------------------------------------------------------------------
  // Customers: detail view open / close
  // ------------------------------------------------------------------
  function openDetail(customer) {
    setSelectedCustomer(customer);
    setViewingCustomerId(customer.id);
    setStatement(null);
    setStatementError("");
    setStatementLoading(true);
    fetchStatement(customer.id);
  }

  function closeDetail() {
    setViewingCustomerId(null);
    setSelectedCustomer(null);
    setStatement(null);
    setStatementError("");
    setStatementLoading(false);
  }

  // ------------------------------------------------------------------
  // Customers: amount formatter (amountMinor is whole shillings, no /100)
  // ------------------------------------------------------------------
  const formatAmount = (amount, currency = "KES") => {
    const sign = amount < 0 ? "-" : "";
    const abs = Math.abs(amount);
    const formatted = abs.toLocaleString(undefined, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    });
    const prefix = currency === "KES" ? "KSh " : currency + " ";
    return `${sign}${prefix}${formatted}`;
  };

  // ------------------------------------------------------------------
  // Receivables: open customer detail from receivables list
  // ------------------------------------------------------------------
  function openDetailFromReceivables(customer) {
    const customerRecord = {
      id: customer.customerId,
      name: customer.customerName,
      email: null,
      phone: null,
      address: null,
      isActive: true,
      workspaceId: user?.workspaceId,
      createdBy: user?.userId,
    };
    setSelectedCustomer(customerRecord);
    setViewingCustomerId(customer.customerId);
    setStatement(null);
    setStatementError("");
    setStatementLoading(true);
    fetchStatement(customer.customerId);
  }

  // ------------------------------------------------------------------
  // Receivables: count customers with any outstanding balance
  // ------------------------------------------------------------------
  function currenciesWithOutstanding(customerList) {
    return customerList.filter((c) =>
      Object.values(c.outstandingByCurrency || {}).some((v) => v > 0)
    ).length;
  }

  return (
    <main className="business-finance-page">
      <aside className="sidebar">
        <h2 className="logo">Pesa<span>Track</span></h2>
        <p className="menu-label">MAIN MENU</p>
        <nav>
          <a href="/">Dashboard</a>
          <a href="/transactions">Transactions</a>
          <a href="/budgets">Budgets</a>
          <a href="/savings-goals">Savings Goals</a>
          <a href="/analytics">Analytics</a>
          <a className="active" href="/business-finance">
            Business Finance
          </a>
        </nav>
        <div className="sidebar-bottom">
          <a href="#">Settings</a>
          <a href="#">Help & Support</a>
          <LogoutButton />
        </div>
      </aside>

      <section className="content">
        <header className="topbar">
          <div>
            <h1>Business Finance</h1>
            <p>Manage your business income, expenses, customers, and suppliers.</p>
          </div>
          <div className="profile">C</div>
        </header>

        {/* Data availability notice */}
        <section className="business-info">
          <div className="info-card">
            <p className="info-label">Business finance data</p>
            <p className="info-value">
              {activeSection === "customers" ? "Connected" : "Not yet connected"}
            </p>
            <span className="info-note">
              {activeSection === "customers"
                ? "Customer data is loaded from the backend. Other modules use placeholders."
                : "Backend integration required for live figures. All values below are placeholders."}
            </span>
          </div>
        </section>

        {/* Overview statistics (placeholders) */}
        <section className="stats">
          <div className="stat-card">
            <p>Total Sales</p>
            <h2 className="income">— KSh</h2>
            <span>No sales data available</span>
          </div>
          <div className="stat-card">
            <p>Business Expenses</p>
            <h2 className="expense">— KSh</h2>
            <span>No expense data available</span>
          </div>
          <div className="stat-card">
            <p>Net Profit</p>
            <h2>— KSh</h2>
            <span>Sales minus expenses</span>
          </div>
          <div className="stat-card">
            <p>Outstanding Receivables</p>
            <h2 className="income">— KSh</h2>
            <span>Customer debts</span>
          </div>
          <div className="stat-card">
            <p>Outstanding Payables</p>
            <h2 className="expense">— KSh</h2>
            <span>Supplier debts</span>
          </div>
          <div className="stat-card">
            <p>Cash Flow</p>
            <h2>— KSh</h2>
            <span>Money in minus money out</span>
          </div>
        </section>

        {/* Business module navigation */}
        <section className="business-sections">
          <div className="section-heading">
            <h2>Business Modules</h2>
            <p>Select a module to manage that area of your business.</p>
          </div>
          <div className="section-grid">
            {sections.map((section) => (
              <button
                key={section.key}
                onClick={() => setActiveSection(section.key)}
                className={`section-card ${activeSection === section.key ? "active" : ""}`}
              >
                <span className="section-icon">{section.icon}</span>
                <span className="section-label">{section.label}</span>
              </button>
            ))}
          </div>
        </section>

        {/* Overview detail view */}
        {activeSection === "overview" && (
          <section className="overview-detail">
            <div className="detail-card">
              <h2>Business Overview</h2>
              <p>
                Business finance tracking is not yet connected to a backend.
                All financial figures are placeholders until business routes
                and data storage are implemented.
              </p>
              <ul className="feature-list">
                <li>Total Sales — awaiting sales data</li>
                <li>Business Expenses — awaiting expense data</li>
                <li>Net Profit — calculated from sales and expenses</li>
                <li>Outstanding Receivables — awaiting customer debt data</li>
                <li>Outstanding Payables — awaiting supplier debt data</li>
                <li>Cash Flow — calculated from money movement</li>
              </ul>
            </div>
          </section>
        )}

        {/* Customers module */}
        {activeSection === "customers" && (
          <section className="customers-section">
            {customersLoading ? (
              <p>Loading customers...</p>
            ) : (
              <>
                {customersError && (
                  <p className="error-message">{customersError}</p>
                )}
                {customersSuccess && (
                  <p className="success-message">{customersSuccess}</p>
                )}
                {canCreate(user) && (
                  <section className="customer-form-section">
                    <h2>Create Customer</h2>
                    <form onSubmit={handleCreateSubmit}>
                      <div className="form-grid">
                        <div className="form-field">
                          <label>Customer name</label>
                          <input
                            placeholder="e.g. Acme Corp"
                            value={createForm.name}
                            onChange={(e) =>
                              setCreateForm({
                                ...createForm,
                                name: e.target.value,
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>Email</label>
                          <input
                            type="email"
                            placeholder="e.g. contact@acme.com"
                            value={createForm.email}
                            onChange={(e) =>
                              setCreateForm({
                                ...createForm,
                                email: e.target.value,
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>Phone</label>
                          <input
                            type="tel"
                            placeholder="e.g. 0712345678"
                            value={createForm.phone}
                            onChange={(e) =>
                              setCreateForm({
                                ...createForm,
                                phone: e.target.value,
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>Address</label>
                          <input
                            placeholder="e.g. Nairobi, Kenya"
                            value={createForm.address}
                            onChange={(e) =>
                              setCreateForm({
                                ...createForm,
                                address: e.target.value,
                              })
                            }
                          />
                        </div>
                        <div className="form-field full-width">
                          <label>
                            <input
                              type="checkbox"
                              checked={createForm.isActive === true}
                              onChange={(e) =>
                                setCreateForm({
                                  ...createForm,
                                  isActive: e.target.checked,
                                })
                              }
                            />
                            Active customer
                          </label>
                        </div>
                      </div>
                      <div className="form-actions">
                        <button
                          type="submit"
                          disabled={creating}
                          className="btn-primary"
                        >
                          {creating ? "Creating..." : "Create Customer"}
                        </button>
                      </div>
                    </form>
                  </section>
                )}

                {!viewingCustomerId && (
                  <section className="customer-list">
                    <h2>Your Customers</h2>
                    <div className="customer-search">
                      <label htmlFor="customer-search-input">Search customers</label>
                      <input
                        id="customer-search-input"
                        placeholder="Search by name, email or phone"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                      />
                      {searchQuery.trim() && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          className="btn-secondary"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {filteredCustomers.length === 0 ? (
                      customers.length === 0 ? (
                        <div className="empty-state">
                          <p>No customers found.</p>
                          {canCreate(user) && (
                            <p>Create your first customer above.</p>
                          )}
                        </div>
                      ) : (
                        <div className="empty-state">
                          <p>No matching results.</p>
                          <p>
                            Try a different search or clear the search field.
                          </p>
                        </div>
                      )
                    ) : (
                      filteredCustomers.map((customer) => (
                        <div
                          key={customer.id}
                          className="customer-item"
                        >
                          <div className="customer-item-heading">
                            <h3>{customer.name}</h3>
                            {canModifyRecord(user, customer) && (
                              <button
                                type="button"
                                onClick={() => openEdit(customer)}
                                className="btn-secondary"
                              >
                                Edit
                              </button>
                            )}
                            {canModifyRecord(user, customer) && (
                              <button
                                type="button"
                                onClick={() => handleDelete(customer.id)}
                                className="btn-danger"
                              >
                                Delete
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openDetail(customer)}
                              className="btn-secondary"
                            >
                              View Details
                            </button>
                          </div>
                          {customer.email && (
                            <p>
                              {customer.email}
                              {customer.phone && ` · ${customer.phone}`}
                            </p>
                          )}
                          {!customer.email && customer.phone && (
                            <p>{customer.phone}</p>
                          )}
                          {customer.address && <p>{customer.address}</p>}
                          <p>
                            <span
                              className={`customer-status ${
                                customer.isActive !== false ? "active" : "inactive"
                              }`}
                            >
                              {customer.isActive !== false ? "Active" : "Inactive"}
                            </span>
                          </p>
                        </div>
                      ))
                    )}
                  </section>
                )}

                {editingId && (
                  <section className="customer-form-section">
                    <h2>Edit Customer</h2>
                    <form onSubmit={handleEditSubmit}>
                      <div className="form-grid">
                        <div className="form-field">
                          <label>Customer name</label>
                          <input
                            placeholder="e.g. Acme Corp"
                            value={editForm.name}
                            onChange={(e) =>
                              setEditForm({
                                ...editForm,
                                name: e.target.value,
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>Email</label>
                          <input
                            type="email"
                            placeholder="e.g. contact@acme.com"
                            value={editForm.email}
                            onChange={(e) =>
                              setEditForm({
                                ...editForm,
                                email: e.target.value,
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>Phone</label>
                          <input
                            type="tel"
                            placeholder="e.g. 0712345678"
                            value={editForm.phone}
                            onChange={(e) =>
                              setEditForm({
                                ...editForm,
                                phone: e.target.value,
                              })
                            }
                          />
                        </div>
                        <div className="form-field">
                          <label>Address</label>
                          <input
                            placeholder="e.g. Nairobi, Kenya"
                            value={editForm.address}
                            onChange={(e) =>
                              setEditForm({
                                ...editForm,
                                address: e.target.value,
                              })
                            }
                          />
                        </div>
                        <div className="form-field full-width">
                          <label>
                            <input
                              type="checkbox"
                              checked={editForm.isActive === true}
                              onChange={(e) =>
                                setEditForm({
                                  ...editForm,
                                  isActive: e.target.checked,
                                })
                              }
                            />
                            Active customer
                          </label>
                        </div>
                      </div>
                      <div className="form-actions">
                        <button
                          type="submit"
                          disabled={editing}
                          className="btn-primary"
                        >
                          {editing ? "Saving..." : "Update Customer"}
                        </button>
                        <button
                          type="button"
                          onClick={closeEdit}
                          className="btn-secondary"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  </section>
                )}
              </>
            )}
          </section>
        )}

        {/* Receivables module */}
        {activeSection === "receivables" && (
          <section className="receivables-section">
            {receivablesLoading ? (
              <p>Loading receivables...</p>
            ) : (
              <>
                {receivablesError && (
                  <p className="error-message">{receivablesError}</p>
                )}
                {receivablesSuccess && (
                  <p className="success-message">{receivablesSuccess}</p>
                )}
                {receivablesError ? (
                  <button
                    type="button"
                    onClick={fetchReceivables}
                    className="btn-primary"
                  >
                    Retry
                  </button>
                ) : null}
                {receivables.length === 0 && !receivablesError ? (
                  <div className="empty-state">
                    <p>No customers found in this workspace.</p>
                  </div>
                ) : (
                  <>
                    <section className="receivables-summary">
                      <h2>Receivables Overview</h2>
                      <div className="summary-grid">
                        <div className="summary-card">
                          <p>Customers with Outstanding</p>
                          <h2 className="income">
                            {receivablesSummary?.customersWithOutstanding ?? 0}
                          </h2>
                        </div>
                        {Object.entries(
                          receivablesSummary?.totalOutstandingByCurrency || {}
                        ).map(([currency, amount]) => (
                          <div key={currency} className="summary-card">
                            <p>Total Outstanding ({currency})</p>
                            <h2 className="income">
                              {formatAmount(amount, currency)}
                            </h2>
                          </div>
                        ))}
                      </div>
                    </section>
                    {isMobileView ? (
                      <section className="receivables-table-section">
                        <h2>Customer Balances</h2>
                        <div className="receivables-cards">
                          {receivables.map((customer) => {
                            const currencies = Object.keys(
                              customer.outstandingByCurrency || {}
                            );
                            return (
                              <div
                                key={customer.customerId}
                                className="receivable-card"
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    openDetailFromReceivables(customer)
                                  }
                                  className="receivable-card-name"
                                >
                                  {customer.customerName}
                                </button>
                                <div className="receivable-card-details">
                                  {currencies.map((c) => (
                                    <div
                                      key={c}
                                      className="receivable-card-currency"
                                    >
                                      <span
                                        className="receivable-card-currency-label"
                                      >
                                        {c}
                                      </span>
                                      <div className="receivable-card-row">
                                        <span
                                          className="receivable-card-label"
                                        >
                                          Total Charges:
                                        </span>
                                        <span
                                          className="receivable-card-value"
                                        >
                                          {formatAmount(
                                            customer.totalChargesByCurrency?.[
                                              c
                                            ] || 0,
                                            c
                                          )}
                                        </span>
                                      </div>
                                      <div className="receivable-card-row">
                                        <span
                                          className="receivable-card-label"
                                        >
                                          Total Payments:
                                        </span>
                                        <span
                                          className="receivable-card-value"
                                        >
                                          {formatAmount(
                                            customer.totalPaymentsByCurrency?.[
                                              c
                                            ] ||
                                              0,
                                            c
                                          )}
                                        </span>
                                      </div>
                                      <div className="receivable-card-row">
                                        <span
                                          className="receivable-card-label"
                                        >
                                          Outstanding:
                                        </span>
                                        <span
                                          className="receivable-card-value"
                                        >
                                          {formatAmount(
                                            customer.outstandingByCurrency?.[
                                              c
                                            ] ||
                                              0,
                                            c
                                          )}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                  <div className="receivable-card-aging">
                                    <span
                                      className="receivable-card-aging-label"
                                    >
                                      Aging:
                                    </span>
                                    {[
                                      { key: "current", label: "Current" },
                                      { key: "1-30", label: "1-30 days" },
                                      { key: "31-60", label: "31-60 days" },
                                      { key: "61-90", label: "61-90 days" },
                                      { key: "over 90", label: "Over 90 days" },
                                    ].map((bucket) => {
                                      const amounts =
                                        customer.aging?.[bucket.key] || {};
                                      const entries = Object.entries(amounts);
                                      if (entries.length === 0) {
                                        return (
                                          <div
                                            key={bucket.key}
                                            className="receivable-card-aging-row"
                                          >
                                            <span
                                              className="receivable-card-label"
                                            >
                                              {bucket.label}:
                                            </span>
                                            <span
                                              className="receivable-card-value text-muted"
                                            >
                                              —
                                            </span>
                                          </div>
                                        );
                                      }
                                      return entries.map(([cur, amt]) => (
                                        <div
                                          key={`${bucket.key}-${cur}`}
                                          className="receivable-card-aging-row"
                                        >
                                          <span
                                            className="receivable-card-label"
                                          >
                                            {bucket.label}:
                                          </span>
                                          <span
                                            className="receivable-card-value"
                                          >
                                            {formatAmount(amt, cur)}
                                          </span>
                                        </div>
                                      ));
                                    })}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    ) : (
                      <section className="receivables-table-section">
                        <h2>Customer Balances</h2>
                        <div className="receivables-table">
                          <table>
                            <thead>
                              <tr>
                                <th>Customer</th>
                                <th>Total Charges</th>
                                <th>Total Payments</th>
                                <th>Outstanding</th>
                                <th>Aging</th>
                                <th></th>
                              </tr>
                            </thead>
                          <tbody>
                            {receivables.map((customer) => {
                              const currencies = Object.keys(
                                customer.outstandingByCurrency || {}
                              );
                              return (
                                <tr key={customer.customerId}>
                                  <td>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openDetailFromReceivables(customer)
                                      }
                                      className="btn-secondary"
                                    >
                                      {customer.customerName}
                                    </button>
                                  </td>
                                  <td>
                                    {currencies.map(
                                      (c) => (
                                        <div key={c}>
                                          {formatAmount(
                                            customer.totalChargesByCurrency?.[c] ||
                                              0,
                                            c
                                          )}
                                        </div>
                                      )
                                    )}
                                  </td>
                                  <td>
                                    {currencies.map(
                                      (c) => (
                                        <div key={c}>
                                          {formatAmount(
                                            customer.totalPaymentsByCurrency?.[c] ||
                                              0,
                                            c
                                          )}
                                        </div>
                                      )
                                    )}
                                  </td>
                                  <td>
                                    {currencies.map(
                                      (c) => (
                                        <div key={c}>
                                          {formatAmount(
                                            customer.outstandingByCurrency?.[c] ||
                                              0,
                                            c
                                          )}
                                        </div>
                                      )
                                    )}
                                  </td>
                                  <td>
                                    {Object.entries(customer.aging || {})
                                      .filter(
                                        ([, amounts]) =>
                                          Object.values(amounts || {}).some(
                                            (v) => v > 0
                                          )
                                      )
                                      .map(
                                        ([bucket, amounts]) =>
                                          Object.entries(amounts || {}).map(
                                            ([cur, amt]) => (
                                              <div key={`${bucket}-${cur}`}>
                                                {bucket}:{" "}
                                                {formatAmount(amt, cur)}
                                              </div>
                                          )
                                          )
                                      )}
                                  </td>
                                  <td>
                                    {currencies.some(
                                      (c) =>
                                        (customer.outstandingByCurrency?.[c] ||
                                          0) > 0
                                    ) ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          openDetailFromReceivables(customer)
                                        }
                                        className="btn-secondary"
                                      >
                                        View Details
                                      </button>
                                    ) : (
                                      <span className="text-muted">—</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                            {receivables.length === 0 && (
                              <tr>
                                <td colSpan={6}>
                                  <p className="empty-state">
                                    No customers with receivables data.
                                  </p>
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      {currenciesWithOutstanding(receivables) === 0 && (
                        <div className="empty-state">
                          <p>
                            No outstanding receivables. All customer balances
                            are settled.
                          </p>
                        </div>
                      )}
                    </section>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        )}

        {/* Customer detail view (accessible from both Customers and Receivables sections) */}
        {viewingCustomerId && (
          <section className="customer-detail">
            <button
              type="button"
              onClick={closeDetail}
              className="btn-secondary"
            >
              ← Back to Customers
            </button>
            {statementLoading ? (
              <p>Loading statement...</p>
            ) : statementError ? (
              <>
                <p className="error-message">{statementError}</p>
                {selectedCustomer && (
                  <button
                    type="button"
                    onClick={() => openDetail(selectedCustomer)}
                    className="btn-primary"
                  >
                    Retry
                  </button>
                )}
              </>
            ) : !statement ? (
              <p>Loading statement...</p>
            ) : (
              <>
                <section className="customer-info">
                  <h2>{selectedCustomer.name}</h2>
                  <p>
                    Email: {selectedCustomer.email || "—"}
                  </p>
                  <p>
                    Phone: {selectedCustomer.phone || "—"}
                  </p>
                  <p>
                    Address: {selectedCustomer.address || "—"}
                  </p>
                  <p>
                    Status:{" "}
                    <span
                      className={`customer-status ${
                        selectedCustomer.isActive !== false
                          ? "active"
                          : "inactive"
                      }`}
                    >
                      {selectedCustomer.isActive !== false
                        ? "Active"
                        : "Inactive"}
                    </span>
                  </p>
                </section>
                <section className="account-summary">
                  <h2>Account Summary</h2>
                  {Object.entries(
                    statement.totals?.totalChargesByCurrency || {}
                  ).map(([currency]) => {
                    const totalCharges =
                      statement.totals?.totalChargesByCurrency?.[currency] ||
                      0;
                    const totalPayments =
                      statement.totals?.totalPaymentsByCurrency?.[currency] ||
                      0;
                    const outstanding =
                      statement.totals?.outstandingByCurrency?.[currency] ||
                      0;
                    return (
                      <div key={currency} className="summary-currency">
                        <h3>{currency}</h3>
                        <p>
                          Total Charges:{" "}
                          {formatAmount(totalCharges, currency)}
                        </p>
                        <p>
                          Total Payments:{" "}
                          {formatAmount(totalPayments, currency)}
                        </p>
                        <p>
                          Outstanding: {formatAmount(outstanding, currency)}
                        </p>
                      </div>
                    );
                  })}
                  {Object.keys(
                    statement.totals?.totalChargesByCurrency || {}
                  ).length === 0 &&
                    Object.keys(
                      statement.totals?.totalPaymentsByCurrency || {}
                    ).length === 0 && (
                      <p>No charges or payments recorded.</p>
                    )}
                </section>
                <section className="account-history">
                  <h2>Account History</h2>
                  {statement.history.length === 0 ? (
                    <p className="empty-state">
                      No transaction history.
                    </p>
                  ) : (
                    statement.history.map((entry) => (
                      <div
                        key={entry.id + "-" + entry.type}
                        className={`history-entry ${entry.type}`}
                      >
                        <div className="history-entry-date">
                          {new Date(entry.date).toLocaleDateString()}
                        </div>
                        <div className="history-entry-type">
                          {entry.type === "charge" ? "Charge" : "Payment"}
                        </div>
                        <div className="history-entry-amount">
                          {entry.type === "charge" ? "+" : "-"}
                          {formatAmount(
                            Math.abs(entry.amountMinor),
                            entry.currency
                          )}
                        </div>
                        {entry.description && (
                          <div className="history-entry-description">
                            {entry.description}
                          </div>
                        )}
                        {entry.reference && (
                          <div className="history-entry-reference">
                            {entry.reference}
                          </div>
                        )}
                        <div className="history-entry-balance">
                          Running:{" "}
                          {formatAmount(
                            entry.runningBalance,
                            entry.currency
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </section>
              </>
            )}
          </section>
        )}

        {/* Unimplemented section placeholder */}
        {(
          activeSection !== "overview" &&
          activeSection !== "customers" &&
          activeSection !== "receivables"
        ) && (
          <section className="section-placeholder">
            <div className="placeholder-card">
              <h2>{currentSection.label}</h2>
              <p>This module is not yet implemented.</p>
              <p className="placeholder-note">
                No backend data available. Figures shown above are placeholders.
              </p>
            </div>
          </section>
        )}
      </section>
    </main>
  );
}
