const mongoose = require("mongoose");
const Stripe = require("stripe");
const Order = require("../models/Order");
const Product = require("../models/Product");

function stripeClient() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!/^(sk|rk)_test_\S+$/.test(key || "")) {
    const error = new Error("Stripe test key required");
    error.code = key ? "STRIPE_TEST_KEY_REQUIRED" : "STRIPE_KEY_MISSING";
    throw error;
  }
  return new Stripe(key);
}

const timestampFields = { paid: "paidAt", failed: "failedAt", cancelled: "cancelledAt" };

async function settleOrder(order, checkout, status, timestamp) {
  await mongoose.connection.transaction(async dbSession => {
    const fields = { status, [timestampFields[status]]: timestamp };
    if (checkout.payment_intent) fields.stripePaymentIntentId = checkout.payment_intent;
    const filter = { _id: order._id, status: "pending", stripeSessionId: order.stripeSessionId };
    if (checkout.payment_intent) {
      filter.$or = [
        { stripePaymentIntentId: { $exists: false } },
        { stripePaymentIntentId: checkout.payment_intent }
      ];
    }
    const result = await Order.updateOne(filter, {
      $set: fields
    }, { session: dbSession });
    if (!result.modifiedCount) return;

    for (const item of order.items) {
      const filter = { _id: item.productId, reservedStock: { $gte: item.quantity } };
      const increments = { reservedStock: -item.quantity };
      if (status === "paid") {
        filter.stock = { $gte: item.quantity };
        increments.stock = -item.quantity;
      }
      const updated = await Product.updateOne(filter, { $inc: increments }, { session: dbSession });
      if (!updated.modifiedCount) throw new Error("Inventory reservation missing");
    }
  });
}

function matchesOrder(checkout, order) {
  return checkout.livemode === false && checkout.mode === "payment" &&
    checkout.id === order.stripeSessionId && checkout.metadata?.orderId === String(order._id) &&
    checkout.amount_total === order.totalAmount && checkout.currency === order.currency &&
    (!order.stripePaymentIntentId || checkout.payment_intent === order.stripePaymentIntentId);
}

async function reconcilePayment(order) {
  if (order.status !== "pending" || !order.stripeSessionId) return order;

  const stripe = stripeClient();
  const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId, {
    expand: ["payment_intent"]
  }, { timeout: 10000, maxNetworkRetries: 0 });
  const intent = session.payment_intent;
  // Webhooks carry an intent ID. Normalize the expanded API response for the same settlement code.
  const checkout = { ...session, payment_intent: typeof intent === "string" ? intent : intent?.id };
  if (!matchesOrder(checkout, order)) throw new Error("Stripe Checkout Session does not match order");
  if (checkout.status !== "complete" || checkout.payment_status !== "paid") return order;

  if (
    typeof checkout.payment_intent !== "string" || !checkout.payment_intent.startsWith("pi_") ||
    intent?.status !== "succeeded" || intent.livemode !== false ||
    intent.amount_received !== order.totalAmount || intent.currency !== order.currency
  ) {
    throw new Error("Stripe PaymentIntent does not match order");
  }

  await settleOrder(order, checkout, "paid", new Date());
  return Order.findById(order._id).lean();
}

module.exports = { stripeClient, matchesOrder, settleOrder, reconcilePayment };
