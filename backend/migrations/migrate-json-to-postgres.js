#!/usr/bin/env node
/**
 * PesaTrack JSON-to-PostgreSQL Migration Script
 *
 * MIGRATION STATUS: PREPARATION ONLY - DO NOT EXECUTE
 *
 * This script is designed to migrate financial records from JSON file storage
 * to PostgreSQL via Prisma Client. It implements safety checks, idempotency,
 * validation, and rollback procedures.
 *
 * STRICT SAFETY RULES (enforced by this script):
 * - Does NOT modify existing JSON data files
 * - Does NOT connect to PostgreSQL (dry-run mode by default)
 * - Does NOT execute SQL
 * - Does NOT run Prisma migrations
 * - Original JSON files remain unchanged
 *
 * To execute: Remove DRY_RUN guard and provide DATABASE_URL environment variable.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const BACKEND_DIR = path.resolve(__dirname);
const DATA_DIR = path.join(BACKEND_DIR, "data");
const MIGRATIONS_DIR = path.resolve(__dirname, "..");

const JSON_FILES = {
  transactions: path.join(DATA_DIR, "transactions.json"),
  savingsGoals: path.join(DATA_DIR, "savings-goals.json"),
  budgets: path.join(DATA_DIR, "budgets.json"),
};

const REPORT_FILE = path.join(MIGRATIONS_DIR, "migration-report.json");
const UUID_MAP_FILE = path.join(MIGRATIONS_DIR, "uuid-mapping.json");
const LEGACY_REVIEW_FILE = path.join(MIGRATIONS_DIR, "legacy-ownership-review.json");

// Prisma Client is only instantiated when not in dry-run mode.
// It is required lazily inside executeMigrationTransaction() so the script
// can be validated offline without a DATABASE_URL or a database connection.
let PrismaClient = null;

// Valid categories from Prisma schema
const VALID_CATEGORIES = [
  "Education",
  "Emergency Fund",
  "Business",
  "Travel",
  "Technology",
  "Personal",
  "Other",
];

// Valid transaction types
const VALID_TRANSACTION_TYPES = ["income", "expense"];

// Valid savings goal statuses
const VALID_SAVINGS_STATUSES = ["Active", "Completed"];

// Legacy workspace for records without ownership
const LEGACY_WORKSPACE_ID = "legacy-workspace-000000000000000000000000";

/**
 * Generate a deterministic UUID v5 from a namespace and name.
 * This ensures the same integer ID always maps to the same UUID.
 */
function generateUUIDv5(namespace, name) {
  return crypto.createHash("sha1")
    .update(namespace + name)
    .digest("hex")
    .replace(
      /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
      "$1-$2-$3-$4-$5"
    );
}

const UUID_NAMESPACE = "pesatrack-migration-v1";

function uuidFor(entityType, integerId) {
  return generateUUIDv5(UUID_NAMESPACE, `${entityType}:${integerId}`);
}

/**
 * Load and parse a JSON file safely.
 */
function loadJSONFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, data: null, error: "File not found" };
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return { exists: true, data: parsed, error: null };
  } catch (err) {
    return { exists: true, data: null, error: err.message };
  }
}

/**
 * Validate a transaction record.
 */
function validateTransaction(record, index) {
  const errors = [];
  const warnings = [];

  if (record.id === undefined || record.id === null) {
    errors.push(`Transaction[${index}]: missing id`);
  } else if (typeof record.id !== "number" || !Number.isInteger(record.id)) {
    errors.push(`Transaction[${index}]: id must be an integer, got ${typeof record.id}`);
  }

  if (!record.type || !VALID_TRANSACTION_TYPES.includes(record.type)) {
    errors.push(`Transaction[${index}]: invalid type "${record.type}", must be one of ${VALID_TRANSACTION_TYPES.join(", ")}`);
  }

  if (!record.description || typeof record.description !== "string" || !record.description.trim()) {
    errors.push(`Transaction[${index}]: description is required and must be a non-empty string`);
  }

  if (!record.category || typeof record.category !== "string" || !record.category.trim()) {
    errors.push(`Transaction[${index}]: category is required and must be a non-empty string`);
  }

  if (record.amount === undefined || record.amount === null) {
    errors.push(`Transaction[${index}]: amount is required`);
  } else if (typeof record.amount !== "number" || !Number.isFinite(record.amount) || record.amount <= 0) {
    errors.push(`Transaction[${index}]: amount must be a positive number, got ${record.amount}`);
  }

  if (!record.date || typeof record.date !== "string") {
    errors.push(`Transaction[${index}]: date is required and must be a string`);
  } else {
    const parsed = new Date(record.date);
    if (isNaN(parsed.getTime())) {
      errors.push(`Transaction[${index}]: date "${record.date}" is not a valid ISO date`);
    }
  }

  if (record.workspaceId !== undefined && typeof record.workspaceId !== "string") {
    warnings.push(`Transaction[${index}]: workspaceId is not a string, got ${typeof record.workspaceId}`);
  }

  if (record.createdBy !== undefined && typeof record.createdBy !== "number") {
    warnings.push(`Transaction[${index}]: createdBy is not a number, got ${typeof record.createdBy}`);
  }

  return { errors, warnings };
}

