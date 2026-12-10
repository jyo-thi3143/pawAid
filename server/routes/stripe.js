const express = require("express");
const mongoose = require("mongoose");
const Stripe = require("stripe");
const { requireUser } = require("../auth");
const Order = require("../models/Order");
const { logServerFailure } = require("../utils/serverDiagnostics");
const Product = require("../models/Product");
const { stripeClient, matchesOrder, settleOrder, reconcilePayment } = require("../services/stripeOrders");

const router = express.Router();
const currency = "usd";

class StockError extends Error {}

router.post("/create-checkout-session", requireUser, async (req, res) => {
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length || items.length > 100) {
    return res.status(400).json({ error: "Checkout requires between 1 and 100 distinct products." });
  }

  const quantities = new Map();
  for (const item of items) {
    if (typeof item?.productId !== "string" || !/^[a-f\d]{24}$/i.test(item.productId)) {
      return res.status(400).json({ error: "Invalid product ID." });
    }
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1) {
      return res.status(400).json({ error: "Invalid product quantity." });
    }
    const id = item.productId.toLowerCase();
    if (quantities.has(id)) return res.status(400).json({ error: "Duplicate product ID." });
    quantities.set(id, item.quantity);
  }

  let order;
  let session;
  let stripe;
  let stage = "read_catalog";
  const startedAt = Date.now();
  const logFailure = (event, error) => logServerFailure(event, error, {
    stage,
    elapsedMs: Date.now() - startedAt,
    mongoReadyState: mongoose.connection.readyState,
    pendingOrderCreated: Boolean(order),
    stripeSessionCreated: Boolean(session?.id)
  });

  try {
    const products = await Product.find({ _id: { $in: [...quantities.keys()] }, isActive: true }).lean();
    if (products.length !== quantities.size) {
      return res.status(400).json({ error: "One or more products are unavailable." });
    }

    stage = "price_cart";
    const orderItems = products.map(product => {
      const quantity = quantities.get(String(product._id));
      if (!Number.isSafeInteger(product.stock) || product.stock - (product.reservedStock ?? 0) < quantity) {
        throw new StockError();
      }
      const unitPrice = Math.round(product.price * 100);
      if (!Number.isSafeInteger(unitPrice) || unitPrice < 0) throw new Error("Invalid catalog price");
      return { productId: product._id, name: product.name, quantity, unitPrice };
    });
    const totalAmount = orderItems.reduce((total, item) => total + item.quantity * item.unitPrice, 0);
    if (!Number.isSafeInteger(totalAmount) || totalAmount <= 0) {
      return res.status(400).json({ error: "The order must have a valid, positive total." });
    }

    stage = "initialize_stripe";
    stripe = stripeClient();
    stage = "validate_checkout_environment";
    if (!/^whsec_\S+$/.test(process.env.STRIPE_WEBHOOK_SECRET || "")) {
      throw Object.assign(new Error("Stripe webhook secret required"), { code: "STRIPE_WEBHOOK_SECRET_INVALID" });
    }
    const vercelDeployment = process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
    const clientUrl = new URL(process.env.CLIENT_URL || (vercelDeployment ? "" : "http://localhost:5001"));
    if (
      clientUrl.username || clientUrl.password ||
      !["http:", "https:"].includes(clientUrl.protocol) ||
      (vercelDeployment && clientUrl.protocol !== "https:")
    ) {
      throw Object.assign(new Error("Invalid checkout return origin"), { code: "CLIENT_URL_INVALID" });
    }

    stage = "create_pending_order";
    order = await Order.create({ userId: req.user.id, items: orderItems, totalAmount, currency });
    const returnUrl = new URL("/", clientUrl).href;
    stage = "create_stripe_session";
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: orderItems.map(item => ({
        price_data: {
          currency,
          product_data: { name: item.name },
          unit_amount: item.unitPrice
        },
        quantity: item.quantity
      })),
      customer_email: req.user.email,
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
      success_url: `${returnUrl}?payment=success&order_id=${order.id}`,
      cancel_url: `${returnUrl}?payment=cancelled&order_id=${order.id}`,
      metadata: { orderId: order.id }
    }, { idempotencyKey: `pawaid-checkout-${order.id}` });

    stage = "validate_stripe_session";
    if (!session.id || !session.url || session.livemode !== false) throw new Error("Invalid Stripe Checkout Session");

    // The customer only receives the URL once every item is reserved.
    stage = "start_reservation_transaction";
    await mongoose.connection.transaction(async dbSession => {
      stage = "reserve_inventory";
      for (const item of orderItems) {
        const result = await Product.updateOne({
          _id: item.productId,
          isActive: true,
          stock: { $gte: item.quantity },
          $expr: { $gte: [
            { $subtract: ["$stock", { $ifNull: ["$reservedStock", 0] }] },
            item.quantity
          ] }
        }, { $inc: { reservedStock: item.quantity } }, { session: dbSession });
        if (!result.modifiedCount) throw new StockError();
      }
      stage = "link_order_to_stripe_session";
      const linked = await Order.updateOne({ _id: order.id, status: "pending" }, {
        $set: { stripeSessionId: session.id }
      }, { session: dbSession });
      if (!linked.modifiedCount) throw new Error("Unable to link checkout session");
      stage = "commit_reservation_transaction";
    });

    stage = "send_checkout_url";
    return res.json({ url: session.url, orderId: order.id });
  } catch (error) {
    if (!(error instanceof StockError)) logFailure("stripe_checkout_failed", error);
    // If a transaction committed despite an ambiguous result, keep the linked
    // order pending so the expiration webhook can release its reservation.
    try {
      if (session?.id) await stripe.checkout.sessions.expire(session.id);
    } catch (cleanupError) {
      logFailure("stripe_checkout_expiration_failed", cleanupError);
    }
    if (order) {
      try {
        await Order.updateOne({ _id: order.id, status: "pending", stripeSessionId: { $exists: false } }, {
          $set: { status: "failed", failedAt: new Date() }
        });
      } catch (cleanupError) {
        logFailure("stripe_checkout_order_cleanup_failed", cleanupError);
      }
    }
    if (error instanceof StockError) {
      return res.status(409).json({ error: "One or more products do not have enough stock." });
    }
    return res.status(500).json({ error: "Unable to create Stripe checkout session." });
  }
});

