
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const dotenv = require("dotenv");
dotenv.config();

const { rateLimit } = require("express-rate-limit");

const transactionRoutes = require("./routes/transactionRoutes");
const savingsGoalRoutes = require("./routes/savingsGoalRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const budgetRoutes = require("./routes/budgetRoutes");
const customerRoutes = require("./routes/customerRoutes");
const customerChargeRoutes = require("./routes/customerChargeRoutes");
const customerPaymentRoutes = require("./routes/customerPaymentRoutes");
const receivablesRoutes = require("./routes/receivablesRoutes");
const authRoutes = require("./routes/authRoutes");
const { authenticateToken } = require("./middleware/authMiddleware");
const { requireRole, requireWorkspaceAccess } = require("./middleware/rbacMiddleware");

const app = express();
const PORT = process.env.PORT || 5000;

// ---------------------------------------------------------------------------
// Manual cookie parsing middleware (no cookie-parser package)
// Populates req.cookies as an object for use by authMiddleware.
// ---------------------------------------------------------------------------
function parseCookiesMiddleware(req, res, next) {
  req.cookies = {};
  if (req.headers.cookie) {
    req.headers.cookie.split(";").forEach((cookie) => {
      const [name, ...valueParts] = cookie.split("=");
      if (name) {
        req.cookies[name.trim()] = valueParts.join("=").trim();
      }
    });
  }
  next();
}

app.use(parseCookiesMiddleware);

// Security middleware
app.use(helmet());

// CORS for credentialed requests — specific origin, no wildcard
app.use(
  cors({
    origin: process.env.FRONTEND_URL || "http://localhost:3000",
    credentials: true,
  })
);

app.use(express.json({ limit: "10kb" }));

app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-7",
  legacyHeaders: false,
}));

// Homepage
app.get("/", (req, res) => {
  res.json({
    message: "Welcome to PesaTrack API",
    status: "Running",
  });
});

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "PesaTrack backend is healthy",
  });
});

// Transaction routes (authenticated + workspace access)
app.use("/api/transactions", authenticateToken, requireWorkspaceAccess(), transactionRoutes);

// Savings goals routes (authenticated + workspace access)
app.use("/api/savings-goals", authenticateToken, requireWorkspaceAccess(), savingsGoalRoutes);

// Budget routes (authenticated + workspace access)
app.use("/api/budgets", authenticateToken, requireWorkspaceAccess(), budgetRoutes);

// Customer routes (authenticated + workspace access)
app.use("/api/customers", authenticateToken, requireWorkspaceAccess(), customerRoutes);

// Customer charge routes (authenticated + workspace access)
app.use(
  "/api/customers/:id/charges",
  authenticateToken,
  requireWorkspaceAccess(),
  customerChargeRoutes
);

// Customer payment routes (authenticated + workspace access)
app.use(
  "/api/customers/:id/payments",
  authenticateToken,
  requireWorkspaceAccess(),
  customerPaymentRoutes
);

// Customer statement routes (authenticated + workspace access)
app.use(
  "/api/customers/:id/statement",
  authenticateToken,
  requireWorkspaceAccess(),
  receivablesRoutes
);

// Receivables overview routes (authenticated + workspace access)
app.use(
  "/api/receivables",
  authenticateToken,
  requireWorkspaceAccess(),
  receivablesRoutes
);

// Analytics routes (authenticated + workspace access)
app.use("/api/analytics", authenticateToken, requireWorkspaceAccess(), analyticsRoutes);

// Auth routes (registration, login, logout)
app.use("/api/auth", authRoutes);

// Start server
const server = app.listen(PORT, (err) => {
  if (err) {
    if (err.code === "EADDRINUSE") {
      console.error(`\n❌ Port ${PORT} is already in use.`);
      console.error("   Another instance of the server may be running.");
      console.error("   Fix: Stop the other process (Ctrl+C in its terminal) or kill it, then retry.");
      console.error(`   Or set a different port: PORT=5001 npm start\n`);
    } else {
      console.error("Failed to start server:", err.message);
    }
    process.exit(1);
  }
  console.log(`PesaTrack backend running on http://localhost:${PORT}`);
});

// Graceful shutdown
process.on("SIGINT", () => {
  console.log("\nShutting down server...");
  server.close(() => {
    console.log("Server closed. Port released.");
    process.exit(0);
  });
});

process.on("SIGTERM", () => {
  console.log("\nShutting down server...");
  server.close(() => {
    console.log("Server closed. Port released.");
    process.exit(0);
  });
});