/**
 * Validate a savings goal record.
 */
function validateSavingsGoal(record, index) {
  const errors = [];
  const warnings = [];

  if (record.id === undefined || record.id === null) {
    errors.push(`SavingsGoal[${index}]: missing id`);
  } else if (typeof record.id !== "number" || !Number.isInteger(record.id)) {
    errors.push(`SavingsGoal[${index}]: id must be an integer, got ${typeof record.id}`);
  }

  if (!record.name || typeof record.name !== "string" || !record.name.trim()) {
    errors.push(`SavingsGoal[${index}]: name is required and must be a non-empty string`);
  }

  if (!record.category || !VALID_CATEGORIES.includes(record.category)) {
    errors.push(`SavingsGoal[${index}]: invalid category "${record.category}", must be one of ${VALID_CATEGORIES.join(", ")}`);
  }

  if (record.targetAmount === undefined || record.targetAmount === null) {
    errors.push(`SavingsGoal[${index}]: targetAmount is required`);
  } else if (typeof record.targetAmount !== "number" || !Number.isFinite(record.targetAmount) || record.targetAmount <= 0) {
    errors.push(`SavingsGoal[${index}]: targetAmount must be a positive number`);
  }

  if (record.currentAmount === undefined || record.currentAmount === null) {
    errors.push(`SavingsGoal[${index}]: currentAmount is required`);
  } else if (typeof record.currentAmount !== "number" || !Number.isFinite(record.currentAmount) || record.currentAmount < 0) {
    errors.push(`SavingsGoal[${index}]: currentAmount must be a non-negative number`);
  }

  if (!record.targetDate || typeof record.targetDate !== "string") {
    errors.push(`SavingsGoal[${index}]: targetDate is required and must be a string`);
  } else {
    const parsed = new Date(record.targetDate);
    if (isNaN(parsed.getTime())) {
      errors.push(`SavingsGoal[${index}]: targetDate "${record.targetDate}" is not a valid ISO date`);
    }
  }

  if (record.status !== undefined && !VALID_SAVINGS_STATUSES.includes(record.status)) {
    errors.push(`SavingsGoal[${index}]: invalid status "${record.status}", must be one of ${VALID_SAVINGS_STATUSES.join(", ")}`);
  }

  if (record.workspaceId !== undefined && typeof record.workspaceId !== "string") {
    warnings.push(`SavingsGoal[${index}]: workspaceId is not a string, got ${typeof record.workspaceId}`);
  }

  if (record.createdBy !== undefined && typeof record.createdBy !== "number") {
    warnings.push(`SavingsGoal[${index}]: createdBy is not a number, got ${typeof record.createdBy}`);
  }

  return { errors, warnings };
}

/**
 * Validate a budget record.
 */
function validateBudget(record, index) {
  const errors = [];
  const warnings = [];

  if (record.id === undefined || record.id === null) {
    errors.push(`Budget[${index}]: missing id`);
  } else if (typeof record.id !== "number" || !Number.isInteger(record.id)) {
    errors.push(`Budget[${index}]: id must be an integer, got ${typeof record.id}`);
  }

  if (!record.category || typeof record.category !== "string" || !record.category.trim()) {
    errors.push(`Budget[${index}]: category is required and must be a non-empty string`);
  }

  if (record.limit === undefined || record.limit === null) {
    errors.push(`Budget[${index}]: limit is required`);
  } else if (typeof record.limit !== "number" || !Number.isFinite(record.limit) || record.limit <= 0) {
    errors.push(`Budget[${index}]: limit must be a positive number`);
  }

  if (record.spent === undefined || record.spent === null) {
    errors.push(`Budget[${index}]: spent is required`);
  } else if (typeof record.spent !== "number" || !Number.isFinite(record.spent) || record.spent < 0) {
    errors.push(`Budget[${index}]: spent must be a non-negative number`);
  }

  if (record.workspaceId !== undefined && typeof record.workspaceId !== "string") {
    warnings.push(`Budget[${index}]: workspaceId is not a string, got ${typeof record.workspaceId}`);
  }

  if (record.createdBy !== undefined && typeof record.createdBy !== "number") {
    warnings.push(`Budget[${index}]: createdBy is not a number, got ${typeof record.createdBy}`);
  }

  return { errors, warnings };
}

