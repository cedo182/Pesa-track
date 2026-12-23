// Stage 8 Phase 4C — JWT secret security tests for production enforcement.
// Covers config/auth.js validation of JWT_SECRET across environments:
//   - Development: missing JWT_SECRET falls back to dev secret with warning
//   - Production: missing JWT_SECRET throws at startup
//   - Production: provided JWT_SECRET loads successfully
//   - Production: blank / whitespace JWT_SECRET throws at startup
//   - Production: dev-fallback value rejected in production
//   - Development: provided JWT_SECRET is used as-is
//
// Uses Node.js built-in node:test and node:assert. Clears the require cache
// between tests so config/auth.js re-runs with the current environment
// variables. Secret values are never printed to logs.

const { test, afterEach } = require("node:test");
const assert = require("node:assert");

const AUTH_MODULE_PATH = "../config/auth";

function requireAuthConfig() {
  // Clear cache so the module re-runs with the current env vars.
  delete require.cache[require.resolve(AUTH_MODULE_PATH)];
  return require(AUTH_MODULE_PATH);
}

function envSnapshot() {
  return {
    NODE_ENV: process.env.NODE_ENV,
    JWT_SECRET: process.env.JWT_SECRET,
  };
}

function restoreEnv(snapshot) {
  if (snapshot.NODE_ENV === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = snapshot.NODE_ENV;
  }
  if (snapshot.JWT_SECRET === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = snapshot.JWT_SECRET;
  }
}

afterEach(() => {
  // Restore a clean dev state and clear the module cache after each test.
  process.env.NODE_ENV = "development";
  delete process.env.JWT_SECRET;
  delete require.cache[require.resolve(AUTH_MODULE_PATH)];
});

test("Development: missing JWT_SECRET falls back to dev secret with warning", () => {
  const snapshot = envSnapshot();
  process.env.NODE_ENV = "development";
  delete process.env.JWT_SECRET;

  const warnMessages = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnMessages.push(args.join(" "));

  try {
    const { authConfig } = requireAuthConfig();
    assert.strictEqual(
      authConfig.jwtSecret,
      "dev-secret-change-in-production",
      "expected dev fallback secret in development"
    );
    assert(
      warnMessages.some((m) => m.includes("JWT_SECRET")),
      "expected a console.warn about JWT_SECRET"
    );
    assert(
      warnMessages.every((m) => !m.includes("dev-secret-change-in-production")),
      "secret value must not be printed to logs"
    );
  } finally {
    console.warn = originalWarn;
    restoreEnv(snapshot);
  }
});

test("Development: provided JWT_SECRET is used as-is", () => {
  const snapshot = envSnapshot();
  process.env.NODE_ENV = "development";
  process.env.JWT_SECRET = "my-dev-secret-12345";

  const warnMessages = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnMessages.push(args.join(" "));

  try {
    const { authConfig } = requireAuthConfig();
    assert.strictEqual(authConfig.jwtSecret, "my-dev-secret-12345");
    assert.strictEqual(warnMessages.length, 0, "expected no warning when secret is set");
  } finally {
    console.warn = originalWarn;
    restoreEnv(snapshot);
  }
});

test("Production: missing JWT_SECRET throws at startup", () => {
  const snapshot = envSnapshot();
  process.env.NODE_ENV = "production";
  delete process.env.JWT_SECRET;

  assert.throws(
    () => requireAuthConfig(),
    /JWT_SECRET/,
    "expected startup to throw when JWT_SECRET is missing in production"
  );

  restoreEnv(snapshot);
});

test("Production: empty-string JWT_SECRET throws at startup", () => {
  const snapshot = envSnapshot();
  process.env.NODE_ENV = "production";
  process.env.JWT_SECRET = "";

  assert.throws(
    () => requireAuthConfig(),
    /JWT_SECRET/,
    "expected startup to throw when JWT_SECRET is an empty string in production"
  );

  restoreEnv(snapshot);
});

test("Production: whitespace-only JWT_SECRET throws at startup", () => {
  const snapshot = envSnapshot();
  process.env.NODE_ENV = "production";
  process.env.JWT_SECRET = "   ";

  assert.throws(
    () => requireAuthConfig(),
    /JWT_SECRET/,
    "expected startup to throw when JWT_SECRET is whitespace-only in production"
  );

  restoreEnv(snapshot);
});

test("Production: dev-fallback value is rejected in production", () => {
  const snapshot = envSnapshot();
  process.env.NODE_ENV = "production";
  process.env.JWT_SECRET = "dev-secret-change-in-production";

  assert.throws(
    () => requireAuthConfig(),
    /JWT_SECRET/,
    "expected startup to throw when JWT_SECRET equals the dev fallback in production"
  );

  restoreEnv(snapshot);
});

test("Production: provided JWT_SECRET loads successfully", () => {
  const snapshot = envSnapshot();
  process.env.NODE_ENV = "production";
  process.env.JWT_SECRET = "production-secret-12345";

  const { authConfig } = requireAuthConfig();
  assert.strictEqual(authConfig.jwtSecret, "production-secret-12345");

  restoreEnv(snapshot);
});
