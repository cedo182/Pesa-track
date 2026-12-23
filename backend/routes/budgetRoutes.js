
const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const { requireRole, canAccessRecord } = require("../middleware/rbacMiddleware");
const { saveData, ensureDataDir, withRollback } = require("../persistence");
const transactionRouter = require("./transactionRoutes");

// Persistent storage using JSON file. Data persists across backend restarts.
// Falls back to in-memory only if the file system is unavailable.
const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "budgets.json");

function loadData() {
  ensureDataDir(DATA_DIR);
  if (!fs.existsSync(DATA_FILE)) {
    return { budgets: [], nextId: 1 };
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      budgets: Array.isArray(parsed.budgets) ? parsed.budgets : [],
      nextId:
        typeof parsed.nextId === "number" && parsed.nextId > 0
          ? parsed.nextId
          : 1,
    };
  } catch (err) {
    // Corrupt or unreadable file: start fresh without crashing
    return { budgets: [], nextId: 1 };
  }
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function endOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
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

function normalizeCategory(category) {
  return category.trim().toLowerCase();
}

function effectiveRange(budget) {
  if (budget.period === "weekly") {
    const range = getCurrentWeekRange();
    return { start: range.start, end: range.end };
  }
  if (budget.period === "monthly") {
    const range = getCurrentMonthRange();
    return { start: range.start, end: range.end };
  }
  if (budget.period === "custom" && budget.startDate && budget.endDate) {
    return {
      start: startOfDay(new Date(budget.startDate)),
      end: endOfDay(new Date(budget.endDate)),
    };
  }
  // Legacy budgets without period/dates: unbounded/all-time
  return { start: null, end: null };
}

function rangesOverlap(rangeA, rangeB) {
  // Unbounded ranges overlap everything
  if (
    (rangeA.start === null || rangeA.end === null) ||
    (rangeB.start === null || rangeB.end === null)
  ) {
    return true;
  }
  return rangeA.start <= rangeB.end && rangeB.start <= rangeA.end;
}

function findConflicts(budget, allBudgets) {
  return allBudgets
    .filter((b) => b.id !== budget.id)
    .filter((b) => b.workspaceId === budget.workspaceId)
    .filter((b) => b.isActive !== false)
    .filter(
      (b) => normalizeCategory(b.category) === normalizeCategory(budget.category)
    )
    .filter((b) => rangesOverlap(effectiveRange(b), effectiveRange(budget)))
    .map((b) => b.id);
}

/**
 * Compute actual spending for a budget from matching expense transactions.
 * Read-derived only — never persisted back to JSON.
 *
 * Matching rules:
 *   - transaction.type === "expense"
 *   - transaction.category === budget.category
 *   - transaction.workspaceId === budget.workspaceId
 *   - transaction date within the budget's period window
 *
 * Period windows:
 *   - custom:   startDate to endDate, inclusive
 *   - weekly:   Monday through Sunday of the current week
 *   - monthly:  first through last day of the current month
 *   - legacy/none: all-time matching history
 *
 * Inactive budgets return 0.
 */
function computeSpent(budget, allTransactions) {
  if (budget.isActive === false) return 0;

  const weekRange = getCurrentWeekRange();
  const monthRange = getCurrentMonthRange();

  return allTransactions
    .filter((t) => {
      if (t.type !== "expense") return false;
      if (normalizeCategory(t.category) !== normalizeCategory(budget.category)) return false;
      if (t.workspaceId !== budget.workspaceId) return false;

      const tDate = new Date(t.date);
      if (isNaN(tDate.getTime())) return false;

      if (budget.period === "custom" && budget.startDate && budget.endDate) {
        const start = startOfDay(new Date(budget.startDate));
        const end = endOfDay(new Date(budget.endDate));
        return tDate >= start && tDate <= end;
      }

      if (budget.period === "weekly") {
        return tDate >= weekRange.start && tDate <= weekRange.end;
      }

      if (budget.period === "monthly") {
        return tDate >= monthRange.start && tDate <= monthRange.end;
      }

      // Legacy budgets without period/dates: count all matching history
      return true;
    })
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);
}

const loaded = loadData();
let budgets = loaded.budgets;
let nextId = loaded.nextId;

// GET: Retrieve all budgets (filtered by user's workspace)
// spent is computed server-side from matching expense transactions and is
// authoritative on reads — the stored spent field is never trusted.
router.get("/", (req, res) => {
  const userBudgets = budgets.filter(
    (b) => b.workspaceId === req.user.workspaceId
  );
  const allTransactions = transactionRouter.getTransactions();
  const result = userBudgets.map((b) => ({
    ...b,
    spent: computeSpent(b, allTransactions),
  }));
  res.json({
    success: true,
    count: result.length,
    budgets: result,
  });
});

