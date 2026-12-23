
const express = require("express");
const router = express.Router();

// Access the live in-memory stores exposed by the existing route modules.
// Using getters (not direct array references) avoids staleness when the
// source arrays are reassigned by PUT/DELETE operations.
const transactionRouter = require("./transactionRoutes");
const savingsGoalRouter = require("./savingsGoalRoutes");

/**
 * Parse a date query parameter into a local Date.
 * Returns null when missing or invalid.
 */
function parseDateParam(value) {
  if (!value) return null;
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Normalize a date to the start of its local day (00:00:00.000).
 */
function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Normalize a date to the end of its local day (23:59:59.999).
 */
function endOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

// GET: Aggregated financial analytics for a date range.
// Query params: startDate (YYYY-MM-DD), endDate (YYYY-MM-DD) — both optional.
router.get("/", (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    const start = parseDateParam(startDate);
    const end = parseDateParam(endDate);

    // Validate date filters
    if (startDate && !start) {
      return res.status(400).json({
        success: false,
        message: "Invalid startDate. Use YYYY-MM-DD format.",
      });
    }
    if (endDate && !end) {
      return res.status(400).json({
        success: false,
        message: "Invalid endDate. Use YYYY-MM-DD format.",
      });
    }
    if (start && end && start > end) {
      return res.status(400).json({
        success: false,
        message: "startDate must be on or before endDate.",
      });
    }

    const startDay = start ? startOfDay(start) : null;
    const endDay = end ? endOfDay(end) : null;

    // Pull fresh data from the live transaction store
    const allTransactions = transactionRouter.getTransactions();

    // Filter transactions by the user's workspace
    const transactions = allTransactions.filter(
      (t) => t.workspaceId === req.user.workspaceId
    );

    // Filter transactions by the selected date range (inclusive)
    const filtered = transactions.filter((t) => {
      const d = new Date(t.date);
      if (startDay && d < startDay) return false;
      if (endDay && d > endDay) return false;
      return true;
    });

    const incomeTransactions = filtered.filter((t) => t.type === "income");
    const expenseTransactions = filtered.filter((t) => t.type === "expense");

    const totalIncome = incomeTransactions.reduce(
      (sum, t) => sum + Number(t.amount || 0),
      0
    );
    const totalExpenses = expenseTransactions.reduce(
      (sum, t) => sum + Number(t.amount || 0),
      0
    );
    const netSavings = totalIncome - totalExpenses;
    const savingsRate =
      totalIncome > 0 ? (netSavings / totalIncome) * 100 : 0;

    // Monthly trends: income vs expenses per month
    const monthlyMap = {};
    filtered.forEach((t) => {
      const d = new Date(t.date);
      const month = d.toISOString().slice(0, 7); // YYYY-MM
      if (!monthlyMap[month]) {
        monthlyMap[month] = { income: 0, expenses: 0 };
      }
      if (t.type === "income") {
        monthlyMap[month].income += Number(t.amount || 0);
      } else {
        monthlyMap[month].expenses += Number(t.amount || 0);
      }
    });
    const monthlyTrends = Object.entries(monthlyMap)
      .map(([month, data]) => ({
        month,
        income: data.income,
        expenses: data.expenses,
        netSavings: data.income - data.expenses,
      }))
      .sort((a, b) => a.month.localeCompare(b.month));

    // Spending breakdown by category (expenses only)
    const categoryMap = {};
    expenseTransactions.forEach((t) => {
      categoryMap[t.category] =
        (categoryMap[t.category] || 0) + Number(t.amount || 0);
    });
    const categoryBreakdown = Object.entries(categoryMap)
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount);
    const totalExpensed = categoryBreakdown.reduce((sum, c) => sum + c.amount, 0);
    categoryBreakdown.forEach((c) => {
      c.percentage =
        totalExpensed > 0 ? Math.round((c.amount / totalExpensed) * 100) : 0;
    });

    // Savings progress analysis (real savings-goal data)
    const allSavingsGoals = savingsGoalRouter.getSavingsGoals();

    // Filter savings goals by the user's workspace
    const savingsGoals = allSavingsGoals.filter(
      (g) => g.workspaceId === req.user.workspaceId
    );
    const totalTarget = savingsGoals.reduce(
      (sum, g) => sum + Number(g.targetAmount || 0),
      0
    );
    const totalSaved = savingsGoals.reduce(
      (sum, g) => sum + Number(g.currentAmount || 0),
      0
    );
    const remaining = Math.max(totalTarget - totalSaved, 0);
    const overallProgress =
      totalTarget > 0 ? Math.round((totalSaved / totalTarget) * 100) : 0;
    const activeCount = savingsGoals.filter((g) => g.status === "Active").length;
    const completedCount = savingsGoals.filter(
      (g) => g.status === "Completed"
    ).length;

    res.json({
      success: true,
      dateRange: {
        startDate: start ? start.toISOString() : null,
        endDate: end ? end.toISOString() : null,
      },
      overview: {
        totalIncome,
        totalExpenses,
        netSavings,
        savingsRate: Math.round(savingsRate * 100) / 100,
        incomeCount: incomeTransactions.length,
        expenseCount: expenseTransactions.length,
        transactionCount: filtered.length,
      },
      monthlyTrends,
      categoryBreakdown,
      savings: {
        totalTarget,
        totalSaved,
        remaining,
        overallProgress,
        activeCount,
        completedCount,
        goalCount: savingsGoals.length,
      },
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message || "Failed to generate analytics",
    });
  }
});

module.exports = router;
