"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { drawBarChart, drawLineChart, drawDonutChart } from "./charts";
import { useAuth } from "../lib/auth";
import { LogoutButton } from "../components/LogoutButton";

const API = (process.env.NEXT_PUBLIC_API_URL || "") + "/api/analytics";

const FILTERS = [
  { label: "This Month", value: "this-month" },
  { label: "Last Month", value: "last-month" },
  { label: "Last 3 Months", value: "last-3-months" },
  { label: "This Year", value: "this-year" },
  { label: "Custom Range", value: "custom" },
];

function parseYMD(value) {
  if (!value) return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

function formatDateForApi(d) {
  return d.toISOString().slice(0, 10);
}

function computeRange(value, customStart, customEnd) {
  const now = new Date();
  now.setHours(0, 0, 0, 0);

  let start, end;

  switch (value) {
    case "this-month": {
      start = new Date(now.getFullYear(), now.getMonth(), 1);
      end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      end.setHours(23, 59, 59, 999);
      break;
    }
    case "last-month": {
      start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      end = new Date(now.getFullYear(), now.getMonth(), 0);
      end.setHours(23, 59, 59, 999);
      break;
    }
    case "last-3-months": {
      start = new Date(now.getFullYear(), now.getMonth() - 2, 1);
      end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      end.setHours(23, 59, 59, 999);
      break;
    }
    case "this-year": {
      start = new Date(now.getFullYear(), 0, 1);
      end = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
      break;
    }
    case "custom": {
      const cs = customStart ? parseYMD(customStart) : null;
      const ce = customEnd ? parseYMD(customEnd) : null;
      if (!cs || !ce) return null;
      start = cs;
      end = ce;
      end.setHours(23, 59, 59, 999);
      break;
    }
    default: {
      start = new Date(now.getFullYear(), now.getMonth(), 1);
      end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      end.setHours(23, 59, 59, 999);
    }
  }

  if (start > end) return null;
  return { start: formatDateForApi(start), end: formatDateForApi(end) };
}

export default function AnalyticsPage() {
  const { isAuthenticated, loading: authLoading, apiFetch } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("this-month");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const router = useRouter();

  const fetchAnalytics = useCallback(async () => {
    const range = computeRange(filter, customStart, customEnd);
    if (!range) {
      setError("Invalid date range: start date must be on or before end date.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    try {
      const res = await apiFetch(`${API}?startDate=${range.start}&endDate=${range.end}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed to load analytics");
      const json = await res.json();
      setData(json);
    } catch (err) {
      setError(err.message || "Failed to load analytics");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [filter, customStart, customEnd, apiFetch]);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics]);

  // Redirect to login if not authenticated (once auth state is known)
  useEffect(() => {
    if (authLoading) return;
    if (!isAuthenticated) {
      router.push("/login");
    }
  }, [authLoading, isAuthenticated, router]);

  const overview = data ? data.overview : null;
  const monthlyTrends = data ? data.monthlyTrends : [];
  const categoryBreakdown = data ? data.categoryBreakdown : [];
  const savings = data ? data.savings : null;

  // Render charts whenever data is available.
  // This hook is placed before any conditional return so the order of Hooks
  // stays identical across every render (React Hooks rules).
  useEffect(() => {
    if (!data) return;

    const labels = monthlyTrends.map((m) => m.month);
    const incomeData = monthlyTrends.map((m) => m.income);
    const expenseData = monthlyTrends.map((m) => m.expenses);

    drawBarChart("incomeVsExpenses", labels, incomeData, expenseData);
    drawLineChart("monthlyTrends", labels, incomeData, expenseData);
    drawDonutChart(
      "categoryBreakdown",
      categoryBreakdown.map((c) => ({
        category: c.category,
        amount: c.amount,
        percentage: c.percentage,
      })),
      overview ? overview.totalExpenses : 0
    );
  }, [data, monthlyTrends, categoryBreakdown, overview]);

  if (authLoading) {
    return (
      <main className="analytics-page">
        <p>Loading...</p>
      </main>
    );
  }
  if (!isAuthenticated) {
    return null;
  }

  const isEmpty = data && overview.transactionCount === 0 && savings.goalCount === 0;

  return (
    <main className="analytics-page">
      <aside className="sidebar">
        <h2 className="logo">Pesa<span>Track</span></h2>
        <p className="menu-label">MAIN MENU</p>
        <nav>
          <a href="/">Dashboard</a>
          <a href="/transactions">Transactions</a>
          <a href="/budgets">Budgets</a>
          <a href="/savings-goals">Savings Goals</a>
          <a className="active" href="/analytics">Analytics</a>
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
            <h1>Financial Analytics</h1>
            <p>Insights into your income, spending and savings.</p>
          </div>
        </header>

        {error && (
          <div className="error-banner">
            {error}
            <button onClick={() => setError("")}>&times;</button>
          </div>
        )}

        {/* Date filters */}
        <section className="filter-section">
          <div className="filter-pills">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                onClick={() => {
                  setFilter(f.value);
                  if (f.value !== "custom") {
                    setCustomStart("");
                    setCustomEnd("");
                  }
                }}
                className={`filter-pill ${filter === f.value ? "active" : ""}`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {filter === "custom" && (
            <div className="custom-range">
              <label>From</label>
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
              />
              <label>To</label>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
              />
            </div>
          )}
        </section>

        {loading && <p>Loading analytics...</p>}

        {!loading && data && (
          <>
            {/* Overview stats */}
            <section className="stats">
              <div className="stat-card">
                <p>Total Income</p>
                <h2 className="income">+ KSh {overview.totalIncome.toLocaleString("en-KE")}</h2>
                <span>{overview.incomeCount} transactions</span>
              </div>
              <div className="stat-card">
                <p>Total Expenses</p>
                <h2 className="expense">- KSh {overview.totalExpenses.toLocaleString("en-KE")}</h2>
                <span>{overview.expenseCount} transactions</span>
              </div>
              <div className="stat-card">
                <p>Net Savings</p>
                <h2 className={overview.netSavings >= 0 ? "income" : "expense"}>
                  {overview.netSavings >= 0 ? "+" : "-"} KSh {Math.abs(overview.netSavings).toLocaleString("en-KE")}
                </h2>
                <span>Income minus expenses</span>
              </div>
              <div className="stat-card">
                <p>Savings Rate</p>
                <h2>{overview.savingsRate.toFixed(1)}%</h2>
                <span>Of income saved</span>
              </div>
            </section>

            {/* Income vs Expenses chart */}
            <section className="chart-section">
              <div className="chart-card">
                <h2>Income vs Expenses</h2>
                <canvas id="incomeVsExpenses" />
              </div>
            </section>

            {/* Monthly trends */}
            <section className="chart-section">
              <div className="chart-card">
                <h2>Monthly Financial Trends</h2>
                <canvas id="monthlyTrends" />
              </div>
            </section>

            {/* Spending breakdown */}
            <section className="chart-section">
              <div className="chart-card">
                <h2>Spending Breakdown by Category</h2>
                <canvas id="categoryBreakdown" />
              </div>
            </section>

            {/* Savings progress */}
            <section className="savings-section">
              <div className="progress-card">
                <h2>Savings Progress Analysis</h2>
                <div className="savings-grid">
                  <div className="stat-card">
                    <p>Total Target</p>
                    <h2>KSh {savings.totalTarget.toLocaleString("en-KE")}</h2>
                    <span>Across {savings.goalCount} goals</span>
                  </div>
                  <div className="stat-card">
                    <p>Total Saved</p>
                    <h2 className="income">KSh {savings.totalSaved.toLocaleString("en-KE")}</h2>
                    <span>Currently saved</span>
                  </div>
                  <div className="stat-card">
                    <p>Remaining</p>
                    <h2 className="expense">KSh {savings.remaining.toLocaleString("en-KE")}</h2>
                    <span>Left to reach targets</span>
                  </div>
                  <div className="stat-card">
                    <p>Overall Progress</p>
                    <h2>{savings.overallProgress}%</h2>
                    <span>{savings.completedCount} completed · {savings.activeCount} active</span>
                  </div>
                </div>
                <div className="progress-bar-container">
                  <div className="progress-bar">
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.min(savings.overallProgress, 100)}%` }}
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* Financial report summary */}
            <section className="report-section">
              <div className="report-card">
                <h2>Financial Report</h2>
                <p>
                  Over the selected period, you earned <strong>KSh {overview.totalIncome.toLocaleString("en-KE")}</strong>
                  and spent <strong>KSh {overview.totalExpenses.toLocaleString("en-KE")}</strong>,
                  resulting in net savings of <strong className={overview.netSavings >= 0 ? "income" : "expense"}>
                    {overview.netSavings >= 0 ? "+ KSh" : "- KSh"} {Math.abs(overview.netSavings).toLocaleString("en-KE")}
                  </strong>.
                </p>
                <p>
                  Your savings rate is <strong>{overview.savingsRate.toFixed(1)}%</strong>.
                  {overview.savingsRate >= 20
                    ? "That's a healthy savings rate."
                    : overview.savingsRate >= 0
                    ? "Consider increasing your savings rate to build a stronger buffer."
                    : "You spent more than you earned this period — review your top spending categories below."}
                </p>
                {categoryBreakdown.length > 0 && (
                  <>
                    <p>
                      Your largest expense category was{" "}
                      <strong>{categoryBreakdown[0].category}</strong>{" "}
                      (KSh {categoryBreakdown[0].amount.toLocaleString("en-KE")},{" "}
                      {categoryBreakdown[0].percentage}% of spending).
                    </p>
                    <p>
                      Total savings goals: <strong>{savings.goalCount}</strong> •{" "}
                      Completed: <strong>{savings.completedCount}</strong> • Active:{" "}
                      <strong>{savings.activeCount}</strong>.
                    </p>
                  </>
                )}
              </div>
            </section>

            {isEmpty && (
              <div className="empty-state">
                <p>No financial records found for this period.</p>
                <p>Add transactions or savings goals to see analytics.</p>
              </div>
            )}
          </>
        )}
      </section>
    </main>
  );
}
