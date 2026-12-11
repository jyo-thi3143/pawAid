const path = require("node:path");
const mongoose = require("mongoose");
const Order = require("./models/Order");
const { inspectPayment, reconcilePayment } = require("./services/stripeOrders");

async function recoverOrder(orderId, { apply = false } = {}) {
  const order = await Order.findById(orderId).lean();
  if (!order) throw new Error("Order not found");

  const result = apply ? await reconcilePayment(order) : await inspectPayment(order);
  return { orderId, dryRun: !apply, currentStatus: order.status, reconciledStatus: result.status };
}

async function main(args) {
  const [orderId, flag] = args;
  if (!/^[a-f\d]{24}$/i.test(orderId || "") || args.length > 2 || (flag !== undefined && flag !== "--apply")) {
    console.error("Usage: node server/reconcileOrder.js <order-id> [--apply]");
    process.exitCode = 1;
    return;
  }

  require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
  if (!process.env.MONGO_URI) throw new Error("MongoDB configuration missing");
  // Keep dry runs read-only, including Mongoose model initialization.
  await mongoose.connect(process.env.MONGO_URI, {
    autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 10000
  });
  console.log(JSON.stringify(await recoverOrder(orderId, { apply: flag === "--apply" })));
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(() => {
    console.error("Reconciliation failed. Verify the order ID and MongoDB and Stripe sandbox configuration.");
    process.exitCode = 1;
  }).finally(() => mongoose.disconnect());
}

module.exports = { recoverOrder };
