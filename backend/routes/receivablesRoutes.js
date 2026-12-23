
// PesaTrack Customer Receivables — Phase 3
//
// GET /api/customers/:id/statement  — customer statement (viewer+)
// GET /api/receivables              — workspace receivables overview (viewer+)
//
// Read-only reporting endpoints. Never modifies charges, payments, or any
// financial data. Never creates Transaction records. Never accepts or stores
// workspaceId from request parameters or body — workspaceId comes exclusively
// from the authenticated user.
//
// Persistent storage: read-only access to customer-charges.json,
// customer-payments.json and customers.json.

const express = require("express");
const router = express.Router({ mergeParams: true });
const fs = require("fs");
const path = require("path");
const { requireRole } = require("../middleware/rbacMiddleware");

const DATA_DIR = path.join(__dirname, "..", "data");
const CUSTOMERS_FILE = path.join(DATA_DIR, "customers.json");
const CHARGES_FILE = path.join(DATA_DIR, "customer-charges.json");
const PAYMENTS_FILE = path.join(DATA_DIR, "customer-payments.json");

const DEFAULT_CURRENCY = "KES";
const AGING_BUCKETS = ["current", "1-30", "31-60", "61-90", "over 90"];

// ---------------------------------------------------------------------------
// File-backed read stores
// ---------------------------------------------------------------------------

function loadCustomers() {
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
    return { customers: [] };
  }
}

function loadCharges() {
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
    return { charges: [] };
  }
}