// POST: Create a budget
router.post("/", requireRole("member"), (req, res) => {
  const { category, limit, spent, period, startDate, endDate, isActive } = req.body;

  // Validate category
  if (!category || typeof category !== "string" || !category.trim()) {
    return res.status(400).json({
      success: false,
      message: "Budget category is required",
    });
  }

  // Validate limit
  if (
    limit === undefined ||
    limit === null ||
    typeof limit !== "number" ||
    !Number.isFinite(limit) ||
    limit <= 0
  ) {
    return res.status(400).json({
      success: false,
      message: "Monthly limit must be a positive number",
    });
  }

  // Validate spent (optional — computed server-side, not required from client)
  if (spent !== undefined && spent !== null) {
    if (typeof spent !== "number" || !Number.isFinite(spent) || spent < 0) {
      return res.status(400).json({
        success: false,
        message: "Amount spent must be a non-negative number",
      });
    }
  }

  // Validate period
  const validPeriods = ["weekly", "monthly", "custom"];
  const budgetPeriod = period === undefined || period === null ? "monthly" : period;
  if (!validPeriods.includes(budgetPeriod)) {
    return res.status(400).json({
      success: false,
      message: "Period must be one of: weekly, monthly, custom",
    });
  }

  // Validate date range for custom periods
  let parsedStart = null;
  let parsedEnd = null;
  if (startDate !== undefined && startDate !== null && startDate !== "") {
    parsedStart = new Date(startDate);
    if (isNaN(parsedStart.getTime())) {
      return res.status(400).json({
        success: false,
        message: "Invalid start date",
      });
    }
  }
  if (endDate !== undefined && endDate !== null && endDate !== "") {
    parsedEnd = new Date(endDate);
    if (isNaN(parsedEnd.getTime())) {
      return res.status(400).json({
        success: false,
        message: "Invalid end date",
      });
    }
  }
  if (parsedStart && parsedEnd && parsedStart > parsedEnd) {
    return res.status(400).json({
      success: false,
      message: "Start date must be on or before end date",
    });
  }

  // Custom period requires both dates
  if (budgetPeriod === "custom" && (!parsedStart || !parsedEnd)) {
    return res.status(400).json({
      success: false,
      message: "Custom period requires both start date and end date",
    });
  }

  // Duplicate prevention: reject if an active budget with the same normalized
  // category already exists in the same workspace with an overlapping period.
  const proposedBudget = {
    id: undefined,
    category: category.trim(),
    limit,
    period: budgetPeriod,
    startDate: parsedStart ? parsedStart.toISOString() : null,
    endDate: parsedEnd ? parsedEnd.toISOString() : null,
    isActive: isActive === undefined || isActive === null ? true : Boolean(isActive),
    workspaceId: req.user.workspaceId,
  };

  const existingConflicts = findConflicts(proposedBudget, budgets);
  if (existingConflicts.length > 0) {
    return res.status(409).json({
      success: false,
      message: "An active budget for this category already exists for an overlapping period.",
    });
  }

  const budget = {
    id: nextId,
    category: category.trim(),
    limit,
    spent: typeof spent === "number" && Number.isFinite(spent) ? spent : 0,
    period: budgetPeriod,
    startDate: parsedStart ? parsedStart.toISOString() : null,
    endDate: parsedEnd ? parsedEnd.toISOString() : null,
    isActive: isActive === undefined || isActive === null ? true : Boolean(isActive),
    workspaceId: req.user.workspaceId,
    createdBy: req.user.userId,
    createdAt: new Date().toISOString(),
  };

  const previous = {
    nextId,
    length: budgets.length,
    restore() {
      budgets.pop();
      nextId = previous.nextId;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        nextId++;
        budgets.push(budget);
      },
      () => saveData(DATA_FILE, { budgets, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.status(201).json({
    success: true,
    message: "Budget created successfully",
    budget,
  });
});

// PUT: Update a budget
router.put("/:id", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const budget = budgets.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!budget) {
    return res.status(404).json({
      success: false,
      message: "Budget not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may edit any workspace budget; members only their own.
  if (!canAccessRecord(budget, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to edit this budget",
    });
  }

  const { category, limit, spent, period, startDate, endDate, isActive } = req.body;

  // --- Validate proposed values without mutating the stored record ---

  let proposedCategory = budget.category;
  if (category !== undefined) {
    if (typeof category !== "string" || !category.trim()) {
      return res.status(400).json({
        success: false,
        message: "Category cannot be empty",
      });
    }
    proposedCategory = category.trim();
  }

  let proposedLimit = budget.limit;
  if (limit !== undefined) {
    if (
      typeof limit !== "number" ||
      !Number.isFinite(limit) ||
      limit <= 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Monthly limit must be a positive number",
      });
    }
    proposedLimit = limit;
  }

  // Note: spent is computed server-side on reads and is not updatable via PUT.

  let proposedPeriod = budget.period;
  if (period !== undefined) {
    const validPeriods = ["weekly", "monthly", "custom"];
    if (!validPeriods.includes(period)) {
      return res.status(400).json({
        success: false,
        message: "Period must be one of: weekly, monthly, custom",
      });
    }
    proposedPeriod = period;
  }

  let proposedStartDate = budget.startDate;
  let proposedEndDate = budget.endDate;

  if (startDate !== undefined && startDate !== null && startDate !== "") {
    const ps = new Date(startDate);
    if (isNaN(ps.getTime())) {
      return res.status(400).json({
        success: false,
        message: "Invalid start date",
      });
    }
    proposedStartDate = ps.toISOString();
  }

  if (endDate !== undefined && endDate !== null && endDate !== "") {
    const pe = new Date(endDate);
    if (isNaN(pe.getTime())) {
      return res.status(400).json({
        success: false,
        message: "Invalid end date",
      });
    }
    proposedEndDate = pe.toISOString();
  }

  const psObj = proposedStartDate ? new Date(proposedStartDate) : null;
  const peObj = proposedEndDate ? new Date(proposedEndDate) : null;
  if (psObj && peObj && psObj > peObj) {
    return res.status(400).json({
      success: false,
      message: "Start date must be on or before end date",
    });
  }

  if (proposedPeriod === "custom" && (!psObj || !peObj)) {
    return res.status(400).json({
      success: false,
      message: "Custom period requires both start date and end date",
    });
  }

  let proposedIsActive = budget.isActive;
  if (isActive !== undefined) {
    proposedIsActive = Boolean(isActive);
  }

  // --- Build proposed budget state ---
  const proposedBudget = {
    id: budget.id,
    category: proposedCategory,
    limit: proposedLimit,
    period: proposedPeriod,
    startDate: proposedStartDate,
    endDate: proposedEndDate,
    isActive: proposedIsActive,
    workspaceId: budget.workspaceId,
    createdBy: budget.createdBy,
    createdAt: budget.createdAt,
  };

  // --- Grandfathering: allow edits that do not introduce new conflicts ---
  const preExistingConflicts = findConflicts(budget, budgets);
  const postEditConflicts = findConflicts(proposedBudget, budgets);

  const newConflicts = postEditConflicts.filter(
    (conflictId) => !preExistingConflicts.includes(conflictId)
  );
  if (newConflicts.length > 0) {
    return res.status(409).json({
      success: false,
      message: "An active budget for this category already exists for an overlapping period.",
    });
  }

  // --- Apply changes ---
  const previous = {
    record: { ...budget },
    restore() {
      Object.assign(budget, previous.record);
    },
  };

  try {
    withRollback(
      previous,
      () => {
        budget.category = proposedCategory;
        budget.limit = proposedLimit;
        budget.period = proposedPeriod;
        budget.startDate = proposedStartDate;
        budget.endDate = proposedEndDate;
        budget.isActive = proposedIsActive;
      },
      () => saveData(DATA_FILE, { budgets, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Budget updated successfully",
    budget,
  });
});

// Expose live store for potential analytics aggregation
router.getBudgets = () => budgets;

// --- Test exports (do not affect production behavior) ---
router.normalizeCategory = normalizeCategory;
router.effectiveRange = effectiveRange;
router.rangesOverlap = rangesOverlap;
router.findConflicts = findConflicts;
router.computeSpent = computeSpent;

/**
 * Reset in-memory budget state for testing.
 * Replaces the budgets array and nextId counter with test data.
 * Does not touch persistent JSON files.
 */
router.resetTestState = (newBudgets, newNextId) => {
  budgets = newBudgets;
  nextId = newNextId;
};

// DELETE: Remove a budget
router.delete("/:id", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const budget = budgets.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!budget) {
    return res.status(404).json({
      success: false,
      message: "Budget not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may delete any workspace budget; members only their own.
  if (!canAccessRecord(budget, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to delete this budget",
    });
  }

  const previous = {
    budgets,
    restore() {
      budgets = previous.budgets;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        budgets = budgets.filter((item) => item.id !== id);
      },
      () => saveData(DATA_FILE, { budgets, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Budget deleted successfully",
  });
});

module.exports = router;
