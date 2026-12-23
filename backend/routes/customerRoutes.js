
const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const { requireRole, canAccessRecord } = require("../middleware/rbacMiddleware");
const { saveData, ensureDataDir, withRollback } = require("../persistence");

// Persistent storage using JSON file. Data persists across backend restarts.
// Falls back to in-memory only if the file system is unavailable.
const DATA_DIR = path.join(__dirname, "..", "data");
const DATA_FILE = path.join(DATA_DIR, "customers.json");

function loadData() {
  ensureDataDir(DATA_DIR);
  if (!fs.existsSync(DATA_FILE)) {
    return { customers: [], nextId: 1 };
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return {
      customers: Array.isArray(parsed.customers) ? parsed.customers : [],
      nextId:
        typeof parsed.nextId === "number" && parsed.nextId > 0
          ? parsed.nextId
          : 1,
    };
  } catch (err) {
    // Corrupt or unreadable file: start fresh without crashing
    return { customers: [], nextId: 1 };
  }
}

const loaded = loadData();
let customers = loaded.customers;
let nextId = loaded.nextId;

// GET: Retrieve all customers (filtered by user's workspace)
router.get("/", (req, res) => {
  const userCustomers = customers.filter(
    (c) => c.workspaceId === req.user.workspaceId
  );
  res.json({
    success: true,
    count: userCustomers.length,
    customers: userCustomers,
  });
});

// POST: Create a customer
router.post("/", requireRole("member"), (req, res) => {
  const { name, email, phone, address, isActive } = req.body;

  // Validate name (required)
  if (!name || typeof name !== "string" || !name.trim()) {
    return res.status(400).json({
      success: false,
      message: "Customer name is required",
    });
  }

  // Validate email (optional, must be a string if provided)
  if (email !== undefined && email !== null && email !== "") {
    if (typeof email !== "string") {
      return res.status(400).json({
        success: false,
        message: "Email must be a string",
      });
    }
  }

  // Validate phone (optional, must be a string if provided)
  if (phone !== undefined && phone !== null && phone !== "") {
    if (typeof phone !== "string") {
      return res.status(400).json({
        success: false,
        message: "Phone must be a string",
      });
    }
  }

  // Validate address (optional, must be a string if provided)
  if (address !== undefined && address !== null && address !== "") {
    if (typeof address !== "string") {
      return res.status(400).json({
        success: false,
        message: "Address must be a string",
      });
    }
  }

  // Validate isActive (optional, must be a boolean if provided)
  if (isActive !== undefined && isActive !== null) {
    if (typeof isActive !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "isActive must be a boolean",
      });
    }
  }

  const customer = {
    id: nextId,
    name: name.trim(),
    email: email !== undefined && email !== null ? email.trim() : null,
    phone: phone !== undefined && phone !== null ? phone.trim() : null,
    address: address !== undefined && address !== null ? address.trim() : null,
    isActive: isActive !== undefined && isActive !== null ? isActive : true,
    workspaceId: req.user.workspaceId,
    createdBy: req.user.userId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const previous = {
    nextId,
    length: customers.length,
    restore() {
      customers.pop();
      nextId = previous.nextId;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        nextId++;
        customers.push(customer);
      },
      () => saveData(DATA_FILE, { customers, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.status(201).json({
    success: true,
    message: "Customer created successfully",
    customer,
  });
});

// PUT: Update a customer
router.put("/:id", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const customer = customers.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!customer) {
    return res.status(404).json({
      success: false,
      message: "Customer not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may edit any workspace customer; members only their own.
  if (!canAccessRecord(customer, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to edit this customer",
    });
  }

  const { name, email, phone, address, isActive } = req.body;

  const previous = {
    record: { ...customer },
    restore() {
      Object.assign(customer, previous.record);
    },
  };

  // Validate proposed name without mutating the stored record
  let proposedName = customer.name;
  if (name !== undefined) {
    if (typeof name !== "string" || !name.trim()) {
      return res.status(400).json({
        success: false,
        message: "Customer name cannot be empty",
      });
    }
    proposedName = name.trim();
  }

  // Validate email (optional)
  let proposedEmail = customer.email;
  if (email !== undefined) {
    if (email !== null && typeof email !== "string") {
      return res.status(400).json({
        success: false,
        message: "Email must be a string",
      });
    }
    proposedEmail = email !== null ? email.trim() : null;
  }

  // Validate phone (optional)
  let proposedPhone = customer.phone;
  if (phone !== undefined) {
    if (phone !== null && typeof phone !== "string") {
      return res.status(400).json({
        success: false,
        message: "Phone must be a string",
      });
    }
    proposedPhone = phone !== null ? phone.trim() : null;
  }

  // Validate address (optional)
  let proposedAddress = customer.address;
  if (address !== undefined) {
    if (address !== null && typeof address !== "string") {
      return res.status(400).json({
        success: false,
        message: "Address must be a string",
      });
    }
    proposedAddress = address !== null ? address.trim() : null;
  }

  // Validate isActive (optional)
  let proposedIsActive = customer.isActive;
  if (isActive !== undefined && isActive !== null) {
    if (typeof isActive !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "isActive must be a boolean",
      });
    }
    proposedIsActive = isActive;
  }

  try {
    withRollback(
      previous,
      () => {
        customer.name = proposedName;
        customer.email = proposedEmail;
        customer.phone = proposedPhone;
        customer.address = proposedAddress;
        customer.isActive = proposedIsActive;
        customer.updatedAt = new Date().toISOString();
      },
      () => saveData(DATA_FILE, { customers, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Customer updated successfully",
    customer,
  });
});

// Expose live store for potential analytics aggregation
router.getCustomers = () => customers;

// DELETE: Remove a customer
router.delete("/:id", requireRole("member"), (req, res) => {
  const id = Number(req.params.id);
  const customer = customers.find(
    (item) => item.id === id && item.workspaceId === req.user.workspaceId
  );

  if (!customer) {
    return res.status(404).json({
      success: false,
      message: "Customer not found",
    });
  }

  // Ownership check via centralized helper (canAccessRecord).
  // Owners/admins may delete any workspace customer; members only their own.
  if (!canAccessRecord(customer, req.user)) {
    return res.status(403).json({
      success: false,
      message: "Insufficient permissions to delete this customer",
    });
  }

  const previous = {
    customers,
    restore() {
      customers = previous.customers;
    },
  };

  try {
    withRollback(
      previous,
      () => {
        customers = customers.filter((item) => item.id !== id);
      },
      () => saveData(DATA_FILE, { customers, nextId })
    );
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Failed to persist changes",
    });
  }

  res.json({
    success: true,
    message: "Customer deleted successfully",
  });
});

// Reset in-memory customer state for testing.
router.resetTestState = (newCustomers, newNextId) => {
  customers = newCustomers;
  nextId = newNextId;
};

module.exports = router;
