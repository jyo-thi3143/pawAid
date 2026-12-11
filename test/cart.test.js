const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const storeKey = "pawaid-product-cart";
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
    if (url.endsWith("/cancel")) return { ok: true, status: 204 };
    if (url.endsWith("/reconcile") && !recoveredStatus) return { ok: false, status: 502 };
    const isOrder = url.startsWith("/api/stripe/orders/");
    return {
      ok: true,
      json: async () => isOrder ? {
        orderId, status: url.endsWith("/reconcile") ? recoveredStatus : (queue.shift() ?? statuses.at(-1)), currency: "usd", totalAmount: 2400,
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
    localStorage: { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) },
    fetch,
    setTimeout: callback => callback(),
    URLSearchParams,
    Intl
  });
  vm.runInContext(client("cart.js"), context, { filename: "client/cart.js" });
  // Await the last expression, the return handler invoked at normal page startup.
  const done = vm.runInContext(client("app.js"), context, { filename: "client/app.js" });
  return { done, fetch, element };
}

const originalCart = { [purchasedId]: 3, [unrelatedId]: 2 };

test("verified payment removes only purchased quantities and refresh cannot apply the order twice", async () => {
  const store = new Map([[storeKey, JSON.stringify(originalCart)]]);
  const page = loadReturnPage(store, "success", ["pending", "paid"]);
  await page.done;
  const saved = {
    quantities: { [purchasedId]: 1, [unrelatedId]: 2 },
    appliedOrders: [orderId]
  };
  expect(JSON.parse(store.get(storeKey))).toEqual(saved);
  expect(page.element("order-status").textContent).toBe("Payment status: Paid");
  expect(page.element("order-details").innerHTML).toContain(orderId);
  expect(page.element("order-details").innerHTML).toContain("Dog Food × 2");
  expect(page.element("order-details").innerHTML).toContain("$24.00");
  expect(page.fetch.mock.calls.filter(([url]) => url === "/api/products")).toHaveLength(2);

  await loadReturnPage(store, "success", ["paid"]).done;
  expect(JSON.parse(store.get(storeKey))).toEqual(saved);
});

test.each([
  ["success", "pending"],
  ["success", "failed"],
  ["cancelled", "cancelled"]
])("a %s redirect with a %s order keeps the cart", async (payment, status) => {
  const store = new Map([[storeKey, JSON.stringify(originalCart)]]);
  const page = loadReturnPage(store, payment, [status]);
  await page.done;
  expect(JSON.parse(store.get(storeKey))).toEqual(originalCart);
  expect(page.fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(payment === "cancelled");
  if (status === "pending") {
    expect(page.fetch.mock.calls.filter(([url]) => url === `/api/stripe/orders/${orderId}`)).toHaveLength(8);
    expect(page.element("retry-order-status").hidden).toBe(false);
  }
});


test("a verified recovery response confirms a missed payment and updates the saved cart", async () => {
  const store = new Map([[storeKey, JSON.stringify(originalCart)]]);
  const page = loadReturnPage(store, "success", ["pending"], "paid");
  await page.done;
  expect(page.fetch).toHaveBeenCalledWith(`/api/stripe/orders/${orderId}/reconcile`, {
    method: "POST", credentials: "same-origin", cache: "no-store"
  });
  expect(page.element("order-status").textContent).toBe("Payment status: Paid");
  expect(JSON.parse(store.get(storeKey))).toEqual({
    quantities: { [purchasedId]: 1, [unrelatedId]: 2 },
    appliedOrders: [orderId]
  });
});
