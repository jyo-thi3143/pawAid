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

const app = express();

const MONGO_URI = process.env.MONGO_URI;
let mongoConnectionPromise = null;

app.use(cors());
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

app.use("/api", async (req, res, next) => {
  // Admin login and user logout can respond without MongoDB.
  // All other database-backed API requests use the shared connection.
  if (
    req.method === "POST" &&
    ["/admin/login", "/auth/logout"].includes(req.path)
  ) {
    return next();
  }

  try {
    await connectToDatabase();
    next();
  } catch (error) {
    logServerFailure("mongo_connection_failed", error, { mongoReadyState: mongoose.connection.readyState });

    res.status(500).json({
      message: "Database connection failed"
    });
  }
});

// Authentication
const authRoutes = require("./routes/auth");

app.use("/api/auth", authRoutes);

// Admin routes
const { router: adminRoutes } = require("./admin");

app.use("/api/admin", adminRoutes);

// Vet routes
const vetRoutes = require("./routes/vets");

app.use("/api/vets", vetRoutes);

// Product routes
const productRoutes = require("./routes/products");

app.use("/api/products", productRoutes);

// Stripe routes
const stripeRoutes = require("./routes/stripe");

app.use("/api/stripe", stripeRoutes);

// API health check
app.get("/api", (req, res) => {
  res.json({
    message: "PawAid API is running!"
  });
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