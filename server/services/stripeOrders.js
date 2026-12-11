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
    } else {
      filter.stripePaymentIntentId = { $exists: false };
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

const stripeReadOptions = { timeout: 10000, maxNetworkRetries: 0 };

async function hasAsyncFailureEvent(stripe, order, checkout) {
  const filters = {
    type: "checkout.session.async_payment_failed",
    created: { gte: Math.floor(order.createdAt.getTime() / 1000) - 60 },
    limit: 100
  };
  // Bound the lookup during a confirmation request. Missing evidence leaves the hold in place.
  for (let page = 0; page < 3; page++) {
    const events = await stripe.events.list(filters, stripeReadOptions);
    if (events.data.some(event => {
      const session = event.data.object;
      return event.livemode === false && event.type === filters.type &&
        session.status === "complete" && session.payment_status === "unpaid" &&
        session.payment_intent === checkout.payment_intent && matchesOrder(session, order);
    })) return true;
    if (!events.has_more || !events.data.length) return false;
    filters.starting_after = events.data.at(-1).id;
  }
  return false;
}

async function inspectPayment(order) {
  if (order.status !== "pending" || !order.stripeSessionId) return { status: order.status };

  const stripe = stripeClient();
  const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId, {
    expand: ["payment_intent"]
  }, stripeReadOptions);
  const intent = session.payment_intent;
  // Normalize the expanded response to the intent ID used by webhook settlement.
  const checkout = { ...session, payment_intent: typeof intent === "string" ? intent : intent?.id };
  if (!matchesOrder(checkout, order)) throw new Error("Stripe Checkout Session does not match order");

  const verifiedIntent = typeof checkout.payment_intent === "string" && checkout.payment_intent.startsWith("pi_") &&
    intent?.livemode === false && intent.currency === order.currency;
  if (checkout.status === "complete" && checkout.payment_status === "paid") {
    if (!verifiedIntent || intent.status !== "succeeded" || intent.amount_received !== order.totalAmount) {
      throw new Error("Stripe PaymentIntent does not match order");
    }
    return { status: "paid", checkout };
  }

  if (checkout.payment_status !== "unpaid") return { status: "pending" };
  const unpaidIntent = verifiedIntent && intent.amount_received === 0;
  if (
    checkout.status === "expired" &&
    (intent === null || (unpaidIntent && ["canceled", "requires_payment_method"].includes(intent.status)))
  ) {
    return { status: "cancelled", checkout };
  }

  if (
    checkout.status === "complete" && unpaidIntent &&
    (intent.status === "canceled" ||
      (intent.status === "requires_payment_method" && await hasAsyncFailureEvent(stripe, order, checkout)))
  ) {
    return { status: "failed", checkout };
  }

  return { status: "pending" };
}

async function reconcilePayment(order) {
  const { status, checkout } = await inspectPayment(order);
  if (!checkout) return order;

  await settleOrder(order, checkout, status, new Date());
  return Order.findById(order._id).lean();
}

module.exports = { stripeClient, matchesOrder, settleOrder, inspectPayment, reconcilePayment };
