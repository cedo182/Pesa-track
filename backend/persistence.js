// PesaTrack Persistence Helper
//
// Atomic JSON persistence (temporary file + rename) plus a reusable rollback
// wrapper. A failed saveData() never leaves the in-memory financial
// collection in a state that differs from the last successfully persisted
// state.

const fs = require("fs");
const path = require("path");

/**
 * Ensure the directory for a data file exists.
 */
function ensureDataDir(dataDir) {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
}

/**
 * Atomically persist a payload object to a JSON file.
 *
 * Writes to a .tmp file then renames it over the original. The rename is
 * atomic on the same filesystem, and the original file is never opened for
 * writing, so a failure during writeFileSync leaves the existing file
 * completely intact.
 */
function saveData(dataFile, payload) {
  ensureDataDir(path.dirname(dataFile));
  const tmp = dataFile + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, dataFile); // atomic on same filesystem
}

/**
 * Execute an in-memory mutation and persist it.
 *
 * If persist() throws, the in-memory state is restored to its pre-mutation
 * snapshot via previous.restore() before the error is re-thrown, so the
 * caller can return a consistent 500 response without exposing internals.
 *
 * @param {Object} previous   { restore: Function } capturing pre-mutation state
 * @param {Function} mutate   Performs the in-memory change
 * @param {Function} persist  Calls saveData(); must throw on failure
 */
function withRollback(previous, mutate, persist) {
  try {
    mutate();
    persist();
  } catch (err) {
    previous.restore();
    throw err;
  }
}

module.exports = { ensureDataDir, saveData, withRollback };
