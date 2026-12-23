
const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const { requireRole, canAccessRecord } = require("../middleware/rbacMiddleware");
const { saveData, ensureDataDir, withRollback } = require("../persistence");

// Persistent storage using JSON file. Data persists across backend restarts.
// Falls back to in-memory only if the file system is unavailable.
const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "transactions.json");

function loadData() {
  ensureDataDir(DATA_DIR);
  if (!fs.existsSync(DATA_FILE)) {
    return { transactions: [], nextId: 1 };
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
      nextId:
        typeof parsed.nextId === "number" && parsed.nextId > 0
          ? parsed.nextId
          : 1,
    };
  } catch (err) {
    // Corrupt or unreadable file: start fresh without crashing
    return { transactions: [], nextId: 1 };
  }
}

function transactionsAreEquivalent(existing, proposed) {
  if (existing.type !== proposed.type) return false;
  if (existing.amount !== proposed.amount) return false;
  if (existing.description !== proposed.description.trim()) return false;
  if (existing.category !== proposed.category.trim()) return false;
  if (proposed.date !== undefined && existing.date !== proposed.date) return false;
  return true;
}

const loaded = loadData();
let transactions = loaded.transactions;
let nextId = loaded.nextId;

// GET: Retrieve all transactions (filtered by user's workspace)
router.get("/", (req, res) => {
  const userTransactions = transactions.filter(
    (t) => t.workspaceId === req.user.workspaceId
  );
  res.json({
    success: true,
    count: userTransactions.length,
    transactions: userTransactions,
  });
});

// POST: Create a transaction
router.post("/", requireRole("member"), (req, res) => {
  const { type, description, category, amount, date, idempotencyKey } = req.body;

  if (!["income", "expense"].includes(type)) {
    return res.status(400).json({
      success: false,
      message: "Type must be income or expense",
    });
  }

  if (
    !description ||
    !category ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  ) {
    return res.status(400).json({
      success: false,
      message: "Provide a description, category and positive whole-number amount",
    });
  }

  // Validate optional idempotency key (undefined/null/empty = no key).
  let effectiveKey = null;
  if (idempotencyKey !== undefined && idempotencyKey !== null && idempotencyKey !== "") {
    if (typeof idempotencyKey !== "string") {
      return res.status(400).json({
        success: false,
        message: "Idempotency key must be a string",
      });
    }
    if (idempotencyKey.length > 128) {
      return res.status(400).json({
        success: false,
        message: "Idempotency key must be at most 128 characters",
      });
    }
    effectiveKey = idempotencyKey;
  }

  // Check for an existing idempotency key before generating a new ID.
  // Uniqueness is scoped by workspaceId + idempotencyKey.
  if (effectiveKey) {
    const existing = transactions.find(
      (t) => t.workspaceId === req.user.workspaceId && t.idempotencyKey === effectiveKey
    );
    if (existing) {
      if (transactionsAreEquivalent(existing, { type, description, category, amount, date })) {
        return res.status(201).json({
          success: true,
          message: "Transaction created successfully",
          transaction: existing,
        });
      }
      return res.status(409).json({
        success: false,
        message: "Idempotency key already used with a different transaction",
      });
    }
  }

  const transaction = {
    id: nextId,
    type,
    description: description.trim(),
    category: category.trim(),
    amount,
    date: date || new Date().toISOString(),
    createdAt: new Date().toISOString(),
    workspaceId: req.user.workspaceId,
    createdBy: req.user.userId,
  };

  if (effectiveKey) {
    transaction.idempotencyKey = effectiveKey;
  }

  const previous = {
    nextId,
    length: transactions.length,
    restore() {
      transactions.pop();
      nextId = previous.nextId;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        nextId++;
        transactions.push(transaction);
      },
      () => saveData(DATA_FILE, { transactions, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.status(201).json({
    success: true,
    message: "Transaction created successfully",
    transaction,
  });
});

// PUT: Update a transaction
router.put("/:id", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const transaction = transactions.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!transaction) {
    return res.status(404).json({
      success: false,
      message: "Transaction not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may edit any workspace record; members only their own.
  if (!canAccessRecord(transaction, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to edit this transaction",
    });
  }

  const { type, description, category, amount, date } = req.body;

  const previous = {
    record: { ...transaction },
    restore() {
      Object.assign(transaction, previous.record);
    },
  };

  if (type !== undefined && !["income", "expense"].includes(type)) {
    return res.status(400).json({
      success: false,
      message: "Invalid transaction type",
    });
  }

  if (amount !== undefined &&
      (!Number.isSafeInteger(amount) || amount <= 0)) {
    return res.status(400).json({
      success: false,
      message: "Amount must be a positive whole number",
    });
  }

  if (description !== undefined) {
    if (typeof description !== "string" || !description.trim()) {
      return res.status(400).json({
        success: false,
        message: "Description cannot be empty",
      });
    }
    transaction.description = description.trim();
  }

  if (category !== undefined) {
    if (typeof category !== "string" || !category.trim()) {
      return res.status(400).json({
        success: false,
        message: "Category cannot be empty",
      });
    }
    transaction.category = category.trim();
  }

  try {
    withRollback(
      previous,
      () => {
        if (type !== undefined) transaction.type = type;
        if (amount !== undefined) transaction.amount = amount;
        if (date !== undefined) transaction.date = date;
      },
      () => saveData(DATA_FILE, { transactions, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Transaction updated successfully",
    transaction,
  });
});

// Expose live store for analytics aggregation (avoids array-rebind staleness)
router.getTransactions = () => transactions;

// DELETE: Remove a transaction
router.delete("/:id", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const transaction = transactions.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!transaction) {
    return res.status(404).json({
      success: false,
      message: "Transaction not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may delete any workspace record; members only their own.
  if (!canAccessRecord(transaction, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to delete this transaction",
    });
  }

  const previous = {
    transactions,
    restore() {
      transactions = previous.transactions;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        transactions = transactions.filter((item) => item.id !== id);
      },
      () => saveData(DATA_FILE, { transactions, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Transaction deleted successfully",
  });
});

router.resetTestState = (newTransactions, newNextId) => {
  transactions = newTransactions;
  nextId = newNextId;
};

module.exports = router;
