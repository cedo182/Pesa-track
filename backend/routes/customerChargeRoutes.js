
const express = require("express");
const router = express.Router({ mergeParams: true });
const fs = require("fs");
const path = require("path");
const { requireRole } = require("../middleware/rbacMiddleware");
const { saveData, ensureDataDir, withRollback } = require("../persistence");

// Persistent storage using JSON file. Data persists across backend restarts.
// Falls back to in-memory only if the file system is unavailable.
const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "customer-charges.json");

// Customer store used to validate that a charge targets a real customer in
// the authenticated user's workspace.
const CUSTOMERS_FILE = path.join(DATA_DIR, "customers.json");

function loadData() {
  ensureDataDir(DATA_DIR);
  if (!fs.existsSync(DATA_FILE)) {
    return { charges: [], nextId: 1 };
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      charges: Array.isArray(parsed.charges) ? parsed.charges : [],
      nextId:
        typeof parsed.nextId === "number" && parsed.nextId > 0
          ? parsed.nextId
          : 1,
    };
  } catch (err) {
    // Corrupt or unreadable file: start fresh without crashing
    return { charges: [], nextId: 1 };
  }
}

function loadCustomers() {
  ensureDataDir(DATA_DIR);
  if (!fs.existsSync(CUSTOMERS_FILE)) {
    return { customers: [] };
  }
  try {
    const raw = fs.readFileSync(CUSTOMERS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      customers: Array.isArray(parsed.customers) ? parsed.customers : [],
    };
  } catch (err) {
    // Corrupt or unreadable file: start fresh without crashing
    return { customers: [] };
  }
}

// Resolve a customer by id and confirm it belongs to the authenticated
// workspace. Returns the customer record or undefined.
function findCustomerInWorkspace(customerId, workspaceId) {
  const { customers } = loadCustomers();
  return customers.find(
    (c) => c.id === customerId && c.workspaceId === workspaceId
  );
}

const loaded = loadData();
let charges = loaded.charges;
let nextId = loaded.nextId;

// Validate a charge date: must be a valid ISO date and not in the future.
function validateChargeDate(value) {
  if (value === undefined || value === null || value === "") {
    return { ok: false, message: "Charge date is required" };
  }
  if (typeof value !== "string") {
    return { ok: false, message: "Charge date must be a string" };
  }
  const parsed = new Date(value);
  if (isNaN(parsed.getTime())) {
    return { ok: false, message: "Invalid charge date. Use ISO 8601 format." };
  }
  const now = new Date();
  const todayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  );
  const chargeStart = new Date(
    parsed.getFullYear(),
    parsed.getMonth(),
    parsed.getDate()
  );
  if (chargeStart > todayStart) {
    return { ok: false, message: "Charge date cannot be in the future." };
  }
  return { ok: true, parsed };
}

// Validate amount: must be a positive safe integer.
function validateAmount(value) {
  if (value === undefined || value === null) {
    return { ok: false, message: "Amount is required" };
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return { ok: false, message: "Amount must be a whole number" };
  }
  if (!Number.isSafeInteger(value)) {
    return { ok: false, message: "Amount is not a safe integer" };
  }
  if (value <= 0) {
    return { ok: false, message: "Amount must be positive" };
  }
  return { ok: true };
}

// GET /api/customers/:id/charges — list charges for a customer (viewer+)
router.get("/", requireRole("viewer"), (req, res) => {
  const customerId = Number(req.params.id);

  const customerCharges = charges.filter(
    (c) => c.customerId === customerId && c.workspaceId === req.user.workspaceId
  );

  res.json({
    success: true,
    count: customerCharges.length,
    customerId,
    charges: customerCharges,
  });
});

// POST /api/customers/:id/charges — create a charge (member+)
router.post("/", requireRole("member"), (req, res) => {
  const customerId = Number(req.params.id);

  // Confirm the customer exists and belongs to the authenticated workspace.
  const customer = findCustomerInWorkspace(customerId, req.user.workspaceId);
  if (!customer) {
    return res.status(404).json({
      success: false,
      message: "Customer not found",
    });
  }

  const { amountMinor, chargeDate, currency, description, reference } =
    req.body;

  // Validate amount (positive safe integer).
  const amountCheck = validateAmount(amountMinor);
  if (!amountCheck.ok) {
    return res.status(400).json({
      success: false,
      message: amountCheck.message,
    });
  }

  // Validate charge date (required, valid ISO, not future).
  const dateCheck = validateChargeDate(chargeDate);
  if (!dateCheck.ok) {
    return res.status(400).json({
      success: false,
      message: dateCheck.message,
    });
  }

  // Validate currency (optional string).
  let effectiveCurrency = "KES";
  if (currency !== undefined && currency !== null && currency !== "") {
    if (typeof currency !== "string") {
      return res.status(400).json({
        success: false,
        message: "Currency must be a string",
      });
    }
    effectiveCurrency = currency.trim() || "KES";
  }

  // Validate description (optional string).
  let cleanDescription = null;
  if (description !== undefined && description !== null && description !== "") {
    if (typeof description !== "string") {
      return res.status(400).json({
        success: false,
        message: "Description must be a string",
      });
    }
    cleanDescription = description.trim() || null;
  }

  // Validate reference (optional string).
  let cleanReference = null;
  if (reference !== undefined && reference !== null && reference !== "") {
    if (typeof reference !== "string") {
      return res.status(400).json({
        success: false,
        message: "Reference must be a string",
      });
    }
    cleanReference = reference.trim() || null;
  }

  const charge = {
    id: nextId,
    customerId,
    workspaceId: req.user.workspaceId,
    amountMinor,
    currency: effectiveCurrency,
    chargeDate: dateCheck.parsed.toISOString(),
    description: cleanDescription,
    reference: cleanReference,
    createdBy: req.user.userId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const previous = {
    nextId,
    length: charges.length,
    restore() {
      charges.pop();
      nextId = previous.nextId;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        nextId++;
        charges.push(charge);
      },
      () => saveData(DATA_FILE, { charges, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.status(201).json({
    success: true,
    message: "Charge created successfully",
    charge,
  });
});

// Expose live store for potential statement/receivables aggregation.
router.getCharges = () => charges;

// Append-only by design: no PUT/PATCH/DELETE endpoints for charges.

// Reset in-memory charge state for testing.
router.resetTestState = (newCharges, newNextId) => {
  charges = newCharges;
  nextId = newNextId;
};

module.exports = router;