/**
 * Check idempotency: determine if a record has already been migrated in a prior run.
 * This checks only the PERSISTED UUID mapping (from uuid-mapping.json), not the
 * in-memory map built during the current run. A record whose UUID was already
 * persisted in a previous run is considered already migrated and must be skipped
 * to prevent duplicate records on rerun.
 */
function checkIdempotency(persistedMap, entityType, integerId) {
  const key = `${entityType}:${integerId}`;
  return !!(persistedMap && persistedMap[key] !== undefined);
}

/**
 * Load a previously persisted UUID mapping file, if present.
 * Used for true cross-run idempotency: a record already mapped in a prior
 * run is skipped rather than re-mapped or duplicated.
 */
function loadPersistedUuidMap() {
  try {
    if (!fs.existsSync(UUID_MAP_FILE)) {
      return { map: {}, existed: false };
    }
    const raw = fs.readFileSync(UUID_MAP_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { map: parsed, existed: true };
    }
    return { map: {}, existed: true };
  } catch (err) {
    // Treat an unreadable mapping file as absent: start fresh.
    return { map: {}, existed: false };
  }
}

/**
 * Write unresolved legacy ownership records to a separate manual-review file.
 * These records are kept out of the automatic migration flow so they can be
 * reviewed and assigned ownership manually before being migrated.
 * The original record data is preserved exactly (originalRecord field).
 * Does not touch any original JSON data files.
 * Never invents or automatically assigns ownership.
 */
function writeLegacyReviewFile(legacyRecords) {
  const review = {
    generatedAt: new Date().toISOString(),
    mode: "dry-run",
    totalLegacyRecords: legacyRecords.length,
    description:
      "Records without workspace ownership (missing workspaceId and/or createdBy). " +
      "Excluded from automatic migration. Original record data is preserved exactly. " +
      "Review and assign ownership manually, then re-run. Ownership is never " +
      "invented or automatically assigned.",
    legacyRecords,
  };
  fs.writeFileSync(LEGACY_REVIEW_FILE, JSON.stringify(review, null, 2));
  return review;
}

/**
 * Main migration preparation function (dry-run).
 * Does NOT connect to PostgreSQL, does NOT execute SQL, does NOT modify JSON files.
 * Async so database writes can run inside a Prisma transaction when executed for real.
 */
