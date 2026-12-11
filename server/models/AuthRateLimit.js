const mongoose = require("mongoose");

const authRateLimitSchema = new mongoose.Schema({
  _id: String,
  attempts: { type: Number, required: true },
  expiresAt: { type: Date, required: true }
}, { versionKey: false });

authRateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("AuthRateLimit", authRateLimitSchema);
