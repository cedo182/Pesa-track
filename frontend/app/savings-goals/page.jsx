
"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useAuth, canCreate, canModifyRecord, canContributeToGoal } from "../lib/auth";
import { LogoutButton } from "../components/LogoutButton";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

const SAVINGS_CATEGORIES = [
  "Education",
  "Emergency Fund",
  "Business",
  "Travel",
  "Technology",
  "Personal",
  "Other",
];

function formatAmount(amount) {
  return `KSh ${Number(amount).toLocaleString("en-KE")}`;
}

function formatDate(dateStr) {
  const d = new Date(dateStr);
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function SavingsGoalsPage() {
  const { isAuthenticated, loading: authLoading, apiFetch, user } = useAuth();
  const [goals, setGoals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const router = useRouter();

  const [form, setForm] = useState({
    name: "",
    category: "Emergency Fund",
    targetAmount: "",
    currentAmount: "",
    targetDate: "",
    description: "",
  });

  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState({
    name: "",
    category: "Emergency Fund",
    targetAmount: "",
    currentAmount: "",
    targetDate: "",
    description: "",
  });

  const [contributionGoalId, setContributionGoalId] = useState(null);
  const [contributionAmount, setContributionAmount] = useState("");

  const fetchGoals = useCallback(async () => {
    try {
      setLoading(true);
      const res = await apiFetch(`${API_URL}/api/savings-goals`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed to load savings goals");
      const data = await res.json();
      setGoals(data.savingsGoals || []);
      setError("");
    } catch (err) {
      setError(err.message);
      setGoals([]);
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  useEffect(() => {
    fetchGoals();
  }, [fetchGoals]);

  // Redirect to login if not authenticated (once auth state is known)
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      router.push("/login");
    }
  }, [authLoading, isAuthenticated, router]);

  if (authLoading) {
    return (
      <main className="savings-goals-page">
        <p>Loading...</p>
      </main>
    );
  }
  if (!isAuthenticated) {
    return null;
  }

  async function handleCreate(e) {
    e.preventDefault();

    const payload = {
      name: form.name,
      category: form.category,
      targetAmount: Number(form.targetAmount),
      currentAmount: Number(form.currentAmount),
      targetDate: form.targetDate,
      description: form.description,
    };

    try {
      const res = await apiFetch(`${API_URL}/api/savings-goals`, {
        method: "POST",
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.message || "Failed to create savings goal");
      }

      setForm({
        name: "",
        category: "Emergency Fund",
        targetAmount: "",
        currentAmount: "",
        targetDate: "",
        description: "",
      });

      loadGoals();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleUpdate(e) {
    e.preventDefault();

    if (!editingId) return;

    const payload = {
      name: editForm.name,
      category: editForm.category,
      targetAmount: Number(editForm.targetAmount),
      currentAmount: Number(editForm.currentAmount),
      targetDate: editForm.targetDate,
      description: editForm.description,
    };

    try {
      const res = await apiFetch(`${API_URL}/api/savings-goals/${editingId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.message || "Failed to update savings goal");
      }

      setEditingId(null);
      setEditForm({
        name: "",
        category: "Emergency Fund",
        targetAmount: "",
        currentAmount: "",
        targetDate: "",
        description: "",
      });

      loadGoals();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleAddContribution(e) {
    e.preventDefault();

    if (!contributionGoalId) return;

    const amount = Number(contributionAmount);
    if (!amount || amount <= 0) {
      setError("Please enter a valid contribution amount");
      return;
    }

    try {
      const res = await apiFetch(
        `${API_URL}/api/savings-goals/${contributionGoalId}/contributions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ amount }),
        }
      );

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.message || "Failed to add contribution");
      }

      setContributionGoalId(null);
      setContributionAmount("");
      loadGoals();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDelete(id) {
    if (!window.confirm("Delete this savings goal?")) return;

    try {
      const res = await apiFetch(`${API_URL}/api/savings-goals/${id}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        const errData = await res.json();
        throw new Error(errData.message || "Failed to delete savings goal");
      }

      loadGoals();
    } catch (err) {
      setError(err.message);
    }
  }

  function openEdit(goal) {
    setEditingId(goal.id);
    setEditForm({
      name: goal.name,
      category: goal.category,
      targetAmount: goal.targetAmount.toString(),
      currentAmount: goal.currentAmount.toString(),
      targetDate: goal.targetDate.slice(0, 10),
      description: goal.description,
    });
  }

  function openContribution(goalId) {
    setContributionGoalId(goalId);
    setContributionAmount("");
  }

  function closeEdit() {
    setEditingId(null);
    setEditForm({
      name: "",
      category: "Emergency Fund",
      targetAmount: "",
      currentAmount: "",
      targetDate: "",
      description: "",
    });
  }

  function closeContribution() {
    setContributionGoalId(null);
    setContributionAmount("");
  }

  const totalTarget = goals.reduce((sum, g) => sum + g.targetAmount, 0);
  const totalSaved = goals.reduce((sum, g) => sum + g.currentAmount, 0);
  const remaining = totalTarget - totalSaved;
  const activeCount = goals.filter((g) => g.status === "Active").length;
  const overallProgress =
    totalTarget > 0 ? Math.round((totalSaved / totalTarget) * 100) : 0;

  return (
    <main className="savings-goals-page">
      <aside className="sidebar">
        <h2 className="logo">Pesa<span>Track</span></h2>

        <p className="menu-label">MAIN MENU</p>
        <nav>
          <a href="/">Dashboard</a>
          <a href="/transactions">Transactions</a>
          <a href="/budgets">Budgets</a>
          <a className="active" href="/savings-goals">
            Savings Goals
          </a>
          <a href="/analytics">Analytics</a>
          <a href="/business-finance">Business Finance</a>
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
            <h1>Savings Goals</h1>
            <p>Plan, monitor and manage your savings targets.</p>
          </div>
        </header>

        {error && (
          <div className="error-banner">
            {error}
            <button onClick={() => setError("")}>&times;</button>
          </div>
        )}

        {/* Dashboard Stats */}
        <section className="stats">
          <div className="stat-card">
            <p>Total Target</p>
            <h2>{formatAmount(totalTarget)}</h2>
            <span>Across all goals</span>
          </div>

          <div className="stat-card">
            <p>Total Saved</p>
            <h2 className="income">{formatAmount(totalSaved)}</h2>
            <span>Currently saved</span>
          </div>

          <div className="stat-card">
            <p>Remaining</p>
            <h2 className="expense">{formatAmount(Math.max(remaining, 0))}</h2>
            <span>Left to reach targets</span>
          </div>

          <div className="stat-card">
            <p>Active Goals</p>
            <h2>{activeCount}</h2>
            <span>In progress</span>
          </div>

          <div className="stat-card">
            <p>Overall Progress</p>
            <h2>{overallProgress}%</h2>
            <span>Of total targets</span>
          </div>
        </section>

        {/* Overall Progress Bar */}
        <section className="progress-section">
          <div className="progress-card">
            <div className="progress-header">
              <span>Overall Savings Progress</span>
              <span>{overallProgress}%</span>
            </div>
            <div className="progress-bar">
              <div
                className="progress-fill"
                style={{ width: `${Math.min(overallProgress, 100)}%` }}
              />
            </div>
          </div>
        </section>

        {canCreate(user) && (
        <>
        {/* Create Goal Form */}
        <section className="goal-form-section">
          <h2>Create a Savings Goal</h2>

          <form onSubmit={handleCreate} className="goal-form">
            <div className="form-grid">
              <div className="form-field">
                <label>Goal Name</label>
                <input
                  required
                  placeholder="e.g. Emergency Fund"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>

              <div className="form-field">
                <label>Category</label>
                <select
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value })
                  }
                >
                  {SAVINGS_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label>Target Amount (KES)</label>
                <input
                  required
                  type="number"
                  min="1"
                  step="1"
                  placeholder="e.g. 100000"
                  value={form.targetAmount}
                  onChange={(e) =>
                    setForm({ ...form, targetAmount: e.target.value })
                  }
                />
              </div>

              <div className="form-field">
                <label>Initial Amount Saved (KES)</label>
                <input
                  required
                  type="number"
                  min="0"
                  step="1"
                  placeholder="e.g. 25000"
                  value={form.currentAmount}
                  onChange={(e) =>
                    setForm({ ...form, currentAmount: e.target.value })
                  }
                />
              </div>

              <div className="form-field">
                <label>Target Date</label>
                <input
                  required
                  type="date"
                  value={form.targetDate}
                  onChange={(e) => setForm({ ...form, targetDate: e.target.value })}
                />
              </div>

              <div className="form-field full-width">
                <label>Description</label>
                <input
                  placeholder="e.g. Save for unexpected expenses"
                  value={form.description}
                  onChange={(e) =>
                    setForm({ ...form, description: e.target.value })
                  }
                />
              </div>
            </div>

            <button type="submit" className="btn-primary">
              Create Savings Goal
            </button>
          </form>
        </section>
        </>
        )}

        {/* Edit Goal Form (Modal-like overlay) */}
        {editingId && (
          <div className="modal-overlay" onClick={closeEdit}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <h2>Edit Savings Goal</h2>
              <form onSubmit={handleUpdate} className="goal-form">
                <div className="form-grid">
                  <div className="form-field">
                    <label>Goal Name</label>
                    <input
                      required
                      value={editForm.name}
                      onChange={(e) =>
                        setEditForm({ ...editForm, name: e.target.value })
                      }
                    />
                  </div>

                  <div className="form-field">
                    <label>Category</label>
                    <select
                      value={editForm.category}
                      onChange={(e) =>
                        setEditForm({ ...editForm, category: e.target.value })
                      }
                    >
                      {SAVINGS_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="form-field">
                    <label>Target Amount (KES)</label>
                    <input
                      required
                      type="number"
                      min="1"
                      step="1"
                      value={editForm.targetAmount}
                      onChange={(e) =>
                        setEditForm({
                          ...editForm,
                          targetAmount: e.target.value,
                        })
                      }
                    />
                  </div>

                  <div className="form-field">
                    <label>Current Amount Saved (KES)</label>
                    <input
                      required
                      type="number"
                      min="0"
                      step="1"
                      value={editForm.currentAmount}
                      onChange={(e) =>
                        setEditForm({
                          ...editForm,
                          currentAmount: e.target.value,
                        })
                      }
                    />
                  </div>

                  <div className="form-field">
                    <label>Target Date</label>
                    <input
                      required
                      type="date"
                      value={editForm.targetDate}
                      onChange={(e) =>
                        setEditForm({ ...editForm, targetDate: e.target.value })
                      }
                    />
                  </div>

                  <div className="form-field full-width">
                    <label>Description</label>
                    <input
                      value={editForm.description}
                      onChange={(e) =>
                        setEditForm({ ...editForm, description: e.target.value })
                      }
                    />
                  </div>
                </div>

                <div className="form-actions">
                  <button type="button" onClick={closeEdit} className="btn-secondary">
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary">
                    Update Goal
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Add Contribution Form (Modal-like overlay) */}
        {contributionGoalId && (
          <div className="modal-overlay" onClick={closeContribution}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <h2>Add Contribution</h2>
              <form onSubmit={handleAddContribution} className="goal-form">
                <div className="form-grid">
                  <div className="form-field full-width">
                    <label>Contribution Amount (KES)</label>
                    <input
                      required
                      type="number"
                      min="1"
                      step="1"
                      placeholder="e.g. 5000"
                      value={contributionAmount}
                      onChange={(e) =>
                        setContributionAmount(e.target.value)
                      }
                    />
                  </div>
                </div>

                <div className="form-actions">
                  <button
                    type="button"
                    onClick={closeContribution}
                    className="btn-secondary"
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary">
                    Add Contribution
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Savings Goal Cards */}
        <section className="goals-list">
          <h2>Your Savings Goals</h2>

          {loading ? (
            <p>Loading goals...</p>
          ) : goals.length === 0 ? (
            <div className="empty-state">
              <p>No savings goals created yet.</p>
              <p>Create your first savings goal above.</p>
            </div>
          ) : (
            <div className="goal-cards">
              {goals.map((goal) => {
                const percentage =
                  goal.targetAmount > 0
                    ? Math.round((goal.currentAmount / goal.targetAmount) * 100)
                    : 0;
                const remainingForGoal =
                  goal.targetAmount - goal.currentAmount;
                const isCompleted = goal.status === "Completed";

                return (
                  <div
                    key={goal.id}
                    className={`goal-card ${isCompleted ? "completed" : ""}`}
                  >
                    <div className="goal-card-header">
                      <div>
                        <h3>{goal.name}</h3>
                        <span className={`goal-category ${(goal.category || "").toLowerCase().replace(/\s+/g, '-')}`}>
                          {goal.category}
                        </span>
                      </div>
                      <span className={`goal-status ${isCompleted ? "completed" : "active"}`}>
                        {isCompleted ? "Completed" : "Active"}
                      </span>
                    </div>

                    <div className="goal-details">
                      <div className="goal-amount">
                        <p>Target Amount</p>
                        <h4>{formatAmount(goal.targetAmount)}</h4>
                      </div>

                      <div className="goal-amount">
                        <p>Amount Saved</p>
                        <h4 className="income">{formatAmount(goal.currentAmount)}</h4>
                      </div>

                      <div className="goal-amount">
                        <p>Remaining</p>
                        <h4 className="expense">
                          {formatAmount(Math.max(remainingForGoal, 0))}
                        </h4>
                      </div>

                      <div className="goal-date">
                        <p>Target Date</p>
                        <h4>{formatDate(goal.targetDate)}</h4>
                      </div>
                    </div>

                    <div className="goal-progress">
                      <div className="progress-label">
                        <span>Progress</span>
                        <span>{percentage}%</span>
                      </div>
                      <div className="progress-bar">
                        <div
                          className="progress-fill"
                          style={{ width: `${Math.min(percentage, 100)}%` }}
                        />
                      </div>
                    </div>

                    {goal.description && (
                      <p className="goal-description">{goal.description}</p>
                    )}

                    <div className="goal-actions">
                      {!isCompleted && canContributeToGoal(user, goal) && (
                        <button
                          onClick={() => openContribution(goal.id)}
                          className="btn-outline"
                        >
                          Add Money
                        </button>
                      )}
                      {canModifyRecord(user, goal) && (
                        <button onClick={() => openEdit(goal)} className="btn-outline">
                          Edit
                        </button>
                      )}
                      {canModifyRecord(user, goal) && (
                        <button
                          onClick={() => handleDelete(goal.id)}
                          className="btn-danger"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </section>
    </main>
  );
}

