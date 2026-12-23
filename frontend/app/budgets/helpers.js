function normalizeCategory(category) {
  return category.trim().toLowerCase();
}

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

function computeDeduplicatedSpent(budgets, transactions) {
  const activeBudgets = budgets.filter((b) => b.isActive !== false);
  const weekRange = getCurrentWeekRange();
  const monthRange = getCurrentMonthRange();

  return transactions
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
}

function computeTotalBudgetLimits(budgets) {
  const activeBudgets = budgets.filter((b) => b.isActive !== false);
  return activeBudgets.reduce((sum, b) => sum + Number(b.limit || 0), 0);
}

export {
  normalizeCategory,
  startOfDay,
  endOfDay,
  getCurrentWeekRange,
  getCurrentMonthRange,
  computeDeduplicatedSpent,
  computeTotalBudgetLimits,
};