const eventTypes = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired"
]);

router.post("/webhook", async (req, res) => {
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    console.error("Stripe webhook signing secret is missing");
    return res.sendStatus(503);
  }

  let event;
  try {
    event = Stripe.webhooks.constructEvent(req.body, req.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET);
  } catch {
    return res.status(400).json({ error: "Invalid Stripe webhook signature." });
  }

  if (event.livemode !== false || !eventTypes.has(event.type)) return res.sendStatus(200);
  const checkout = event.data.object;
  const orderId = checkout.metadata?.orderId;
  if (typeof orderId !== "string" || !/^[a-f\d]{24}$/i.test(orderId)) return res.sendStatus(200);

  try {
    const order = await Order.findById(orderId).lean();
    // Other test integrations may share the same Stripe account.
    if (!order?.stripeSessionId) return res.sendStatus(200);
    if (!matchesOrder(checkout, order)) {
      console.error("Stripe Checkout Session does not match order", orderId);
      return res.sendStatus(400);
    }

    const timestamp = new Date(event.created * 1000);
    const hasPaymentIntent = typeof checkout.payment_intent === "string" && checkout.payment_intent.startsWith("pi_");
    if (event.type === "checkout.session.expired" && checkout.status === "expired" && checkout.payment_status === "unpaid") {
      await settleOrder(order, checkout, "cancelled", timestamp);
    } else if (event.type === "checkout.session.async_payment_failed" && checkout.status === "complete" && checkout.payment_status === "unpaid") {
      await settleOrder(order, checkout, "failed", timestamp);
    } else if (
      ["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type) &&
      checkout.payment_status === "paid" && checkout.status === "complete" &&
      hasPaymentIntent
    ) {
      await settleOrder(order, checkout, "paid", timestamp);
    } else if (
      event.type === "checkout.session.completed" && checkout.status === "complete" &&
      checkout.payment_status === "unpaid" && hasPaymentIntent
    ) {
      await Order.updateOne({
        _id: order._id, status: "pending", stripePaymentIntentId: { $exists: false }
      }, { $set: { stripePaymentIntentId: checkout.payment_intent } });
    }
    return res.sendStatus(200);
  } catch {
    console.error("Stripe fulfillment failed for order", orderId);
    return res.sendStatus(500);
  }
});

async function findOwnedOrder(req, res, next) {
  res.set("Cache-Control", "no-store");
  if (!/^[a-f\d]{24}$/i.test(req.params.orderId)) return res.sendStatus(404);
  const order = await Order.findOne({ _id: req.params.orderId, userId: req.user.id }).lean();
  if (!order) return res.sendStatus(404);
  req.order = order;
  return next();
}

function sendOrder(res, order) {
  const { _id, items, totalAmount, currency, status, paidAt } = order;
  return res.json({ orderId: _id, items, totalAmount, currency, status, paidAt });
}

router.get("/orders/:orderId", requireUser, findOwnedOrder, (req, res) => sendOrder(res, req.order));

router.post("/orders/:orderId/reconcile", requireUser, findOwnedOrder, async (req, res) => {
  try {
    return sendOrder(res, await reconcilePayment(req.order));
  } catch {
    console.error("Stripe reconciliation failed for order", String(req.order._id));
    return res.status(502).json({ error: "Unable to verify payment with Stripe." });
  }
});

router.post("/orders/:orderId/cancel", requireUser, findOwnedOrder, async (req, res) => {
  const order = req.order;
  if (order.status !== "pending" || !order.stripeSessionId) return res.sendStatus(204);

  try {
    const stripe = stripeClient();
    let checkout = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
    if (matchesOrder(checkout, order) && checkout.status === "open") {
      checkout = await stripe.checkout.sessions.expire(checkout.id);
    }
    if (matchesOrder(checkout, order) && checkout.status === "expired" && checkout.payment_status === "unpaid") {
      await settleOrder(order, checkout, "cancelled", new Date());
    }
    return res.sendStatus(204);
  } catch {
    // A simultaneous payment can make the session ineligible for expiration.
    console.error("Unable to cancel Stripe checkout for order", String(order._id));
    return res.sendStatus(502);
  }
});

module.exports = router;
