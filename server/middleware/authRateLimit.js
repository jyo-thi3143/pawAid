const { createHmac } = require("node:crypto");
const { isIP } = require("node:net");
const AuthRateLimit = require("../models/AuthRateLimit");
const { logServerFailure } = require("../utils/serverDiagnostics");

const windowMs = 15 * 60 * 1000;

function authRateLimit(scope, limit, unavailableMessage = "Authentication is temporarily unavailable.") {
  return async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      const onVercel = process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
      const address = onVercel ? req.get("x-vercel-forwarded-for") : req.socket.remoteAddress;
      const identity = isIP(address || "") ? address : "unknown";
      const now = Date.now();
      const window = Math.floor(now / windowMs);
      const expiresAt = new Date((window + 1) * windowMs);
      const id = createHmac("sha256", process.env.JWT_SECRET)
        .update(JSON.stringify([scope, identity, window])).digest("hex");
      const update = { $inc: { attempts: 1 }, $setOnInsert: { expiresAt } };
      let counter;
      try {
        counter = await AuthRateLimit.findOneAndUpdate({ _id: id }, update, {
          upsert: true, returnDocument: "after"
        }).lean();
      } catch (error) {
        // Parallel first requests may race to insert the same indexed ID.
        if (error.code !== 11000) throw error;
        counter = await AuthRateLimit.findOneAndUpdate({ _id: id }, update, {
          returnDocument: "after"
        }).lean();
      }

      if (counter.attempts > limit) {
        res.set("Retry-After", String(Math.ceil((expiresAt.getTime() - now) / 1000)));
        return res.status(429).json({ message: "Too many attempts. Please try again later." });
      }
      return next();
    } catch (error) {
      logServerFailure("request_rate_limit_failed", error, { scope });
      return res.status(503).json({ message: unavailableMessage });
    }
  };
}

module.exports = authRateLimit;
