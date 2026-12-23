
const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const { requireRole, canAccessRecord } = require("../middleware/rbacMiddleware");
const { saveData, ensureDataDir, withRollback } = require("../persistence");

// Persistent storage using JSON file. Data persists across backend restarts.
// Falls back to in-memory only if the file system is unavailable.
const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "savings-goals.json");

function loadData() {
  ensureDataDir(DATA_DIR);
  if (!fs.existsSync(DATA_FILE)) {
    return { savingsGoals: [], nextId: 1 };
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      savingsGoals: Array.isArray(parsed.savingsGoals) ? parsed.savingsGoals : [],
      nextId:
        typeof parsed.nextId === "number" && parsed.nextId > 0
          ? parsed.nextId
          : 1,
    };
  } catch (err) {
    // Corrupt or unreadable file: start fresh without crashing
    return { savingsGoals: [], nextId: 1 };
  }
}

const loaded = loadData();
let savingsGoals = loaded.savingsGoals;
let nextId = loaded.nextId;

const validCategories = [
  "Education",
  "Emergency Fund",
  "Business",
  "Travel",
  "Technology",
  "Personal",
  "Other",
];

function determineStatus(currentAmount, targetAmount) {
  return currentAmount >= targetAmount ? "Completed" : "Active";
}

// GET: Retrieve all savings goals (filtered by user's workspace)
router.get("/", (req, res) => {
  const userGoals = savingsGoals.filter(
    (g) => g.workspaceId === req.user.workspaceId
  );
  res.json({
    success: true,
    count: userGoals.length,
    savingsGoals: userGoals,
  });
});

// POST: Create a savings goal
router.post("/", requireRole("member"), (req, res) => {
  const {
    name,
    category,
    targetAmount,
    currentAmount,
    targetDate,
    description,
  } = req.body;

  // Validate name
  if (!name || typeof name !== "string" || !name.trim()) {
    return res.status(400).json({
      success: false,
      message: "Goal name is required",
    });
  }

  // Validate category
  if (!category || !validCategories.includes(category)) {
    return res.status(400).json({
      success: false,
      message: "Invalid category. Must be one of: " + validCategories.join(", "),
    });
  }

  // Validate target amount
  if (
    targetAmount === undefined ||
    targetAmount === null ||
    typeof targetAmount !== "number" ||
    !Number.isFinite(targetAmount) ||
    targetAmount <= 0
  ) {
    return res.status(400).json({
      success: false,
      message: "Target amount must be a positive number",
    });
  }

  // Validate current amount
  if (
    currentAmount === undefined ||
    currentAmount === null ||
    typeof currentAmount !== "number" ||
    !Number.isFinite(currentAmount) ||
    currentAmount < 0
  ) {
    return res.status(400).json({
      success: false,
      message: "Current amount must be a non-negative number",
    });
  }

  // Validate target date
  if (!targetDate || typeof targetDate !== "string") {
    return res.status(400).json({
      success: false,
      message: "Target completion date is required",
    });
  }

  const parsedDate = new Date(targetDate);
  if (isNaN(parsedDate.getTime())) {
    return res.status(400).json({
      success: false,
      message: "Invalid target date",
    });
  }

  // Validate description (optional)
  let cleanDescription = "";
  if (description !== undefined && description !== null) {
    if (typeof description !== "string") {
      return res.status(400).json({
        success: false,
        message: "Description must be a string",
      });
    }
    cleanDescription = description.trim();
  }

  const status = determineStatus(currentAmount, targetAmount);

  const goal = {
    id: nextId,
    name: name.trim(),
    category,
    targetAmount,
    currentAmount,
    targetDate: parsedDate.toISOString(),
    description: cleanDescription,
    status,
    workspaceId: req.user.workspaceId,
    createdBy: req.user.userId,
    createdAt: new Date().toISOString(),
  };

  const previous = {
    nextId,
    length: savingsGoals.length,
    restore() {
      savingsGoals.pop();
      nextId = previous.nextId;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        nextId++;
        savingsGoals.push(goal);
      },
      () => saveData(DATA_FILE, { savingsGoals, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.status(201).json({
    success: true,
    message: "Savings goal created successfully",
    savingsGoal: goal,
  });
});

// PUT: Update a savings goal
router.put("/:id", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const goal = savingsGoals.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!goal) {
    return res.status(404).json({
      success: false,
      message: "Savings goal not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may edit any workspace goal; members only their own.
  if (!canAccessRecord(goal, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to edit this savings goal",
    });
  }

  const previous = {
    record: { ...goal },
    restore() {
      Object.assign(goal, previous.record);
    },
  };

  const {
    name,
    category,
    targetAmount,
    currentAmount,
    targetDate,
    description,
  } = req.body;

  if (name !== undefined) {
    if (typeof name !== "string" || !name.trim()) {
      return res.status(400).json({
        success: false,
        message: "Goal name cannot be empty",
      });
    }
    goal.name = name.trim();
  }

  if (category !== undefined) {
    if (!validCategories.includes(category)) {
      return res.status(400).json({
        success: false,
        message: "Invalid category",
      });
    }
    goal.category = category;
  }

  if (targetAmount !== undefined) {
    if (
      typeof targetAmount !== "number" ||
      !Number.isFinite(targetAmount) ||
      targetAmount <= 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Target amount must be a positive number",
      });
    }
    goal.targetAmount = targetAmount;
  }

  if (currentAmount !== undefined) {
    if (
      typeof currentAmount !== "number" ||
      !Number.isFinite(currentAmount) ||
      currentAmount < 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Current amount must be a non-negative number",
      });
    }
    goal.currentAmount = currentAmount;
  }

  if (targetDate !== undefined) {
    if (typeof targetDate !== "string") {
      return res.status(400).json({
        success: false,
        message: "Target date must be a string",
      });
    }
    const parsedDate = new Date(targetDate);
    if (isNaN(parsedDate.getTime())) {
      return res.status(400).json({
        success: false,
        message: "Invalid target date",
      });
    }
    goal.targetDate = parsedDate.toISOString();
  }

  if (description !== undefined) {
    if (typeof description !== "string") {
      return res.status(400).json({
        success: false,
        message: "Description must be a string",
      });
    }
    goal.description = description.trim();
  }

  // Recalculate status based on amounts
  goal.status = determineStatus(goal.currentAmount, goal.targetAmount);
  try {
    saveData(DATA_FILE, { savingsGoals, nextId });
  } catch (err) {
    previous.restore();
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Savings goal updated successfully",
    savingsGoal: goal,
  });
});

