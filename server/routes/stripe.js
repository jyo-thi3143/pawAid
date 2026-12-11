const express = require("express");
const mongoose = require("mongoose");
const Stripe = require("stripe");
const { requireUser } = require("../auth");
const Order = require("../models/Order");
const { isSameOrigin } = require("../middleware/requestOrigin");
const { logServerFailure } = require("../utils/serverDiagnostics");
const Product = require("../models/Product");
const { stripeClient, matchesOrder, settleOrder, reconcilePayment } = require("../services/stripeOrders");

const router = express.Router();
const currency = "usd";
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const stripeOptions = { timeout: 10000, maxNetworkRetries: 0 };

class StockError extends Error {}

router.post("/create-checkout-session", requireUser, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const { items, attemptId, accountId } = req.body ?? {};
  if (typeof attemptId !== "string" || !UUID.test(attemptId)) {
    return res.status(400).json({ error: "Invalid checkout attempt." });
  }
  if (accountId !== undefined && accountId !== req.user.id) {
    return res.status(403).json({ error: "The signed-in account changed. Reopen your cart." });
  }
  const attempt = attemptId.toLowerCase();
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
  let stage = "find_checkout_attempt";
  const startedAt = Date.now();
  const logFailure = (event, error) => logServerFailure(event, error, {
    stage,
    elapsedMs: Date.now() - startedAt,
    mongoReadyState: mongoose.connection.readyState,
    pendingOrderCreated: Boolean(order),
    stripeSessionCreated: Boolean(session?.id)
  });

  function replyExisting(existing, url) {
    if (!existing) throw new Error("Checkout order missing");
    if (existing.status === "paid") return res.json({ orderId: String(existing._id), status: "paid" });
    if (existing.status !== "pending") {
      return res.status(409).json({ error: "This checkout has ended. Please try again.", newAttemptRequired: true });
    }
    if (existing.attemptId === attempt && url) return res.json({ url, orderId: String(existing._id) });
    return res.status(409).json({
      error: "An earlier checkout is still pending. Complete or cancel it before starting another.",
      resumeUrl: url
    });
  }

  function isUnlinkedExpired(existing) {
    // Legacy sessions had a 31-minute lifetime. Allow additional time for the
    // initial request to reach Stripe before clearing an abandoned legacy slot.
    const deadline = existing.checkoutExpiresAt?.getTime() ?? existing.createdAt.getTime() + 40 * 60 * 1000;
    return deadline <= Date.now();
  }

  async function resumeExisting(existing) {
    if (existing.status !== "pending") return replyExisting(existing);
    if (!existing.stripeSessionId) {
      if (!isUnlinkedExpired(existing)) {
        return replyExisting(existing);
      }
      // An unlinked session URL was never disclosed. After its fixed Stripe expiry
      // it can no longer accept a payment, and it never held inventory.
      const closed = await Order.findOneAndUpdate({
        _id: existing.id, status: "pending", stripeSessionId: { $exists: false }
      }, { $set: { status: "cancelled", cancelledAt: new Date() } }, { returnDocument: "after" });
      return replyExisting(closed ?? await Order.findById(existing.id));
    }

    const checkout = await stripe.checkout.sessions.retrieve(existing.stripeSessionId, {}, stripeOptions);
    if (!matchesOrder(checkout, existing)) throw new Error("Stripe Checkout Session does not match order");
    if (checkout.status === "open" && checkout.payment_status === "unpaid") {
      return replyExisting(existing, checkout.url);
    }
    return replyExisting(await reconcilePayment(existing));
  }

  try {
    stage = "initialize_stripe";
    stripe = stripeClient();
    stage = "find_checkout_attempt";
    await Order.init();
    const lookup = { userId: req.user.id, attemptId: attempt };
    order = await Order.findOne(lookup);
    if (order && (order.items.length !== quantities.size ||
        order.items.some(item => quantities.get(String(item.productId)) !== item.quantity))) {
      return res.status(409).json({ error: "This checkout attempt was started with a different cart." });
    }
    if (order && (order.status !== "pending" || order.stripeSessionId || order.checkoutExpiresAt.getTime() <= Date.now())) {
      return await resumeExisting(order);
    }

    if (!order) {
      const pending = await Order.findOne({ userId: req.user.id, status: "pending" });
      if (pending) {
        if (pending.attemptId === attempt) {
          return res.status(409).json({ error: "Checkout is starting. Please try again." });
        }
        // Reconcile abandoned or terminal attempts before allowing another purchase.
        if (pending.stripeSessionId || isUnlinkedExpired(pending)) {
          return await resumeExisting(pending);
        }
        return replyExisting(pending);
      }

      stage = "read_catalog";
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
      }).sort((a, b) => String(a.productId).localeCompare(String(b.productId)));
      const totalAmount = orderItems.reduce((total, item) => total + item.quantity * item.unitPrice, 0);
      if (!Number.isSafeInteger(totalAmount) || totalAmount <= 0) {
        return res.status(400).json({ error: "The order must have a valid, positive total." });
      }

      stage = "validate_checkout_environment";
      if (!/^whsec_\S+$/.test(process.env.STRIPE_WEBHOOK_SECRET || "")) {
        throw Object.assign(new Error("Stripe webhook secret required"), { code: "STRIPE_WEBHOOK_SECRET_INVALID" });
      }
      const vercelDeployment = process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
      const clientUrl = new URL(process.env.CLIENT_URL || (vercelDeployment ? "" : "http://localhost:5001"));
      if (clientUrl.username || clientUrl.password || !["http:", "https:"].includes(clientUrl.protocol) ||
          (vercelDeployment && clientUrl.protocol !== "https:")) {
        throw Object.assign(new Error("Invalid checkout return origin"), { code: "CLIENT_URL_INVALID" });
      }

      stage = "create_pending_order";
      try {
        order = await Order.create({
          ...lookup, items: orderItems, totalAmount, currency, checkoutOrigin: clientUrl.origin,
          checkoutExpiresAt: new Date((Math.floor(Date.now() / 1000) + 40 * 60) * 1000)
        });
      } catch (error) {
        if (error.code !== 11000) throw error;
        return res.status(409).json({ error: "A checkout already exists. Please try again to resume it." });
      }
    }

    const returnUrl = new URL("/", order.checkoutOrigin).href;
    stage = "create_stripe_session";
    session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: order.items.map(item => ({
        price_data: {
          currency,
          product_data: { name: item.name },
          unit_amount: item.unitPrice
        },
        quantity: item.quantity
      })),
      customer_email: req.user.email,
      expires_at: Math.floor(order.checkoutExpiresAt.getTime() / 1000),
      success_url: `${returnUrl}?payment=success&order_id=${order.id}`,
      cancel_url: `${returnUrl}?payment=cancelled&order_id=${order.id}`,
      metadata: { orderId: order.id }
    }, { ...stripeOptions, idempotencyKey: `pawaid-checkout-${order.id}` });

    stage = "validate_stripe_session";
    if (!session.id || !session.url || session.livemode !== false) throw new Error("Invalid Stripe Checkout Session");

    // The customer only receives the URL once every item is reserved.
    stage = "start_reservation_transaction";
    await mongoose.connection.transaction(async dbSession => {
      const current = await Order.findById(order.id).session(dbSession);
      if (current?.status === "pending" && current.stripeSessionId === session.id) return;
      if (current?.status !== "pending" || current.stripeSessionId ||
          current.checkoutExpiresAt.getTime() <= Date.now()) throw new Error("Checkout is no longer available");
      stage = "reserve_inventory";
      for (const item of order.items) {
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
    // Keep an ambiguous Stripe request resumable with the same key and parameters.
    // Only expire an undisclosed URL after atomically closing its unlinked order.
    const definitiveStripeFailure = stage === "create_stripe_session" &&
      [400, 401, 403].includes(error.statusCode) && error.type !== "StripeIdempotencyError";
    let closed = false;
    if (order && (error instanceof StockError || definitiveStripeFailure ||
        stage === "link_order_to_stripe_session")) {
      try {
        const result = await Order.updateOne({ _id: order.id, status: "pending", stripeSessionId: { $exists: false } }, {
          $set: { status: "failed", failedAt: new Date() }
        });
        closed = result.modifiedCount === 1;
        if (closed && session?.id) await stripe.checkout.sessions.expire(session.id);
      } catch (cleanupError) {
        logFailure("stripe_checkout_order_cleanup_failed", cleanupError);
      }
    }
    if (error instanceof StockError) {
      return res.status(409).json({
        error: "One or more products do not have enough stock.", newAttemptRequired: closed
      });
    }
    return res.status(500).json({ error: "Unable to create Stripe checkout session.", ...(closed && { newAttemptRequired: true }) });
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
  const { _id, userId, items, totalAmount, currency, status, paidAt, attemptId } = order;
  return res.json({ orderId: _id, accountId: userId, items, totalAmount, currency, status, paidAt, attemptId });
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
  if (!isSameOrigin(req, req.get("origin"))) {
    return res.status(403).json({ error: "Request origin could not be verified." });
  }
  if (!req.is("application/json") || req.body?.confirmed !== true) {
    return res.status(400).json({ error: "Confirm checkout cancellation before continuing." });
  }

  const order = req.order;
  if (order.status !== "pending" || !order.stripeSessionId) return res.sendStatus(204);

  try {
    const stripe = stripeClient();
    let checkout = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
    if (matchesOrder(checkout, order) && checkout.status === "open" && checkout.payment_status === "unpaid") {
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
