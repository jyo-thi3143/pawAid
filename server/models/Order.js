const mongoose = require("mongoose");

const { ObjectId } = mongoose.Schema.Types;
const orderItemSchema = new mongoose.Schema({
  productId: { type: ObjectId, ref: "Product", required: true },
  name: { type: String, required: true },
  quantity: { type: Number, required: true, min: 1 },
  unitPrice: { type: Number, required: true, min: 0 }
}, { _id: false });

// Monetary amounts are stored in minor currency units (USD cents).
const orderSchema = new mongoose.Schema({
  userId: { type: ObjectId, ref: "User", required: true },
  items: { type: [orderItemSchema], required: true },
  totalAmount: { type: Number, required: true, min: 0 },
  currency: { type: String, required: true },
  attemptId: String,
  checkoutOrigin: String,
  checkoutExpiresAt: Date,
  stripeSessionId: { type: String, unique: true, sparse: true },
  stripePaymentIntentId: String,
  status: {
    type: String,
    enum: ["pending", "paid", "failed", "cancelled"],
    default: "pending",
    required: true
  },
  paidAt: Date,
  failedAt: Date,
  cancelledAt: Date
}, { timestamps: true });

orderSchema.index({ userId: 1, attemptId: 1 }, {
  unique: true, partialFilterExpression: { attemptId: { $exists: true } }
});
orderSchema.index({ userId: 1, status: 1 }, {
  unique: true, partialFilterExpression: { status: "pending", attemptId: { $exists: true } }
});

module.exports = mongoose.model("Order", orderSchema);
