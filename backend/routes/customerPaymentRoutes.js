
// PesaTrack Customer Payments Backend — Phase 2
//
// POST /api/customers/:id/payments  — record a customer payment (member+)
// GET  /api/customers/:id/payments  — list payments for a customer (viewer+)
//
// Persistent storage: backend/data/customer-payments.json
// Append-only by design: no PUT/PATCH/DELETE endpoints.
// No Transaction income records are created from customer payments.
// workspaceId and derivedBy are derived exclusively from the authenticated user.

const express = require("express");
const router = express.Router({ mergeParams: true });
const fs = require("fs");
const path = require("path");
const { requireRole } = require("../middleware/rbacMiddleware");
const { saveData, ensureDataDir, withRollback } = require("../persistence");

// ---------------------------------------------------------------------------
// File-backed stores
// ---------------------------------------------------------------------------
const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "customer-payments.json");
const CUSTOMERS_FILE = path.join(DATA_DIR, "customers.json");
const CHARGES_FILE = path.join(DATA_DIR, "customer-charges.json");

const DEFAULT_CURRENCY = "KES";
const PAYMENT_METHODS = ["cash", "mobile_money", "bank_transfer", "cheque", "card"];
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

function loadPayments() {
  ensureDataDir(DATA_DIR);
  if (!fs.existsSync(DATA_FILE)) {
    return { payments: [], nextId: 1 };
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
      nextId:
        typeof parsed.nextId === "number" && parsed.nextId > 0
          ? parsed.nextId
          : 1,
    };
  } catch (err) {
    // Corrupt or unreadable file: start fresh without crashing
    return { payments: [], nextId: 1 };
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

function loadCharges() {
  ensureDataDir(DATA_DIR);
  if (!fs.existsSync(CHARGES_FILE)) {
    return { charges: [] };
  }
  try {
    const raw = fs.readFileSync(CHARGES_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      charges: Array.isArray(parsed.charges) ? parsed.charges : [],
    };
  } catch (err) {
    // Corrupt or unreadable file: start fresh without crashing
    return { charges: [] };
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

const loaded = loadPayments();
let payments = loaded.payments;
let nextId = loaded.nextId;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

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

// Validate a payment date: must be a valid ISO date and not in the future.
function validatePaymentDate(value) {
  if (value === undefined || value === null || value === "") {
    return { ok: false, message: "Payment date is required" };
  }
  if (typeof value !== "string") {
    return { ok: false, message: "Payment date must be a string" };
  }
  const parsed = new Date(value);
  if (isNaN(parsed.getTime())) {
    return { ok: false, message: "Invalid payment date. Use ISO 8601 format." };
  }
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const paymentStart = new Date(
    parsed.getFullYear(),
    parsed.getMonth(),
    parsed.getDate()
  );
  if (paymentStart > todayStart) {
    return { ok: false, message: "Payment date cannot be in the future." };
  }
  return { ok: true, parsed };
}

// Validate payment method: must be one of the supported methods.
function validatePaymentMethod(value) {
  if (value === undefined || value === null || value === "") {
    return { ok: false, message: "Payment method is required" };
  }
  if (typeof value !== "string") {
    return { ok: false, message: "Payment method must be a string" };
  }
  const method = value.trim();
  if (!PAYMENT_METHODS.includes(method)) {
    return {
      ok: false,
      message: `Unsupported payment method. Supported: ${PAYMENT_METHODS.join(", ")}.`,
    };
  }
  return { ok: true, method };
}

// Validate an optional idempotency key (undefined/null/empty = no key).
function validateIdempotencyKey(value) {
  if (value === undefined || value === null || value === "") {
    return { ok: true, key: null };
  }
  if (typeof value !== "string") {
    return { ok: false, message: "Idempotency key must be a string" };
  }
  if (value.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return { ok: false, message: "Idempotency key must be at most 128 characters" };
  }
  return { ok: true, key: value };
}

// ---------------------------------------------------------------------------
// Outstanding balance
// ---------------------------------------------------------------------------

// Outstanding balance per currency for a customer in a workspace:
// workspace-scoped charges minus workspace-scoped payments.
function computeOutstandingByCurrency(customerId, workspaceId) {
  const customerCharges = loadCharges().charges.filter(
    (c) => c.customerId === customerId && c.workspaceId === workspaceId
  );
  const customerPayments = payments.filter(
    (p) => p.customerId === customerId && p.workspaceId === workspaceId
  );
  const byCurrency = {};
  for (const charge of customerCharges) {
    const currency = charge.currency || DEFAULT_CURRENCY;
    byCurrency[currency] = (byCurrency[currency] || 0) + charge.amountMinor;
  }
  for (const payment of customerPayments) {
    const currency = payment.currency || DEFAULT_CURRENCY;
    byCurrency[currency] = (byCurrency[currency] || 0) - payment.amountMinor;
  }
  return byCurrency;
}

// ---------------------------------------------------------------------------
// Idempotency payload comparison
// ---------------------------------------------------------------------------

function paymentsAreEquivalent(existing, proposed) {
  return (
    existing.customerId === proposed.customerId &&
    existing.amountMinor === proposed.amountMinor &&
    existing.paymentDate === proposed.paymentDate &&
    existing.currency === proposed.currency &&
    existing.paymentMethod === proposed.paymentMethod &&
    existing.description === proposed.description &&
    existing.reference === proposed.reference
  );
}

// ---------------------------------------------------------------------------
// GET /api/customers/:id/payments — list payments for a customer (viewer+)
// ---------------------------------------------------------------------------
router.get("/", requireRole("viewer"), (req, res) => {
  const customerId = Number(req.params.id);

  const customerPayments = payments.filter(
    (p) => p.customerId === customerId && p.workspaceId === req.user.workspaceId
  );

  res.json({
    success: true,
    count: customerPayments.length,
    customerId,
    payments: customerPayments,
  });
});

// ---------------------------------------------------------------------------
// POST /api/customers/:id/payments — record a payment (member+)
// ---------------------------------------------------------------------------
router.post("/", requireRole("member"), (req, res) => {
  const customerId = Number(req.params.id);
  const workspaceId = req.user.workspaceId;

  // Confirm the customer exists and belongs to the authenticated workspace.
  const customer = findCustomerInWorkspace(customerId, workspaceId);
  if (!customer) {
    return res.status(404).json({
      success: false,
      message: "Customer not found",
    });
  }

  const {
    amountMinor,
    paymentDate,
    paymentMethod,
    currency,
    description,
    reference,
    idempotencyKey,
  } = req.body;

  // Validate amount (positive safe integer).
  const amountCheck = validateAmount(amountMinor);
  if (!amountCheck.ok) {
    return res.status(400).json({
      success: false,
      message: amountCheck.message,
    });
  }

  // Validate payment date (required, valid ISO, not future).
  const dateCheck = validatePaymentDate(paymentDate);
  if (!dateCheck.ok) {
    return res.status(400).json({
      success: false,
      message: dateCheck.message,
    });
  }

  // Validate payment method (required, supported values only).
  const methodCheck = validatePaymentMethod(paymentMethod);
  if (!methodCheck.ok) {
    return res.status(400).json({
      success: false,
      message: methodCheck.message,
    });
  }

  // Default currency to KES. Never mix currencies with existing charges.
  let effectiveCurrency = DEFAULT_CURRENCY;
  if (currency !== undefined && currency !== null && currency !== "") {
    if (typeof currency !== "string") {
      return res.status(400).json({
        success: false,
        message: "Currency must be a string",
      });
    }
    effectiveCurrency = currency.trim() || DEFAULT_CURRENCY;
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

  // Validate and resolve the idempotency key.
  const keyCheck = validateIdempotencyKey(idempotencyKey);
  if (!keyCheck.ok) {
    return res.status(400).json({
      success: false,
      message: keyCheck.message,
    });
  }
  const effectiveKey = keyCheck.key;

  // Workspace-scoped idempotency lookup: same key + same normalized payload
  // returns the existing payment; same key + different payload returns 409.
  if (effectiveKey) {
    const existing = payments.find(
      (p) => p.workspaceId === workspaceId && p.idempotencyKey === effectiveKey
    );
    if (existing) {
      const proposed = {
        customerId,
        amountMinor,
        paymentDate: dateCheck.parsed.toISOString(),
        currency: effectiveCurrency,
        paymentMethod: methodCheck.method,
        description: cleanDescription,
        reference: cleanReference,
      };
      if (paymentsAreEquivalent(existing, proposed)) {
        return res.status(201).json({
          success: true,
          message: "Payment already exists; returning existing record.",
          payment: existing,
        });
      }
      return res.status(409).json({
        success: false,
        message: "Idempotency key already used with a different payment",
      });
    }
  }

  // Currency consistency: if the customer has existing charges, the payment
  // currency must match one of the charge currencies (no cross-currency mix).
  const customerCharges = loadCharges().charges.filter(
    (c) => c.customerId === customerId && c.workspaceId === workspaceId
  );
  const chargeCurrencies = new Set(
    customerCharges.map((c) => c.currency || DEFAULT_CURRENCY)
  );
  if (chargeCurrencies.size > 0 && !chargeCurrencies.has(effectiveCurrency)) {
    return res.status(400).json({
      success: false,
      message: `Currency must be ${Array.from(chargeCurrencies).sort().join(", ")} to match the customer's existing charges`,
    });
  }

  // Reject payments exceeding the outstanding balance (charges − payments,
  // workspace-scoped, in the payment's currency).
  const outstanding = (computeOutstandingByCurrency(customerId, workspaceId)[effectiveCurrency] || 0);
  if (amountMinor > outstanding) {
    return res.status(400).json({
      success: false,
      message: `Payment exceeds outstanding balance of ${outstanding} ${effectiveCurrency}`,
    });
  }

  const payment = {
    id: nextId,
    customerId,
    workspaceId,
    amountMinor,
    currency: effectiveCurrency,
    paymentMethod: methodCheck.method,
    paymentDate: dateCheck.parsed.toISOString(),
    description: cleanDescription,
    reference: cleanReference,
    createdBy: req.user.userId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  if (effectiveKey) {
    payment.idempotencyKey = effectiveKey;
  }

  const previous = {
    nextId,
    length: payments.length,
    restore() {
      payments.pop();
      nextId = previous.nextId;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        nextId++;
        payments.push(payment);
      },
      () => saveData(DATA_FILE, { payments, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.status(201).json({
    success: true,
    message: "Payment recorded successfully",
    payment,
  });
});

// Expose live store for potential statement/receivables aggregation.
router.getPayments = () => payments;

// Append-only by design: no PUT/PATCH/DELETE endpoints for payments.

// Reset in-memory payment state for testing.
router.resetTestState = (newPayments, newNextId) => {
  payments = newPayments;
  nextId = newNextId;
};

module.exports = router;
