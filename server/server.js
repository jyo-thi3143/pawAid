require("dotenv").config({
  path: require("path").join(__dirname, "../.env"),
  quiet: true
});

const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const path = require("path");
const os = require("os");
const { logServerFailure } = require("./utils/serverDiagnostics");

const { isSameOrigin } = require("./middleware/requestOrigin");

const app = express();

const MONGO_URI = process.env.MONGO_URI;
let mongoConnectionPromise = null;

app.use("/api", cors((req, done) => {
  const origin = req.get("origin");
  done(null, { origin: isSameOrigin(req, origin) ? origin : false });
}));
app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));
app.use(express.json());
app.use(express.static(path.join(__dirname, "../client")));

async function connectToDatabase() {
  if (mongoose.connection.readyState === 1) {
    return;
  }

  if (!MONGO_URI) {
    throw Object.assign(new Error("MONGO_URI environment variable is not set"), { code: "MONGO_URI_MISSING" });
  }

  if (!mongoConnectionPromise) {
    mongoConnectionPromise = mongoose.connect(MONGO_URI).finally(() => {
      mongoConnectionPromise = null;
    });
  }

  await mongoConnectionPromise;
}

async function requireDatabase(req, res, next) {
  try {
    await connectToDatabase();
    next();
  } catch (error) {
    logServerFailure("mongo_connection_failed", error, { mongoReadyState: mongoose.connection.readyState });

    res.status(500).json({
      message: "Database connection failed"
    });
  }
}

// Authentication
const authRoutes = require("./routes/auth");

app.use("/api/auth", (req, res, next) => req.method === "POST" && req.path === "/logout"
  ? next() : requireDatabase(req, res, next), authRoutes);

// Admin routes
const { router: adminRoutes } = require("./admin");

app.use("/api/admin", (req, res, next) => req.path === "/logout" || req.path === "/me"
  ? next() : requireDatabase(req, res, next), adminRoutes);

// Vet routes
const vetRoutes = require("./routes/vets");

app.use("/api/vets", requireDatabase, vetRoutes);

// Product routes
const productRoutes = require("./routes/products");

app.use("/api/products", requireDatabase, productRoutes);

// Stripe routes
const stripeRoutes = require("./routes/stripe");

app.use("/api/stripe", requireDatabase, stripeRoutes);

// API health check
app.get("/api", (req, res) => {
  res.json({
    message: "PawAid API is running!"
  });
});

app.use("/api", (req, res) => res.status(404).json({ message: "API route not found." }));
app.use("/api", (error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.status === 400 || error.status === 413) {
    return res.status(error.status).json({ message: "Invalid request body." });
  }
  logServerFailure("api_request_failed", error, {});
  return res.status(500).json({ message: "Unable to complete the request." });
});

// Serve the frontend for non-API routes
app.get("*splat", (req, res) => {
  res.sendFile(path.join(__dirname, "../client/index.html"));
});

const PORT = process.env.PORT || 5001;
const HOST = "0.0.0.0";

function getNetworkUrls(port) {
  const interfaces = os.networkInterfaces();
  const urls = [];

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;

    for (const entry of entries) {
      const isIpv4 = entry.family === "IPv4" || entry.family === 4;

      if (isIpv4 && !entry.internal) {
        urls.push(`http://${entry.address}:${port}`);
      }
    }
  }

  return urls;
}

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Server running at http://localhost:${PORT}`);

    const networkUrls = getNetworkUrls(PORT);

    if (networkUrls.length > 0) {
      console.log("Network URL(s):");

      networkUrls.forEach((url) => {
        console.log(`   ${url}`);
      });
    }
  });
}

module.exports = app;