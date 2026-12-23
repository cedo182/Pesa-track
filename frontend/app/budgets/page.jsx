
"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useAuth, canCreate, canModifyRecord } from "../lib/auth";
import { LogoutButton } from "../components/LogoutButton";

const API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/budgets";
const TRANSACTIONS_API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/transactions";

const CATEGORY_SUGGESTIONS = [
  "Food",
  "Groceries",
  "Transport",
  "Utilities",
  "Rent",
  "Mortgage",
  "Salary",
  "Freelance",
  "Business",
  "Entertainment",
  "Healthcare",
  "Shopping",
  "Savings",
  "Insurance",
  "Taxes",
  "Other",
];

import {
  normalizeCategory,
  startOfDay,
  endOfDay,
  getCurrentWeekRange,
  getCurrentMonthRange,
} from "./helpers";

export default function BudgetsPage() {
  const { isAuthenticated, loading: authLoading, apiFetch, user } = useAuth();
  const [budgets, setBudgets] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const router = useRouter();

  const [form, setForm] = useState({
    category: "",
    limit: "",
    spent: "",
    period: "monthly",
    startDate: "",
    endDate: "",
    isActive: true,
  });

  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({
    category: "",
    limit: "",
    spent: "",
    period: "monthly",
    startDate: "",
    endDate: "",
    isActive: true,
  });
  const [editing, setEditing] = useState(false);

  const fetchBudgets = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      const [budgetsRes, transactionsRes] = await Promise.all([
        apiFetch(API, { cache: "no-store" }),
        apiFetch(TRANSACTIONS_API, { cache: "no-store" }),
      ]);
      if (!budgetsRes.ok) throw new Error("Unable to load budgets");
      if (!transactionsRes.ok) throw new Error("Unable to load transactions");

      const budgetsData = await budgetsRes.json();
      const transactionsData = await transactionsRes.json();
      setBudgets(budgetsData.budgets || []);
      setTransactions(transactionsData.transactions || []);
    } catch (err) {
      setError(err.message || "Failed to load budgets");
      setBudgets([]);
      setTransactions([]);
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    fetchBudgets();
  }, [fetchBudgets]);

  // Redirect to login if not authenticated (once auth state is known)
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      router.push("/login");
    }
  }, [authLoading, isAuthenticated, router]);

  if (authLoading) {
    return (
      <main className="budgets-page">
        <p>Loading...</p>
      </main>
    );
  }
  if (!isAuthenticated) {
    return null;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");

    if (!form.category || !form.limit || !form.spent) {
      setError("Please fill in category, limit and amount spent.");
      return;
    }

    const limit = Number(form.limit);

    if (!Number.isFinite(limit) || limit <= 0) {
      setError("Monthly limit must be a positive number.");
      return;
    }

    const validPeriods = ["weekly", "monthly", "custom"];
    if (!validPeriods.includes(form.period)) {
      setError("Period must be one of: weekly, monthly, custom.");
      return;
    }

    let parsedStart = null;
    let parsedEnd = null;
    if (form.startDate) {
      parsedStart = new Date(form.startDate);
      if (isNaN(parsedStart.getTime())) {
        setError("Invalid start date.");
        return;
      }
    }
    if (form.endDate) {
      parsedEnd = new Date(form.endDate);
      if (isNaN(parsedEnd.getTime())) {
        setError("Invalid end date.");
        return;
      }
    }
    if (parsedStart && parsedEnd && parsedStart > parsedEnd) {
      setError("Start date must be on or before end date.");
      return;
    }

    try {
      const response = await apiFetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: form.category.trim(),
          limit,
          period: form.period,
          startDate: parsedStart ? parsedStart.toISOString() : null,
          endDate: parsedEnd ? parsedEnd.toISOString() : null,
          isActive: form.isActive,
        }),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.message || "Failed to save budget");

      setForm({
        category: "",
        limit: "",
        spent: "",
        period: "monthly",
        startDate: "",
        endDate: "",
        isActive: true,
      });

      fetchBudgets();
    } catch (err) {
      setError(err.message);
    }
  }

  async function deleteBudget(id) {
    if (!window.confirm("Delete this budget?")) return;

    try {
      const response = await apiFetch(`${API}/${id}`, {
        method: "DELETE",
      });

      if (!response.ok) throw new Error("Could not delete budget");

      fetchBudgets();
    } catch (err) {
      setError(err.message);
    }
  }

  function openEdit(budget) {
    setEditingId(budget.id);
    setEditForm({
      category: budget.category,
      limit: budget.limit.toString(),
      spent: budget.spent != null ? budget.spent.toString() : "",
      period: budget.period || "monthly",
      startDate: budget.startDate || "",
      endDate: budget.endDate || "",
      isActive: budget.isActive !== undefined ? budget.isActive : true,
    });
    setError("");
    setSuccess("");
  }

  function closeEdit() {
    setEditingId(null);
    setEditForm({
      category: "",
      limit: "",
      spent: "",
      period: "monthly",
      startDate: "",
      endDate: "",
      isActive: true,
    });
    setError("");
    setSuccess("");
  }

  async function handleEditSubmit(e) {
    e.preventDefault();
    setError("");
    setSuccess("");

    if (!editingId) return;

    if (!editForm.category || !editForm.limit || !editForm.spent) {
      setError("Please fill in category, limit and amount spent.");
      return;
    }

    const limit = Number(editForm.limit);

    if (!Number.isFinite(limit) || limit <= 0) {
      setError("Monthly limit must be a positive number.");
      return;
    }

    const validPeriods = ["weekly", "monthly", "custom"];
    if (!validPeriods.includes(editForm.period)) {
      setError("Period must be one of: weekly, monthly, custom.");
      return;
    }

    let parsedStart = null;
    let parsedEnd = null;
    if (editForm.startDate) {
      parsedStart = new Date(editForm.startDate);
      if (isNaN(parsedStart.getTime())) {
        setError("Invalid start date.");
        return;
      }
    }
    if (editForm.endDate) {
      parsedEnd = new Date(editForm.endDate);
      if (isNaN(parsedEnd.getTime())) {
        setError("Invalid end date.");
        return;
      }
    }
    if (parsedStart && parsedEnd && parsedStart > parsedEnd) {
      setError("Start date must be on or before end date.");
      return;
    }

    setEditing(true);
    try {
      const response = await apiFetch(`${API}/${editingId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: editForm.category.trim(),
          limit,
          period: editForm.period,
          startDate: parsedStart ? parsedStart.toISOString() : null,
          endDate: parsedEnd ? parsedEnd.toISOString() : null,
          isActive: editForm.isActive,
        }),
      });

      const data = await response.json();

      if (!response.ok) throw new Error(data.message || "Failed to update budget");

      setSuccess("Budget updated successfully.");
      setEditingId(null);
      setEditForm({
        category: "",
        limit: "",
        spent: "",
        period: "monthly",
        startDate: "",
        endDate: "",
        isActive: true,
      });
      fetchBudgets();
    } catch (err) {
      setError(err.message);
    } finally {
      setEditing(false);
    }
  }

  return (
    <main className="budgets-page">
      <header className="budgets-header">
        <div>
          <h1>Budgets</h1>
          <p>Plan your spending and stay in control of your money.</p>
        </div>
        <LogoutButton />
      </header>

      {loading ? (
        <p>Loading budgets...</p>
      ) : error ? (
        <p className="error-message">{error}</p>
      ) : success ? (
        <p className="success-message">{success}</p>
      ) : (
        <>
          <section className="budget-summary">
            {(() => {
              const activeBudgets = budgets.filter((b) => b.isActive !== false);
              const totalBudgetLimits = activeBudgets.reduce(
                (sum, b) => sum + Number(b.limit || 0),
                0
              );

              const weekRange = getCurrentWeekRange();
              const monthRange = getCurrentMonthRange();

              const totalBudgetSpent = transactions
                .filter((t) => t.type === "expense")
                .filter((t) => {
                  const tDate = new Date(t.date);
                  if (isNaN(tDate.getTime())) return false;
                  return activeBudgets.some((b) => {
                    if (normalizeCategory(b.category) !== normalizeCategory(t.category)) return false;

                    if (b.period === "custom" && b.startDate && b.endDate) {
                      const start = startOfDay(new Date(b.startDate));
                      const end = endOfDay(new Date(b.endDate));
                      return tDate >= start && tDate <= end;
                    }

                    if (b.period === "weekly") {
                      return tDate >= weekRange.start && tDate <= weekRange.end;
                    }

                    if (b.period === "monthly") {
                      return tDate >= monthRange.start && tDate <= monthRange.end;
                    }

                    // Legacy budgets without period/dates: count all matching history
                    return true;
                  });
                })
                .reduce((sum, t) => sum + Number(t.amount || 0), 0);

              const remainingBudget = Math.max(0, totalBudgetLimits - totalBudgetSpent);

              return (
                <>
                  <div className="budget-card">
                    <p>Total Budget</p>
                    <h2>
                      KSh {totalBudgetLimits.toLocaleString("en-KE")}
                    </h2>
                  </div>

                  <div className="budget-card">
                    <p>Total Spent</p>
                    <h2>
                      KSh {totalBudgetSpent.toLocaleString("en-KE")}
                    </h2>
                  </div>

                  <div className="budget-card">
                    <p>Remaining</p>
                    <h2>
                      KSh {remainingBudget.toLocaleString("en-KE")}
                    </h2>
                  </div>
                </>
              );
            })()}
          </section>

          {canCreate(user) && (
            <section className="budget-form-section">
              <h2>Create a Budget</h2>

              <form onSubmit={handleSubmit}>
                {error && <p className="error-message">{error}</p>}

                <label>Category</label>
                <input
                  required
                  placeholder="e.g. Food"
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value })
                  }
                />
                <div className="category-suggestions">
                  <span className="suggestions-label">Suggestions:</span>
                  {CATEGORY_SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => {
                        setForm({ ...form, category: suggestion });
                      }}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>

                <label>Monthly Limit (KSh)</label>
                <input
                  required
                  type="number"
                  min="1"
                  step="1"
                  placeholder="e.g. 10000"
                  value={form.limit}
                  onChange={(e) =>
                    setForm({ ...form, limit: e.target.value })
                  }
                />

                <label>Amount Spent (KSh)</label>
                <input
                  required
                  type="number"
                  min="0"
                  step="1"
                  placeholder="e.g. 2500"
                  value={form.spent}
                  onChange={(e) =>
                    setForm({ ...form, spent: e.target.value })
                  }
                />

                <label>Period</label>
                <select
                  required
                  value={form.period}
                  onChange={(e) =>
                    setForm({ ...form, period: e.target.value })
                  }
                >
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="custom">Custom</option>
                </select>

                <label>Start Date</label>
                <input
                  type="date"
                  value={form.startDate || ""}
                  onChange={(e) =>
                    setForm({ ...form, startDate: e.target.value })
                  }
                />

                <label>End Date</label>
                <input
                  type="date"
                  value={form.endDate || ""}
                  onChange={(e) =>
                    setForm({ ...form, endDate: e.target.value })
                  }
                />

                <label>Active</label>
                <input
                  type="checkbox"
                  checked={form.isActive === true}
                  onChange={(e) =>
                    setForm({ ...form, isActive: e.target.checked })
                  }
                />

                <button type="submit">Create Budget</button>
              </form>
            </section>
          )}

          <section className="budget-list">
            <h2>Your Budgets</h2>

            {budgets.length === 0 ? (
              <p>No budgets created yet.</p>
            ) : (
              budgets.map((budget) => {
                const percentage = (budget.spent / budget.limit) * 100;

                return (
                  <div className="budget-item" key={budget.id}>
                    <div className="budget-item-heading">
                      <h3>{budget.category}</h3>
                      {canModifyRecord(user, budget) && (
                        <button
                          onClick={() => openEdit(budget)}
                          className="btn-secondary"
                        >
                          Edit
                        </button>
                      )}
                      {canModifyRecord(user, budget) && (
                        <button onClick={() => deleteBudget(budget.id)}>
                          Delete
                        </button>
                      )}
                    </div>

                    <p>
                      KSh {budget.spent.toLocaleString("en-KE")} spent of KSh{" "}
                      {budget.limit.toLocaleString("en-KE")}
                    </p>

                    <div className="budget-progress">
                      <div
                        style={{
                          width: `${Math.min(percentage, 100)}%`,
                        }}
                      />
                    </div>

                    <p>
                      {Math.round(percentage)}% used · KSh{" "}
                      {(budget.limit - budget.spent).toLocaleString("en-KE")} remaining
                    </p>
                  </div>
                );
              })
            )}
          </section>

          {editingId && (
            <section className="budget-form-section">
              <h2>Edit Budget</h2>

              <form onSubmit={handleEditSubmit}>
                {error && <p className="error-message">{error}</p>}
                {success && <p className="success-message">{success}</p>}

                <label>Category</label>
                <input
                  required
                  placeholder="e.g. Food"
                  value={editForm.category}
                  onChange={(e) =>
                    setEditForm({ ...editForm, category: e.target.value })
                  }
                />
                <div className="category-suggestions">
                  <span className="suggestions-label">Suggestions:</span>
                  {CATEGORY_SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => {
                        setEditForm({ ...editForm, category: suggestion });
                      }}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>

                <label>Monthly Limit (KSh)</label>
                <input
                  required
                  type="number"
                  min="1"
                  step="1"
                  placeholder="e.g. 10000"
                  value={editForm.limit}
                  onChange={(e) =>
                    setEditForm({ ...editForm, limit: e.target.value })
                  }
                />

                <label>Amount Spent (KSh)</label>
                <input
                  required
                  type="number"
                  min="0"
                  step="1"
                  placeholder="e.g. 2500"
                  value={editForm.spent}
                  onChange={(e) =>
                    setEditForm({ ...editForm, spent: e.target.value })
                  }
                />

                <label>Period</label>
                <select
                  required
                  value={editForm.period}
                  onChange={(e) =>
                    setEditForm({ ...editForm, period: e.target.value })
                  }
                >
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="custom">Custom</option>
                </select>

                <label>Start Date</label>
                <input
                  type="date"
                  value={editForm.startDate || ""}
                  onChange={(e) =>
                    setEditForm({ ...editForm, startDate: e.target.value })
                  }
                />

                <label>End Date</label>
                <input
                  type="date"
                  value={editForm.endDate || ""}
                  onChange={(e) =>
                    setEditForm({ ...editForm, endDate: e.target.value })
                  }
                />

                <label>Active</label>
                <input
                  type="checkbox"
                  checked={editForm.isActive === true}
                  onChange={(e) =>
                    setEditForm({ ...editForm, isActive: e.target.checked })
                  }
                />

                <div className="budget-edit-actions">
                  <button
                    type="submit"
                    disabled={editing}
                  >
                    {editing ? "Saving..." : "Update Budget"}
                  </button>
                  <button type="button" onClick={closeEdit}>
                    Cancel
                  </button>
                </div>
              </form>
            </section>
          )}

        </>
      )}
    </main>
  );
}