function loadPayments() {
  if (!fs.existsSync(PAYMENTS_FILE)) {
    return { payments: [] };
  }
  try {
    const raw = fs.readFileSync(PAYMENTS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
    };
  } catch (err) {
    return { payments: [] };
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

// Currency of a record, defaulting to KES.
function currencyOf(record) {
  return record.currency || DEFAULT_CURRENCY;
}

// ---------------------------------------------------------------------------
// Statement helpers
// ---------------------------------------------------------------------------

// Build chronological history entries from charges and payments.
// Charge amounts are positive; payment amounts are negative.
// Entries are sorted by date with a deterministic secondary sort (charge
// before payment, then by id) for entries on the same date.
function buildHistory(customerCharges, customerPayments) {
  const history = [];

  for (const charge of customerCharges) {
    history.push({
      type: "charge",
      id: charge.id,
      customerId: charge.customerId,
      workspaceId: charge.workspaceId,
      amountMinor: charge.amountMinor, // positive
      currency: currencyOf(charge),
      date: charge.chargeDate,
      description: charge.description,
      reference: charge.reference,
      createdBy: charge.createdBy,
      createdAt: charge.createdAt,
    });
  }

  for (const payment of customerPayments) {
    history.push({
      type: "payment",
      id: payment.id,
      customerId: payment.customerId,
      workspaceId: payment.workspaceId,
      amountMinor: -payment.amountMinor, // negative
      currency: currencyOf(payment),
      date: payment.paymentDate,
      description: payment.description,
      reference: payment.reference,
      createdBy: payment.createdBy,
      createdAt: payment.createdAt,
    });
  }

  history.sort((a, b) => {
    const dateA = new Date(a.date).getTime();
    const dateB = new Date(b.date).getTime();
    if (dateA !== dateB) return dateA - dateB;
    // Deterministic secondary sort: charges before payments, then by id.
    const typeOrder = { charge: 0, payment: 1 };
    if (typeOrder[a.type] !== typeOrder[b.type]) {
      return typeOrder[a.type] - typeOrder[b.type];
    }
    return a.id - b.id;
  });

  // Per-currency running balance after each entry.
  const balanceByCurrency = {};
  for (const entry of history) {
    const cur = entry.currency;
    balanceByCurrency[cur] = (balanceByCurrency[cur] || 0) + entry.amountMinor;
    entry.runningBalance = balanceByCurrency[cur];
    entry.balanceAfter = balanceByCurrency[cur];
  }

  return history;
}

// Compute totals by currency from charges and payments.
function computeTotals(customerCharges, customerPayments) {
  const totalChargesByCurrency = {};
  const totalPaymentsByCurrency = {};

  for (const charge of customerCharges) {
    const cur = currencyOf(charge);
    totalChargesByCurrency[cur] = (totalChargesByCurrency[cur] || 0) + charge.amountMinor;
  }

  for (const payment of customerPayments) {
    const cur = currencyOf(payment);
    totalPaymentsByCurrency[cur] = (totalPaymentsByCurrency[cur] || 0) + payment.amountMinor;
  }

  const allCurrencies = new Set([
    ...Object.keys(totalChargesByCurrency),
    ...Object.keys(totalPaymentsByCurrency),
  ]);

  const outstandingByCurrency = {};
  for (const cur of allCurrencies) {
    outstandingByCurrency[cur] =
      (totalChargesByCurrency[cur] || 0) - (totalPaymentsByCurrency[cur] || 0);
  }

  return { totalChargesByCurrency, totalPaymentsByCurrency, outstandingByCurrency };
}

// ---------------------------------------------------------------------------
// Aging helpers (FIFO allocation)
// ---------------------------------------------------------------------------

// Start of day for a Date value.
function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

// Days between two dates (start-of-day comparison).
function daysBetween(dateA, dateB) {
  const a = startOfDay(dateA);
  const b = startOfDay(dateB);
  return Math.round((a - b) / (1000 * 60 * 60 * 24));
}

// Aging bucket for a charge, based on days since the charge date.
function agingBucket(daysOld) {
  if (daysOld <= 0) return "current";
  if (daysOld <= 30) return "1-30";
  if (daysOld <= 60) return "31-60";
  if (daysOld <= 90) return "61-90";
  return "over 90";
}

// Allocate payments against charges FIFO (oldest charge first) within the
// same customer and currency. Returns a map of chargeId -> remaining unpaid
// amount. Payments are never allocated across currencies.
function allocatePaymentsFIFO(sortedCharges, sortedPayments) {
  const remaining = {};
  for (const charge of sortedCharges) {
    remaining[charge.id] = charge.amountMinor;
  }

  for (const payment of sortedPayments) {
    let remainingPayment = payment.amountMinor;
    for (const charge of sortedCharges) {
      if (remainingPayment <= 0) break;
      if (remaining[charge.id] > 0) {
        const allocate = Math.min(remainingPayment, remaining[charge.id]);
        remaining[charge.id] -= allocate;
        remainingPayment -= allocate;
      }
    }
  }

  return remaining;
}

// Compute aging buckets for a customer's charges in a single currency.
// Payments are allocated FIFO against the oldest outstanding charges first.
// The unpaid remainder of each charge ages from its original charge date.
function computeAgingForCurrency(sortedCharges, sortedPayments, today) {
  const remaining = allocatePaymentsFIFO(sortedCharges, sortedPayments);

  const aging = {};
  for (const bucket of AGING_BUCKETS) {
    aging[bucket] = 0;
  }

  for (const charge of sortedCharges) {
    const unpaid = remaining[charge.id] || 0;
    if (unpaid > 0) {
      const daysOld = daysBetween(today, charge.chargeDate);
      const bucket = agingBucket(daysOld);
      aging[bucket] += unpaid;
    }
  }

  return aging;
}

// ---------------------------------------------------------------------------
// GET /api/customers/:id/statement — customer statement (viewer+)
// ---------------------------------------------------------------------------
router.get("/", requireRole("viewer"), (req, res) => {
  const workspaceId = req.user.workspaceId;

  // Statement endpoint: customer id is in req.params.id (mounted at
  // /api/customers/:id/statement with mergeParams).
  if (req.params.id) {
    const customerId = Number(req.params.id);

    const customer = findCustomerInWorkspace(customerId, workspaceId);
    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Customer not found",
      });
    }

    const allCharges = loadCharges().charges;
    const allPayments = loadPayments().payments;

    const customerCharges = allCharges.filter(
      (c) => c.customerId === customerId && c.workspaceId === workspaceId
    );
    const customerPayments = allPayments.filter(
      (p) => p.customerId === customerId && p.workspaceId === workspaceId
    );

    const history = buildHistory(customerCharges, customerPayments);
    const totals = computeTotals(customerCharges, customerPayments);

    // Individual lists: charges positive, payments negative (statement view).
    const chargesList = customerCharges.map((c) => ({
      id: c.id,
      customerId: c.customerId,
      workspaceId: c.workspaceId,
      amountMinor: c.amountMinor, // positive
      currency: currencyOf(c),
      chargeDate: c.chargeDate,
      description: c.description,
      reference: c.reference,
      createdBy: c.createdBy,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));

    const paymentsList = customerPayments.map((p) => ({
      id: p.id,
      customerId: p.customerId,
      workspaceId: p.workspaceId,
      amountMinor: -p.amountMinor, // negative (statement view)
      currency: currencyOf(p),
      paymentDate: p.paymentDate,
      description: p.description,
      reference: p.reference,
      createdBy: p.createdBy,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }));

    res.json({
      success: true,
      customer,
      workspaceId,
      charges: chargesList,
      payments: paymentsList,
      history,
      totals,
      outstandingByCurrency: totals.outstandingByCurrency,
    });

    // Receivables overview endpoint: no customer id in params (mounted at
    // /api/receivables).
  } else {
    const allCustomers = loadCustomers().customers.filter(
      (c) => c.workspaceId === workspaceId
    );
    const allCharges = loadCharges().charges.filter(
      (c) => c.workspaceId === workspaceId
    );
    const allPayments = loadPayments().payments.filter(
      (p) => p.workspaceId === workspaceId
    );

    const today = new Date();

    const customerReceivables = [];
    let customersWithOutstanding = 0;
    const totalOutstandingByCurrency = {};

    for (const customer of allCustomers) {
      const customerId = customer.id;
      const customerCharges = allCharges.filter(
        (c) => c.customerId === customerId
      );
      const customerPayments = allPayments.filter(
        (p) => p.customerId === customerId
      );

      const totals = computeTotals(customerCharges, customerPayments);

      // Group charges and payments by currency for FIFO aging.
      const chargesByCurrency = {};
      const paymentsByCurrency = {};
      for (const charge of customerCharges) {
        const cur = currencyOf(charge);
        if (!chargesByCurrency[cur]) chargesByCurrency[cur] = [];
        chargesByCurrency[cur].push(charge);
      }
      for (const payment of customerPayments) {
        const cur = currencyOf(payment);
        if (!paymentsByCurrency[cur]) paymentsByCurrency[cur] = [];
        paymentsByCurrency[cur].push(payment);
      }

      // Sort charges and payments by date (oldest first) for FIFO allocation.
      for (const cur of Object.keys(chargesByCurrency)) {
        chargesByCurrency[cur].sort(
          (a, b) => new Date(a.chargeDate) - new Date(b.chargeDate)
        );
      }
      for (const cur of Object.keys(paymentsByCurrency)) {
        paymentsByCurrency[cur].sort(
          (a, b) => new Date(a.paymentDate) - new Date(b.paymentDate)
        );
      }

      // Compute aging per currency.
      const allCurrencies = new Set([
        ...Object.keys(chargesByCurrency),
        ...Object.keys(paymentsByCurrency),
      ]);

      const aging = {};
      for (const bucket of AGING_BUCKETS) {
        aging[bucket] = {};
      }

      let hasOutstanding = false;
      for (const cur of allCurrencies) {
        const agingForCurrency = computeAgingForCurrency(
          chargesByCurrency[cur] || [],
          paymentsByCurrency[cur] || [],
          today
        );
        for (const bucket of AGING_BUCKETS) {
          if (agingForCurrency[bucket] > 0) {
            aging[bucket][cur] = agingForCurrency[bucket];
            hasOutstanding = true;
          }
        }
        if ((totals.outstandingByCurrency[cur] || 0) > 0) {
          totalOutstandingByCurrency[cur] =
            (totalOutstandingByCurrency[cur] || 0) +
            totals.outstandingByCurrency[cur];
        }
      }

      if (hasOutstanding) {
        customersWithOutstanding += 1;
      }

      customerReceivables.push({
        customerId,
        customerName: customer.name,
        totalChargesByCurrency: totals.totalChargesByCurrency,
        totalPaymentsByCurrency: totals.totalPaymentsByCurrency,
        outstandingByCurrency: totals.outstandingByCurrency,
        aging,
      });
    }

    res.json({
      success: true,
      workspaceId,
      customers: customerReceivables,
      summary: {
        customersWithOutstanding,
        totalOutstandingByCurrency,
      },
    });
  }
});

// ---------------------------------------------------------------------------
// Read-only accessors (no write / mutation endpoints)
// ---------------------------------------------------------------------------

router.getStatementData = (customerId, workspaceId) => {
  const allCharges = loadCharges().charges.filter(
    (c) => c.customerId === customerId && c.workspaceId === workspaceId
  );
  const allPayments = loadPayments().payments.filter(
    (p) => p.customerId === customerId && p.workspaceId === workspaceId
  );
  return {
    charges: allCharges,
    payments: allPayments,
    history: buildHistory(allCharges, allPayments),
    totals: computeTotals(allCharges, allPayments),
  };
};

router.getReceivablesData = (workspaceId) => {
  const allCustomers = loadCustomers().customers.filter(
    (c) => c.workspaceId === workspaceId
  );
  return allCustomers.map((c) => c.id);
};

// Append-only by design: no PUT/PATCH/DELETE endpoints.

module.exports = router;