// Expose live store for analytics aggregation (avoids array-rebind staleness)
router.getSavingsGoals = () => savingsGoals;

// DELETE: Remove a savings goal
router.delete("/:id", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const goal = savingsGoals.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!goal) {
    return res.status(404).json({
      success: false,
      message: "Savings goal not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may delete any workspace goal; members only their own.
  if (!canAccessRecord(goal, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to delete this savings goal",
    });
  }

  const previous = {
    savingsGoals,
    restore() {
      savingsGoals = previous.savingsGoals;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        savingsGoals = savingsGoals.filter((item) => item.id !== id);
      },
      () => saveData(DATA_FILE, { savingsGoals, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Savings goal deleted successfully",
  });
});

// POST: Add money/contribution to a savings goal
router.post("/:id/contributions", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const goal = savingsGoals.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!goal) {
    return res.status(404).json({
      success: false,
      message: "Savings goal not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may contribute to any workspace goal; members only to their own.
  // Viewers are blocked by requireRole above.
  if (!canAccessRecord(goal, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to contribute to this savings goal",
    });
  }

  const { amount } = req.body;

  if (
    amount === undefined ||
    amount === null ||
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    return res.status(400).json({
      success: false,
      message: "Contribution amount must be a positive number",
    });
  }

  const previous = {
    currentAmount: goal.currentAmount,
    status: goal.status,
    restore() {
      goal.currentAmount = previous.currentAmount;
      goal.status = previous.status;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        goal.currentAmount += amount;
        goal.status = determineStatus(goal.currentAmount, goal.targetAmount);
      },
      () => saveData(DATA_FILE, { savingsGoals, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Contribution added successfully",
    savingsGoal: goal,
  });
});

/**
 * Reset in-memory savings goal state for testing.
 * Replaces the savingsGoals array and nextId counter with test data.
 * Does not touch persistent JSON files.
 */
router.resetTestState = (newGoals, newNextId) => {
  savingsGoals = newGoals;
  nextId = newNextId;
};

module.exports = router;
