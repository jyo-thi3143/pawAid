const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

const storeKey = "pawaid-carts-v2";
const userId = "d".repeat(24);
const attemptId = crypto.randomUUID();
const purchasedId = "a".repeat(24);
const unrelatedId = "b".repeat(24);
const orderId = "c".repeat(24);
const client = file => fs.readFileSync(path.join(__dirname, "../client", file), "utf8");

function loadReturnPage(store, payment, statuses, recoveredStatus) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: "",
      setAttribute() {},
      removeAttribute() {},
      getAttribute() {},
      addEventListener() {},
      querySelectorAll: () => [],
      classList: { contains: () => true, toggle() {} },
      showModal() { this.open = true; }
    });
    return elements.get(id);
  };
  const queue = [...statuses];
  const fetch = jest.fn(async (url, options) => {
    if (url === "/api/auth/me") {
      return { ok: true, json: async () => ({ id: userId, username: "test-user", role: "user" }) };
    }
    if (url.endsWith("/cancel")) return { ok: true, status: 204 };
    if (url.endsWith("/reconcile") && !recoveredStatus) return { ok: false, status: 502 };
    const isOrder = url.startsWith("/api/stripe/orders/");
    return {
      ok: true,
      json: async () => isOrder ? {
        orderId, accountId: userId, attemptId, status: url.endsWith("/reconcile") ? recoveredStatus : (queue.shift() ?? statuses.at(-1)), currency: "usd", totalAmount: 2400,
        items: [{ productId: purchasedId, name: "Dog Food", quantity: 2 }]
      } : []
    };
  });
  const context = vm.createContext({
    window: { location: { origin: "http://localhost:5001" }, addEventListener() {} },
    location: { search: `?payment=${payment}&order_id=${orderId}` },
    document: {
      getElementById: element, addEventListener() {},
      querySelectorAll: selector => selector === ".nav-links a" ? [element("home-nav")] : []
    },
    navigator: {},
    crypto,
    localStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) },
    fetch,
    setTimeout: callback => callback(),
    URLSearchParams,
    Intl
  });
  vm.runInContext(client("cart.js"), context, { filename: "client/cart.js" });
  // Await the last expression, the return handler invoked at normal page startup.
  const done = vm.runInContext(client("app.js"), context, { filename: "client/app.js" });
  return { done, fetch, element, context };
}

const originalCart = {
  batches: {
    [purchasedId]: [{ id: "purchased", quantity: 2 }, { id: "new", quantity: 1 }],
    [unrelatedId]: [{ id: "other", quantity: 2 }]
  },
  attempts: { [attemptId]: { [purchasedId]: { purchased: 2 } } },
  activeAttempt: null
};
const saved = {
  batches: {
    [purchasedId]: [{ id: "new", quantity: 1 }],
    [unrelatedId]: [{ id: "other", quantity: 2 }]
  },
  attempts: {},
  activeAttempt: null
};

test("verified payment removes only purchased quantities and refresh cannot apply the order twice", async () => {
  const store = new Map([[storeKey, JSON.stringify({ [userId]: originalCart })]]);
  const page = loadReturnPage(store, "success", ["pending", "paid"]);
  await page.done;
  expect(JSON.parse(store.get(storeKey))[userId]).toEqual(saved);
  expect(page.element("order-status").textContent).toBe("Payment status: Paid");
  expect(page.element("order-details").innerHTML).toContain(orderId);
  expect(page.element("order-details").innerHTML).toContain("Dog Food × 2");
  expect(page.element("order-details").innerHTML).toContain("$24.00");
  expect(page.fetch.mock.calls.filter(([url]) => url === "/api/products")).toHaveLength(2);

  await loadReturnPage(store, "success", ["paid"]).done;
  expect(JSON.parse(store.get(storeKey))[userId]).toEqual(saved);
});

test.each([
  ["success", "pending"],
  ["success", "failed"],
  ["cancelled", "cancelled"]
])("a %s redirect with a %s order keeps the cart", async (payment, status) => {
  const store = new Map([[storeKey, JSON.stringify({ [userId]: originalCart })]]);
  const page = loadReturnPage(store, payment, [status]);
  await page.done;
  const resultingCart = JSON.parse(store.get(storeKey))[userId];
  expect(resultingCart.batches).toEqual(originalCart.batches);
  expect(resultingCart.attempts).toEqual(status === "pending" ? originalCart.attempts : {});
  expect(page.fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(payment === "cancelled");
  if (status === "pending") {
    expect(page.fetch.mock.calls.filter(([url]) => url === `/api/stripe/orders/${orderId}`)).toHaveLength(8);
    expect(page.element("retry-order-status").hidden).toBe(false);
  }
});


test("a verified recovery response confirms a missed payment and updates the saved cart", async () => {
  const store = new Map([[storeKey, JSON.stringify({ [userId]: originalCart })]]);
  const page = loadReturnPage(store, "success", ["pending"], "paid");
  await page.done;
  expect(page.fetch).toHaveBeenCalledWith(`/api/stripe/orders/${orderId}/reconcile`, {
    method: "POST", credentials: "same-origin", cache: "no-store"
  });
  expect(page.element("order-status").textContent).toBe("Payment status: Paid");
  expect(JSON.parse(store.get(storeKey))[userId]).toEqual(saved);
});

test("keeps accounts isolated, merges guest units once, and preserves removed and re-added units", async () => {
  const store = new Map();
  const page = loadReturnPage(store, "", []);
  await page.done;
  await vm.runInContext(`
    (async () => {
      await updateCartStorage(undefined, cart => editCart(cart, quantities => { quantities["${purchasedId}"] = 2; }));
      await updateCartStorage("${userId}", () => {}, true);
      await updateCartStorage("${userId}", () => {}, true);
      const attempt = await updateCartStorage("${userId}", startCartCheckout);
      const repeated = await updateCartStorage("${userId}", startCartCheckout);
      if (attempt.attemptId !== repeated.attemptId) throw new Error("Checkout ID changed");
      await updateCartStorage("${userId}", cart => editCart(cart, quantities => { delete quantities["${purchasedId}"]; }));
      await updateCartStorage("${userId}", cart => editCart(cart, quantities => { quantities["${purchasedId}"] = 1; }));
      const paid = { attemptId: attempt.attemptId, status: "paid", items: attempt.items };
      await updateCartStorage("second-account", cart => editCart(cart, quantities => { quantities["${purchasedId}"] = 4; }));
      await updateCartStorage("second-account", cart => finishCartCheckout(cart, paid));
      await updateCartStorage("${userId}", cart => finishCartCheckout(cart, paid));
    })()
  `, page.context);
  const carts = JSON.parse(store.get(storeKey));
  expect(carts.guest).toBeUndefined();
  expect(carts[userId].batches[purchasedId][0].quantity).toBe(1);
  expect(carts["second-account"].batches[purchasedId][0].quantity).toBe(4);
});