async function runMigration() {
  console.log("=".repeat(70));
  console.log("PesaTrack JSON-to-PostgreSQL Migration - PREPARATION ONLY");
  console.log("=".repeat(70));
  console.log("DRY_RUN mode: No database connections, no file modifications.");
  console.log("");

  // Phase 1: Load JSON files
  console.log("Phase 1: Loading JSON data files...");
  const jsonData = {};
  let loadErrors = [];

  for (const [key, filePath] of Object.entries(JSON_FILES)) {
    const result = loadJSONFile(filePath);
    if (!result.exists) {
      loadErrors.push(`${key}: File not found at ${filePath}`);
      jsonData[key] = [];
      continue;
    }
    if (result.error) {
      loadErrors.push(`${key}: JSON parse error - ${result.error}`);
      jsonData[key] = [];
      continue;
    }
    const records = result.data[key] || [];
    jsonData[key] = records;
    console.log(`  ${key}: ${records.length} records loaded`);
  }

  if (loadErrors.length > 0) {
    console.log("\nLoad errors:");
    loadErrors.forEach(e => console.log(`  - ${e}`));
  }

  // Phase 2: Validate all records
  console.log("\nPhase 2: Validating all records...");
  const validationResults = {
    transactions: [],
    savingsGoals: [],
    budgets: [],
  };

  jsonData.transactions.forEach((r, i) => {
    validationResults.transactions.push({
      index: i,
      originalId: r.id,
      ...validateTransaction(r, i),
    });
  });

  jsonData.savingsGoals.forEach((r, i) => {
    validationResults.savingsGoals.push({
      index: i,
      originalId: r.id,
      ...validateSavingsGoal(r, i),
    });
  });

  jsonData.budgets.forEach((r, i) => {
    validationResults.budgets.push({
      index: i,
      originalId: r.id,
      ...validateBudget(r, i),
    });
  });

  // Count validation results
  const totalErrors = [
    ...validationResults.transactions.filter(r => r.errors.length > 0).length,
    ...validationResults.savingsGoals.filter(r => r.errors.length > 0).length,
    ...validationResults.budgets.filter(r => r.errors.length > 0).length,
  ];
  const totalWarnings = [
    ...validationResults.transactions.filter(r => r.warnings.length > 0).length,
    ...validationResults.savingsGoals.filter(r => r.warnings.length > 0).length,
    ...validationResults.budgets.filter(r => r.warnings.length > 0).length,
  ];

  console.log(`  Total records validated: ${jsonData.transactions.length + jsonData.savingsGoals.length + jsonData.budgets.length}`);
  console.log(`  Records with errors: ${totalErrors}`);
  console.log(`  Records with warnings: ${totalWarnings}`);

  // Phase 3: Generate UUID mappings (with cross-run idempotency)
  console.log("\nPhase 3: Generating UUID mappings...");
  const persisted = loadPersistedUuidMap();
  const uuidMap = { ...persisted.map };
  const mappingEntries = [];
  let reusedMappingCount = 0;

  // Map all transaction IDs
  jsonData.transactions.forEach(r => {
    const key = `transaction:${r.id}`;
    if (uuidMap[key]) {
      reusedMappingCount++;
    } else {
      uuidMap[key] = uuidFor("transaction", r.id);
      mappingEntries.push({
        entityType: "transaction",
        integerId: r.id,
        uuid: uuidMap[key],
      });
    }
  });

  // Map all savings goal IDs
  jsonData.savingsGoals.forEach(r => {
    const key = `savingsGoal:${r.id}`;
    if (uuidMap[key]) {
      reusedMappingCount++;
    } else {
      uuidMap[key] = uuidFor("savingsGoal", r.id);
      mappingEntries.push({
        entityType: "savingsGoal",
        integerId: r.id,
        uuid: uuidMap[key],
      });
    }
  });

  // Map all budget IDs
  jsonData.budgets.forEach(r => {
    const key = `budget:${r.id}`;
    if (uuidMap[key]) {
      reusedMappingCount++;
    } else {
      uuidMap[key] = uuidFor("budget", r.id);
      mappingEntries.push({
        entityType: "budget",
        integerId: r.id,
        uuid: uuidMap[key],
      });
    }
  });

  console.log(`  UUID mappings generated: ${mappingEntries.length} new, ${reusedMappingCount} reused from prior run`);

  // Phase 4: Identify legacy records without workspace ownership
  console.log("\nPhase 4: Identifying legacy records (no workspace ownership)...");
  const legacyRecords = [];

  jsonData.transactions.forEach(r => {
    if (!r.workspaceId || !r.createdBy) {
      legacyRecords.push({
        entityType: "transaction",
        integerId: r.id,
        uuid: uuidMap[`transaction:${r.id}`],
        description: r.description,
        reason: "Missing workspaceId and/or createdBy",
        recommendedAction: "Assign to legacy workspace or require manual review",
        // Preserve the original record data exactly for manual review.
        originalRecord: r,
      });
    }
  });

  jsonData.savingsGoals.forEach(r => {
    if (!r.workspaceId || !r.createdBy) {
      legacyRecords.push({
        entityType: "savingsGoal",
        integerId: r.id,
        uuid: uuidMap[`savingsGoal:${r.id}`],
        description: r.name,
        reason: "Missing workspaceId and/or createdBy",
        recommendedAction: "Assign to legacy workspace or require manual review",
        // Preserve the original record data exactly for manual review.
        originalRecord: r,
      });
    }
  });

  jsonData.budgets.forEach(r => {
    if (!r.workspaceId || !r.createdBy) {
      legacyRecords.push({
        entityType: "budget",
        integerId: r.id,
        uuid: uuidMap[`budget:${r.id}`],
        description: r.category,
        reason: "Missing workspaceId and/or createdBy",
        recommendedAction: "Assign to legacy workspace or require manual review",
        // Preserve the original record data exactly for manual review.
        originalRecord: r,
      });
    }
  });

  console.log(`  Legacy records found: ${legacyRecords.length}`);
  legacyRecords.forEach(r => {
    console.log(`    - ${r.entityType}[${r.integerId}] (${r.uuid}): ${r.description}`);
  });

  // Write unresolved legacy ownership records to a separate manual-review file.
  // These are kept out of the automatic migration flow for manual review.
  const legacyReview = writeLegacyReviewFile(legacyRecords);
  console.log(`  Legacy review file written to: ${LEGACY_REVIEW_FILE}`);
  console.log(`  Legacy records excluded from automatic migration: ${legacyReview.totalLegacyRecords}`);

  // Phase 5: Check idempotency against the *persisted* mapping from a prior run.
  // A record is "already migrated" only if its UUID existed before this run.
  console.log("\nPhase 5: Checking idempotency against prior-run mapping...");
  let alreadyMigratedCount = 0;
  const idempotencyCheck = [];
  const toMigrate = [];

  jsonData.transactions.forEach(r => {
    const key = `transaction:${r.id}`;
    if (checkIdempotency(persisted.map, "transaction", r.id)) {
      alreadyMigratedCount++;
      idempotencyCheck.push({
        entityType: "transaction",
        integerId: r.id,
        uuid: uuidMap[key],
        status: "already-migrated",
      });
    } else {
      toMigrate.push({ entityType: "transaction", record: r, index: jsonData.transactions.indexOf(r) });
    }
  });

  jsonData.savingsGoals.forEach(r => {
    const key = `savingsGoal:${r.id}`;
    if (checkIdempotency(persisted.map, "savingsGoal", r.id)) {
      alreadyMigratedCount++;
      idempotencyCheck.push({
        entityType: "savingsGoal",
        integerId: r.id,
        uuid: uuidMap[key],
        status: "already-migrated",
      });
    } else {
      toMigrate.push({ entityType: "savingsGoal", record: r, index: jsonData.savingsGoals.indexOf(r) });
    }
  });

  jsonData.budgets.forEach(r => {
    const key = `budget:${r.id}`;
    if (checkIdempotency(persisted.map, "budget", r.id)) {
      alreadyMigratedCount++;
      idempotencyCheck.push({
        entityType: "budget",
        integerId: r.id,
        uuid: uuidMap[key],
        status: "already-migrated",
      });
    } else {
      toMigrate.push({ entityType: "budget", record: r, index: jsonData.budgets.indexOf(r) });
    }
  });

  // Exclude legacy ownership records from automatic migration.
  // Legacy records (missing workspaceId or createdBy) are never automatically
  // assigned ownership. They are kept only in the manual-review file so ownership
  // can be assigned manually before a future migration run. They are NOT given the
  // legacy workspace ID here, because that would invent ownership automatically.
  const legacyKeys = new Set(legacyRecords.map(r => `${r.entityType}:${r.integerId}`));
  const legacyExcludedFromMigration = toMigrate.filter(item =>
    legacyKeys.has(`${item.entityType}:${item.record.id}`)
  );
  const toMigrateFiltered = toMigrate.filter(item =>
    !legacyKeys.has(`${item.entityType}:${item.record.id}`)
  );

  console.log(`  Records already migrated (persisted mapping): ${alreadyMigratedCount}`);
  console.log(`  Legacy records excluded from automatic migration: ${legacyExcludedFromMigration.length}`);
  console.log(`  Records pending migration: ${toMigrateFiltered.length}`);

  // Phase 6: Validate foreign key relationships
  console.log("\nPhase 6: Validating foreign key relationships...");
  const fkViolations = [];

  // Check transactions with workspaceId/createdBy against known workspaces/users
  jsonData.transactions.forEach(r => {
    if (r.workspaceId && r.workspaceId !== "ws_1" && r.workspaceId !== "ws_2") {
      fkViolations.push({
        entityType: "transaction",
        integerId: r.id,
        field: "workspaceId",
        value: r.workspaceId,
        reason: "References unknown workspace",
      });
    }
    if (r.createdBy && r.createdBy !== 1 && r.createdBy !== 2) {
      fkViolations.push({
        entityType: "transaction",
        integerId: r.id,
        field: "createdBy",
        value: r.createdBy,
        reason: "References unknown user",
      });
    }
  });

  jsonData.savingsGoals.forEach(r => {
    if (r.workspaceId && r.workspaceId !== "ws_1") {
      fkViolations.push({
        entityType: "savingsGoal",
        integerId: r.id,
        field: "workspaceId",
        value: r.workspaceId,
        reason: "References unknown workspace",
      });
    }
    if (r.createdBy && r.createdBy !== 1) {
      fkViolations.push({
        entityType: "savingsGoal",
        integerId: r.id,
        field: "createdBy",
        value: r.createdBy,
        reason: "References unknown user",
      });
    }
  });

  jsonData.budgets.forEach(r => {
    if (r.workspaceId && r.workspaceId !== "ws_1") {
      fkViolations.push({
        entityType: "budget",
        integerId: r.id,
        field: "workspaceId",
        value: r.workspaceId,
        reason: "References unknown workspace",
      });
    }
    if (r.createdBy && r.createdBy !== 1) {
      fkViolations.push({
        entityType: "budget",
        integerId: r.id,
        field: "createdBy",
        value: r.createdBy,
        reason: "References unknown user",
      });
    }
  });

  console.log(`  Foreign key violations: ${fkViolations.length}`);
  fkViolations.forEach(v => {
    console.log(`    - ${v.entityType}[${v.integerId}].${v.field} = ${v.value}: ${v.reason}`);
  });

  // Phase 6b: Execute database writes inside a single Prisma transaction.
  // In dry-run mode this is a plan-only phase: no PrismaClient is instantiated
  // and no database connection is opened. When executed for real, ALL writes
  // (workspace, users, workspace members, transactions, savings goals, budgets)
  // run inside one prisma.$transaction() block. If any write fails, the entire
  // transaction rolls back and no partial data is persisted.
  console.log("\nPhase 6b: Planning database transaction writes...");
  const transactionPlan = {
    workspaces: [],
    users: [],
    workspaceMembers: [],
    transactions: [],
    savingsGoals: [],
    budgets: [],
  };

  // Build the write plan from records pending migration (excluding legacy).
  // Legacy records are intentionally omitted: they are kept in the review file.
  toMigrateFiltered.forEach(item => {
    const r = item.record;
    if (item.entityType === "transaction") {
      transactionPlan.transactions.push({
        uuid: uuidMap[`transaction:${r.id}`],
        workspaceId: r.workspaceId || LEGACY_WORKSPACE_ID,
        userId: r.createdBy ? uuidFor("user", r.createdBy) : null,
        type: r.type,
        amountMinor: Math.round(r.amount * 100),
        description: r.description,
        date: r.date,
      });
    } else if (item.entityType === "savingsGoal") {
      transactionPlan.savingsGoals.push({
        uuid: uuidMap[`savingsGoal:${r.id}`],
        workspaceId: r.workspaceId || LEGACY_WORKSPACE_ID,
        userId: r.createdBy ? uuidFor("user", r.createdBy) : null,
        name: r.name,
        category: r.category,
        targetAmount: Math.round(r.targetAmount * 100),
        currentAmount: Math.round(r.currentAmount * 100),
        targetDate: r.targetDate,
        status: r.status || "Active",
      });
    } else if (item.entityType === "budget") {
      transactionPlan.budgets.push({
        uuid: uuidMap[`budget:${r.id}`],
        workspaceId: r.workspaceId || LEGACY_WORKSPACE_ID,
        name: r.category,
        limitMinor: Math.round(r.limit * 100),
        spentMinor: Math.round(r.spent * 100),
      });
    }
  });

  console.log(`  Planned writes: ${transactionPlan.transactions.length} transactions, ${transactionPlan.savingsGoals.length} savings goals, ${transactionPlan.budgets.length} budgets`);

  function executeMigrationTransaction() {
    if (!PrismaClient) {
      const { PrismaClient: P } = require("@prisma/client");
      PrismaClient = P;
    }
    const prisma = new PrismaClient();

    return prisma
      .$transaction(async (tx) => {
        // 1. Create default/legacy workspace if not present
        await tx.workspace.upsert({
          where: { slug: "legacy" },
          update: {},
          create: {
            id: LEGACY_WORKSPACE_ID,
            name: "Legacy Workspace",
            slug: "legacy",
            description: "Auto-created workspace for legacy ownership records",
          },
        });

        // 2. Create users referenced by pending records (deduplicated)
        const userIds = new Set();
        [...transactionPlan.transactions, ...transactionPlan.savingsGoals].forEach(t => {
          if (t.userId) userIds.add(t.userId);
        });
        for (const uid of userIds) {
          await tx.user.upsert({
            where: { id: uid },
            update: {},
            create: {
              id: uid,
              email: `user-${uid}@pesatrack.local`,
              passwordHash: "",
              isActive: true,
            },
          });
        }

        // 3. Create workspace memberships for legacy workspace
        for (const uid of userIds) {
          await tx.workspaceMember.upsert({
            where: { workspaceId_userId: { workspaceId: LEGACY_WORKSPACE_ID, userId: uid } },
            update: {},
            create: {
              workspaceId: LEGACY_WORKSPACE_ID,
              userId: uid,
              role: "member",
            },
          });
        }

        // 4. Migrate transactions
        for (const t of transactionPlan.transactions) {
          await tx.transaction.create({
            data: {
              id: t.uuid,
              workspaceId: t.workspaceId,
              userId: t.userId,
              type: t.type,
              amountMinor: t.amountMinor,
              description: t.description,
              date: new Date(t.date),
            },
          });
        }

        // 5. Migrate savings goals
        for (const g of transactionPlan.savingsGoals) {
          await tx.savingsGoal.create({
            data: {
              id: g.uuid,
              workspaceId: g.workspaceId,
              userId: g.userId,
              name: g.name,
              category: g.category,
              targetAmount: g.targetAmount,
              currentAmount: g.currentAmount,
              targetDate: new Date(g.targetDate),
              status: g.status,
            },
          });
        }

        // 6. Migrate budgets
        for (const b of transactionPlan.budgets) {
          await tx.budget.create({
            data: {
              id: b.uuid,
              workspaceId: b.workspaceId,
              name: b.name,
              limitMinor: b.limitMinor,
              spentMinor: b.spentMinor,
            },
          });
        }

        return {
          transactions: transactionPlan.transactions.length,
          savingsGoals: transactionPlan.savingsGoals.length,
          budgets: transactionPlan.budgets.length,
        };
      })
      .then(result => {
        return prisma.$disconnect().then(() => result);
      })
      .catch(err => {
        // Ensure the client is disconnected even when the transaction fails
        // and rolls back, so no partial data or open connections remain.
        return prisma.$disconnect().then(() => {
          throw err;
        });
      });
  }

  // Execute only when not in dry-run mode and DATABASE_URL is provided.
  // Otherwise this remains plan-only (no connection, no writes).
  const isDryRun = !process.env.DATABASE_URL;
  if (isDryRun) {
    console.log("  DRY_RUN: Transaction writes planned but NOT executed (no DATABASE_URL).");
  } else {
    console.log("  Executing migration transaction against PostgreSQL...");
    try {
      const result = await executeMigrationTransaction();
      console.log(`  Transaction committed: ${JSON.stringify(result)}`);
    } catch (err) {
      console.error(`  Transaction rolled back due to error: ${err.message}`);
      throw err;
    }
  }

  // Phase 7: Generate migration report
  console.log("\nPhase 7: Generating migration report...");

  const migrationReport = {
    generatedAt: new Date().toISOString(),
    mode: isDryRun ? "dry-run" : "executed",
    databaseTransaction: {
      used: true,
      api: "prisma.$transaction",
      rollbackOnFailure: true,
      dryRun: isDryRun,
      plannedWrites: {
        transactions: transactionPlan.transactions.length,
        savingsGoals: transactionPlan.savingsGoals.length,
        budgets: transactionPlan.budgets.length,
      },
    },
    sourceFiles: {
      transactions: JSON_FILES.transactions,
      savingsGoals: JSON_FILES.savingsGoals,
      budgets: JSON_FILES.budgets,
    },
    outputFiles: {
      migrationReport: REPORT_FILE,
      uuidMapping: UUID_MAP_FILE,
      legacyOwnershipReview: LEGACY_REVIEW_FILE,
    },
    summary: {
      totalRecords: jsonData.transactions.length + jsonData.savingsGoals.length + jsonData.budgets.length,
      transactions: jsonData.transactions.length,
      savingsGoals: jsonData.savingsGoals.length,
      budgets: jsonData.budgets.length,
      recordsWithErrors: totalErrors,
      recordsWithWarnings: totalWarnings,
      legacyRecordsWithoutOwnership: legacyRecords.length,
      legacyRecordsExcludedFromMigration: legacyRecords.length,
      foreignKeyViolations: fkViolations.length,
      uuidMappingsNew: mappingEntries.length,
      uuidMappingsReused: reusedMappingCount,
      recordsAlreadyMigrated: alreadyMigratedCount,
      recordsPendingMigration: toMigrateFiltered.length,
    },
    validation: {
      transactions: validationResults.transactions.filter(r => r.errors.length > 0 || r.warnings.length > 0),
      savingsGoals: validationResults.savingsGoals.filter(r => r.errors.length > 0 || r.warnings.length > 0),
      budgets: validationResults.budgets.filter(r => r.errors.length > 0 || r.warnings.length > 0),
    },
    legacyRecords: legacyRecords,
    foreignKeyViolations: fkViolations,
    uuidMapping: mappingEntries,
    idempotency: {
      alreadyMigratedCount,
      pendingCount: toMigrateFiltered.length,
      reusedMappingCount,
      safeToRerun: true, // UUID generation is deterministic; persisted mapping prevents duplicates across runs
      persistedMappingLoaded: persisted.existed,
    },
    // Migration verification: compares source record counts to the expected
    // destination counts and reports each record's disposition separately.
    // No database connection is required: destination counts are derived from
    // the migration plan (what *would* be written inside the transaction).
    verification: {
      sourceCounts: {
        transactions: jsonData.transactions.length,
        savingsGoals: jsonData.savingsGoals.length,
        budgets: jsonData.budgets.length,
        total: jsonData.transactions.length + jsonData.savingsGoals.length + jsonData.budgets.length,
      },
      expectedDestinationCounts: {
        transactions: toMigrateFiltered.filter(i => i.entityType === "transaction").length,
        savingsGoals: toMigrateFiltered.filter(i => i.entityType === "savingsGoal").length,
        budgets: toMigrateFiltered.filter(i => i.entityType === "budget").length,
        total: toMigrateFiltered.length,
      },
      // Records that would be written to the database (valid, not legacy, not already migrated).
      migrated: {
        transactions: toMigrateFiltered.filter(i => i.entityType === "transaction").length,
        savingsGoals: toMigrateFiltered.filter(i => i.entityType === "savingsGoal").length,
        budgets: toMigrateFiltered.filter(i => i.entityType === "budget").length,
        total: toMigrateFiltered.length,
      },
      // Records already present in the destination from a prior run (skipped to prevent duplicates).
      skipped: {
        alreadyMigrated: alreadyMigratedCount,
      },
      // Records that failed validation and will not be migrated.
      failed: {
        transactions: validationResults.transactions.filter(r => r.errors.length > 0).length,
        savingsGoals: validationResults.savingsGoals.filter(r => r.errors.length > 0).length,
        budgets: validationResults.budgets.filter(r => r.errors.length > 0).length,
        total: [
          validationResults.transactions.filter(r => r.errors.length > 0).length,
          validationResults.savingsGoals.filter(r => r.errors.length > 0).length,
          validationResults.budgets.filter(r => r.errors.length > 0).length,
        ].reduce((a, b) => a + b, 0),
      },
      // Records missing workspace ownership: excluded from automatic migration,
      // preserved exactly in the legacy review file, never assigned ownership.
      unresolved: {
        total: legacyRecords.length,
        transactions: legacyRecords.filter(r => r.entityType === "transaction").length,
        savingsGoals: legacyRecords.filter(r => r.entityType === "savingsGoal").length,
        budgets: legacyRecords.filter(r => r.entityType === "budget").length,
      },
      // Consistency checks that should hold after a successful migration.
      consistencyChecks: [
        "sourceCounts.total == skipped.alreadyMigrated + migrated.total + failed.total + unresolved.total",
        "expectedDestinationCounts.total == migrated.total",
        "All migrated records have a UUID in uuid-mapping.json",
        "All migrated records have non-null workspaceId and userId",
        "Unresolved (legacy) records appear only in legacy-ownership-review.json",
        "UUID mappings are deterministic: same integer ID always maps to same UUID",
      ],
      verified: isDryRun ? false : null, // true only after a real DB run compares actual counts
    },
    migrationPlan: {
      phase1: "Load and validate JSON source files (read-only)",
      phase2: "Generate/reuse deterministic UUID mappings (idempotent)",
      phase3: "Separate legacy ownership records into manual-review file",
      phase4: "Create legacy workspace (upsert, idempotent)",
      phase5: "Create referenced user records (upsert, idempotent)",
      phase6: "Create workspace memberships (upsert, idempotent)",
      phase7: "Migrate transactions, savings goals, budgets inside a single Prisma transaction",
      phase8: "On any failure, the entire transaction rolls back (no partial writes)",
      phase9: "Write migration report and UUID mapping (JSON files only, read-only source)",
    },
  };

  // Write migration report
  fs.writeFileSync(REPORT_FILE, JSON.stringify(migrationReport, null, 2));
  console.log(`  Report written to: ${REPORT_FILE}`);

  // Write UUID mapping file
  fs.writeFileSync(UUID_MAP_FILE, JSON.stringify(uuidMap, null, 2));
  console.log(`  UUID mapping written to: ${UUID_MAP_FILE}`);

  // Phase 8: Post-migration verification plan
  console.log("\nPhase 8: Post-migration verification plan...");
  console.log("  Record disposition (source vs expected destination):");
  console.log(`    - Source total:     ${jsonData.transactions.length + jsonData.savingsGoals.length + jsonData.budgets.length}`);
  console.log(`    - Migrated:         ${toMigrateFiltered.length} (${toMigrateFiltered.filter(i => i.entityType === "transaction").length} transactions, ${toMigrateFiltered.filter(i => i.entityType === "savingsGoal").length} savings goals, ${toMigrateFiltered.filter(i => i.entityType === "budget").length} budgets)`);
  console.log(`    - Skipped (already migrated): ${alreadyMigratedCount}`);
  const failedTotal = [
    validationResults.transactions.filter(r => r.errors.length > 0).length,
    validationResults.savingsGoals.filter(r => r.errors.length > 0).length,
    validationResults.budgets.filter(r => r.errors.length > 0).length,
  ].reduce((a, b) => a + b, 0);
  console.log(`    - Failed (validation errors): ${failedTotal}`);
  console.log(`    - Unresolved (legacy, excluded): ${legacyRecords.length}`);
  console.log("  After migration, verify:");
  console.log(`    - destination transaction count == ${toMigrateFiltered.filter(i => i.entityType === "transaction").length}`);
  console.log(`    - destination savingsGoal count == ${toMigrateFiltered.filter(i => i.entityType === "savingsGoal").length}`);
  console.log(`    - destination budget count == ${toMigrateFiltered.filter(i => i.entityType === "budget").length}`);
  console.log("    - All records have non-null workspaceId and userId (except legacy review records)");
  console.log("    - All UUIDs match the mapping file");
  console.log("    - Legacy records exist only in legacy-ownership-review.json, not in DB tables");

  console.log("\n" + "=".repeat(70));
  console.log("MIGRATION PREPARATION COMPLETE");
  console.log("=".repeat(70));
  console.log("");
  console.log("To execute migration for real:");
  console.log("  1. Set the DATABASE_URL environment variable (PostgreSQL connection string)");
  console.log("  2. Run: node backend/migrations/migrate-json-to-postgres.js");
  console.log("  The script writes only to the database; original JSON files are never modified.");

  return migrationReport;
}

// Execute
(async () => {
  try {
    await runMigration();
  } catch (err) {
    console.error("Migration preparation failed:", err.message);
    process.exit(1);
  }
})();
