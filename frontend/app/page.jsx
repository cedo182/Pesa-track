
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "./lib/auth";

import { Card } from "./components/Card";
import { StatCard } from "./components/StatCard";
import { Button } from "./components/Button";
import { SectionHeader } from "./components/SectionHeader";
import { ProgressBar } from "./components/ProgressBar";
import { EmptyState } from "./components/EmptyState";
import { LogoutButton } from "./components/LogoutButton";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

function formatAmount(amount, type) {
  const sign = type === "income" ? "+" : "-";
  return `${sign} KSh ${Number(amount).toLocaleString("en-KE")}`;
}

function formatDate(dateStr) {
  const d = new Date(dateStr);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function safeAmount(transaction) {
  const value = Number(transaction.amount);
  return Number.isFinite(value) ? value : 0;
}

// Normalize a category name for comparison: trim whitespace and lowercase.
// Mirrors backend normalizeCategory() in backend/routes/budgetRoutes.js:79-81.
// Original display names are preserved; only comparisons are normalized.
function normalizeCategory(category) {
  return category.trim().toLowerCase();
}

// Mirror of the backend period-window rules in budgetRoutes.js (computeSpent).
// Used client-side only to deduplicate expense transactions across active budgets
// so a transaction matching multiple budgets in the same category is counted once.

function startOfDay(date) {
  const d = new Date(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function endOfDay(date) {
  const d = new Date(date);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

function getCurrentWeekRange() {
  const now = new Date();
  const day = now.getDay(); // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
  const monday = new Date(now);
  const offset = day === 0 ? -6 : 1 - day;
  monday.setDate(now.getDate() + offset);
  return {
    start: startOfDay(monday),
    end: endOfDay(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6)),
  };
}

function getCurrentMonthRange() {
  const now = new Date();
  return {
    start: startOfDay(new Date(now.getFullYear(), now.getMonth(), 1)),
    end: endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
  };
}

export default function Home() {
  const { isAuthenticated, loading: authLoading, apiFetch } = useAuth();
  const [transactions, setTransactions] = useState([]);
  const [savingsGoals, setSavingsGoals] = useState([]);
  const [budgets, setBudgets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const router = useRouter();

  async function fetchTransactions() {
    const res = await apiFetch("/api/transactions", {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Failed to fetch transactions");
    const data = await res.json();
    return data.transactions || [];
  }

  async function fetchSavingsGoals() {
    const res = await apiFetch("/api/savings-goals", {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Failed to fetch savings goals");
    const data = await res.json();
    return data.savingsGoals || [];
  }

  async function fetchBudgets() {
    const res = await apiFetch("/api/budgets", {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Failed to fetch budgets");
    const data = await res.json();
    return data.budgets || [];
  }

  // Data-loading effect — placed before any conditional return so the order
  // of Hooks stays identical across every render (React Hooks rules).
  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        setLoading(true);
        setError("");
        const [txns, goals, bud] = await Promise.all([
          fetchTransactions(),
          fetchSavingsGoals(),
          fetchBudgets(),
        ]);
        if (!cancelled) {
          setTransactions(txns);
          setSavingsGoals(goals);
          setBudgets(bud);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || "Failed to load dashboard data");
          setTransactions([]);
          setSavingsGoals([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [apiFetch]);

  // Redirect to login if not authenticated (once auth state is known)
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      router.push("/login");
    }
  }, [authLoading, isAuthenticated, router]);

  if (authLoading) {
    return (
      <main className="dashboard">
        <p>Loading...</p>
      </main>
    );
  }
  if (!isAuthenticated) {
    return null;
  }

  const totalIncome = transactions
    .filter((t) => t.type === "income")
    .reduce((sum, t) => sum + safeAmount(t), 0);

  const totalExpenses = transactions
    .filter((t) => t.type === "expense")
    .reduce((sum, t) => sum + safeAmount(t), 0);

  const netSavings = totalIncome - totalExpenses;
  const savingsRate = totalIncome > 0 ? (netSavings / totalIncome) * 100 : 0;

  // Budget metrics — active budgets only.
  // Treat missing isActive as active (legacy budgets), matching backend behavior
  // (computeSpent at budgetRoutes.js:144 and findConflicts at budgetRoutes.js:117).
  // Explicitly inactive budgets (isActive === false) remain excluded.
  const activeBudgets = budgets.filter((b) => b.isActive !== false);

  const totalBudgetLimits = activeBudgets.reduce(
    (sum, b) => sum + Number(b.limit || 0),
    0
  );

  // Deduplicated budget spending: count each unique expense transaction once if it
  // is covered by at least one active budget (category, workspace, date window).
  // This prevents double-counting when multiple active budgets share a category
  // (e.g. several "Food" budgets) — the backend computes spent per budget, so
  // summing budget.spent would count shared transactions multiple times.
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
    .reduce((sum, t) => sum + safeAmount(t), 0);

  const remainingBudget = Math.max(0, totalBudgetLimits - totalBudgetSpent);
  const overspending = Math.max(0, totalBudgetSpent - totalBudgetLimits);
  const budgetUtilization =
    totalBudgetLimits > 0 ? (totalBudgetSpent / totalBudgetLimits) * 100 : 0;

  // Savings overview aggregates from real API data.
  const totalSavingsTarget = savingsGoals.reduce(
    (sum, g) => sum + Number(g.targetAmount || 0),
    0
  );
  const totalSavingsCurrent = savingsGoals.reduce(
    (sum, g) => sum + Number(g.currentAmount || 0),
    0
  );
  const completedGoals = savingsGoals.filter((g) => g.status === "Completed").length;
  const savingsProgress =
    totalSavingsTarget > 0 ? (totalSavingsCurrent / totalSavingsTarget) * 100 : 0;

  // Financial activity: aggregate transactions by month for the trend chart.
  const monthlyTotals = transactions.reduce((acc, t) => {
    const d = new Date(t.date);
    if (isNaN(d.getTime())) return acc;
    const month = d.toISOString().slice(0, 7); // YYYY-MM
    if (!acc[month]) acc[month] = { income: 0, expense: 0 };
    const amount = safeAmount(t);
    if (t.type === "income") acc[month].income += amount;
    else acc[month].expense += amount;
    return acc;
  }, {});

  const sortedMonths = Object.keys(monthlyTotals).sort();
  const recentMonths = sortedMonths.slice(-6);

  let maxAbsNet = 1;
  recentMonths.forEach((m) => {
    const net = monthlyTotals[m].income - monthlyTotals[m].expense;
    if (Math.abs(net) > maxAbsNet) maxAbsNet = Math.abs(net);
  });

  const isEmpty = transactions.length === 0 && savingsGoals.length === 0;

  if (loading) {
    return (
      <main className="dashboard">
        <aside className="sidebar">
          <h2 className="logo">Pesa<span>Track</span></h2>
          <p className="menu-label">MAIN MENU</p>
          <nav>
            <a className="active" href="/">Dashboard</a>
            <a href="/transactions">Transactions</a>
            <a href="/budgets">Budgets</a>
            <a href="/savings-goals">Savings Goals</a>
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
              <h1>Dashboard</h1>
              <p>Welcome back! Here's your financial overview.</p>
            </div>
            <div className="profile">C</div>
          </header>
          <p>Loading your financial overview...</p>
        </section>
      </main>
    );
  }

  if (error) {
    return (
      <main className="dashboard">
        <aside className="sidebar">
          <h2 className="logo">Pesa<span>Track</span></h2>
          <p className="menu-label">MAIN MENU</p>
          <nav>
            <a className="active" href="/">Dashboard</a>
            <a href="/transactions">Transactions</a>
            <a href="/budgets">Budgets</a>
            <a href="/savings-goals">Savings Goals</a>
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
              <h1>Dashboard</h1>
              <p>Welcome back! Here's your financial overview.</p>
            </div>
            <div className="profile">C</div>
          </header>
          <p className="error-message">{error}</p>
          <p>Please ensure the backend is running on port 5000.</p>
        </section>
      </main>
    );
  }

  const netSign = netSavings >= 0 ? "+" : "-";

  return (
    <main className="dashboard">
      <aside className="sidebar">
        <h2 className="logo">Pesa<span>Track</span></h2>
        <p className="menu-label">MAIN MENU</p>
        <nav>
          <a className="active" href="/">Dashboard</a>
          <a href="/transactions">Transactions</a>
          <a href="/budgets">Budgets</a>
          <a href="/savings-goals">Savings Goals</a>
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
            <h1>Dashboard</h1>
            <p>Welcome back! Here's your financial overview.</p>
          </div>
          <div className="profile">C</div>
        </header>

        {/* Balance / net position card */}
        <Card className="balance-card">
          <p>Total Balance</p>
          <h2>
            {netSign} KSh{" "}
            {Math.abs(netSavings).toLocaleString("en-KE")}.00
          </h2>
          <span>Net position from real transaction data</span>
        </Card>

        {/* Financial summary cards */}
        <section className="stats">
          <StatCard
            label="Total Income"
            value={`+ KSh ${totalIncome.toLocaleString("en-KE")}`}
            caption="From transactions"
          />
          <StatCard
            label="Total Expenses"
            value={`- KSh ${totalExpenses.toLocaleString("en-KE")}`}
            caption="From transactions"
          />
          <StatCard
            label="Net Savings"
            value={`${netSign} KSh ${Math.abs(netSavings).toLocaleString("en-KE")}`}
            caption="Income minus expenses"
          />
          <StatCard
            label="Savings Rate"
            value={`${savingsRate.toFixed(1)}%`}
            caption="Of income saved"
          />
        </section>

        {/* Financial activity visualization (CSS-based, real data) */}
        <section className="financial-activity card">
          <SectionHeader
            title="Financial Activity"
            action={
              <span className="stat-caption">
                Last {recentMonths.length} months &middot; real transaction data
              </span>
            }
          />
          <div className="activity-chart">
            {recentMonths.length > 0 ? (
              recentMonths.map((month) => {
                const { income, expense } = monthlyTotals[month];
                const net = income - expense;
                const height = maxAbsNet > 0 ? (Math.abs(net) / maxAbsNet) * 100 : 0;
                const d = new Date(`${month}-01`);
                const label = d.toLocaleDateString(undefined, { month: "short" });
                return (
                  <div key={month} className="activity-bar">
                    <div
                      className={`activity-bar-fill ${net >= 0 ? "income" : "expense"}`}
                      style={{ height: `${height}%` }}
                    />
                    <span className="activity-bar-label">{label}</span>
                    <span className="activity-bar-value">
                      {net >= 0 ? "+" : ""}KSh {Math.abs(net).toLocaleString("en-KE")}
                    </span>
                  </div>
                );
              })
            ) : (
              <p className="stat-caption" style={{ textAlign: "center", width: "100%" }}>
                No transaction activity yet.
              </p>
            )}
          </div>
        </section>

        {/* Savings overview */}
        <section className="savings-overview">
          <StatCard
            label="Savings Goals"
            value={savingsGoals.length.toString()}
            caption={`${completedGoals} completed`}
          />
          <StatCard
            label="Target Amount"
            value={`KSh ${totalSavingsTarget.toLocaleString("en-KE")}`}
            caption="Across all goals"
          />
          <StatCard
            label="Amount Saved"
            value={`KSh ${totalSavingsCurrent.toLocaleString("en-KE")}`}
            caption="Current contributions"
          />
          <StatCard
            label="Overall Progress"
            value={`${savingsProgress.toFixed(0)}%`}
            caption="Of target reached"
          />
          <div className="card" style={{ marginTop: 0 }}>
            <ProgressBar value={totalSavingsCurrent} max={totalSavingsTarget || 1} />
            <p className="savings-goal-progress-label">
              <span>Saved</span>
              <span>
                KSh {totalSavingsCurrent.toLocaleString("en-KE")} of KSh{" "}
                {totalSavingsTarget.toLocaleString("en-KE")}
              </span>
            </p>
          </div>
        </section>

        {/* Quick actions */}
        <section className="quick-actions card">
          <SectionHeader title="Quick Actions" />
          <div className="quick-actions-grid">
            <Button variant="outline" className="quick-action-btn" onClick={() => router.push("/transactions")}>
              <span className="quick-action-icon">+</span>
              <h3>Add Transaction</h3>
              <p>Record income or expense</p>
            </Button>
            <Button variant="outline" className="quick-action-btn" onClick={() => router.push("/budgets")}>
              <span className="quick-action-icon">&#128204;</span>
              <h3>Set Budget</h3>
              <p>Create spending limits</p>
            </Button>
            <Button variant="outline" className="quick-action-btn" onClick={() => router.push("/savings-goals")}>
              <span className="quick-action-icon">&#128177;</span>
              <h3>Savings Goal</h3>
              <p>Set a savings target</p>
            </Button>
          </div>
        </section>

        {/* Budget Overview — Stage 4 */}
        <section className="budget-overview">
          <SectionHeader title="Budget Overview" action={<a href="/budgets">Manage Budgets</a>} />

          {activeBudgets.length > 0 ? (
            <>
              <section className="stats">
                <StatCard
                  label="Total Budget"
                  value={`+ KSh ${totalBudgetLimits.toLocaleString("en-KE")}`}
                  caption="Across active budgets"
                />
                <StatCard
                  label="Budget Spending"
                  value={`- KSh ${totalBudgetSpent.toLocaleString("en-KE")}`}
                  caption="Unique transactions only"
                />
                <StatCard
                  label="Remaining Budget"
                  value={`${remainingBudget > 0 ? "+" : ""} KSh ${remainingBudget.toLocaleString("en-KE")}`}
                  caption="Limits minus spending"
                />
                <StatCard
                  label="Utilization"
                  value={`${budgetUtilization.toFixed(1)}%`}
                  caption={overspending > 0 ? "Over limit" : "Of budget used"}
                />
              </section>

              {overspending > 0 && (
                <div className="error-message" style={{ marginBottom: 20 }}>
                  Overspending&nbsp;KSh{" "}
                  {overspending.toLocaleString("en-KE")} across active budgets
                </div>
              )}

              <section className="budget-list">
                <h2>Individual Budget Progress</h2>
                {activeBudgets.map((budget) => {
                  // budget.spent is the server-computed value from GET /api/budgets
                  // (backend recomputes it via computeSpent() in budgetRoutes.js:143-176
                  // and overwrites the stored field at budgetRoutes.js:190-193).
                  // Do not calculate a competing individual spent value from transactions.
                  const percentage =
                    budget.limit > 0
                      ? (Number(budget.spent || 0) / Number(budget.limit)) * 100
                      : 0;
                  const isApproaching = percentage >= 80 && percentage < 100;
                  const isExceeded = percentage >= 100;
                  const spent = Number(budget.spent || 0);
                  const limit = Number(budget.limit || 0);

                  return (
                    <div className="budget-item" key={budget.id}>
                      <div className="budget-item-heading">
                        <h3>{budget.category}</h3>
                        <span
                          className={
                            isExceeded
                              ? "expense"
                              : isApproaching
                              ? "income"
                              : ""
                          }
                        >
                          {Math.round(percentage)}% used
                        </span>
                      </div>

                      <p>
                        KSh {spent.toLocaleString("en-KE")} spent of KSh{" "}
                        {limit.toLocaleString("en-KE")}
                      </p>

                      <div className="budget-progress">
                        <div style={{ width: `${Math.min(percentage, 100)}%` }} />
                      </div>

                      <p>
                        {isExceeded
                          ? `Over by KSh ${(spent - limit).toLocaleString(
                              "en-KE"
                            )}`
                          : `KSh ${Math.max(0, limit - spent).toLocaleString(
                              "en-KE"
                            )} remaining`}
                      </p>
                    </div>
                  );
                })}
              </section>
            </>
          ) : (
            <EmptyState
              title="No active budgets found."
              description={
                <>
                  Create budgets in the <a href="/budgets">Budgets</a> page to track
                  your spending limits here.
                </>
              }
            />
          )}
        </section>

        {isEmpty && (
          <EmptyState
            title="No financial records found."
            description={
              <>
                Add transactions or savings goals to see your overview.
              </>
            }
          />
        )}

        {/* Recent transactions */}
        <section className="transactions">
          <SectionHeader
            title="Recent Transactions"
            action={<Button variant="outline">View all</Button>}
          />

          {transactions.length === 0 ? (
            <p>
              No transactions found. Make sure the backend is running on port 5000.
            </p>
          ) : (
            transactions.map((transaction, index) => (
              <div className="transaction" key={index}>
                <div className="transaction-info">
                  <h3>{transaction.description}</h3>
                  <p>
                    {transaction.category} &middot; {formatDate(transaction.date)}
                  </p>
                </div>
                <strong
                  className={`transaction-amount ${transaction.type}`}
                >
                  {formatAmount(transaction.amount, transaction.type)}
                </strong>
              </div>
            ))
          )}
        </section>
      </section>
    </main>
  );
}
