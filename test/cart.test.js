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

function loadReturnPage(store, payment, statuses, recoveredStatus, search) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: "",
      setAttribute() {},
      removeAttribute() {},
      getAttribute() {},
      listeners: {},
      addEventListener(type, listener) { this.listeners[type] = listener; },
      replaceChildren(child) { this.innerHTML = ""; this.textContent = child.textContent; },
      querySelectorAll: () => [],
      classList: { contains: () => true, toggle() {} },
      showModal() { this.open = true; }
    });
    return elements.get(id);
  };
  const queue = [...statuses];
  const fetch = jest.fn(async (url, options) => {
    if (search && url.startsWith("http://localhost:5001/api/vets")) return search(url);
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
      getElementById: element, addEventListener() {}, createElement: () => ({}),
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
  expect(page.fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(false);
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


test("a cancellation return waits for an explicit click and keeps purchased items in the cart", async () => {
  const store = new Map([[storeKey, JSON.stringify({ [userId]: originalCart })]]);
  const page = loadReturnPage(store, "cancelled", ["pending", "cancelled"]);
  await page.done;
  const cancel = page.element("confirm-checkout-cancellation");
  expect(cancel.hidden).toBe(false);
  expect(page.fetch.mock.calls.some(([url]) => url.endsWith("/cancel"))).toBe(false);

  await cancel.listeners.click();
  expect(page.fetch).toHaveBeenCalledWith(`/api/stripe/orders/${orderId}/cancel`, {
    method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirmed: true })
  });
  expect(page.element("order-status").textContent).toBe("Payment cancelled.");
  expect(JSON.parse(store.get(storeKey))[userId].batches).toEqual(originalCart.batches);
});

test("late vet search results and failures cannot overwrite a newer result", async () => {
  let finishOlderBody;
  let rejectOlderSearch;
  let olderBodyStarted;
  const bodyStarted = new Promise(resolve => { olderBodyStarted = resolve; });
  const page = loadReturnPage(new Map(), "", [], undefined, url => {
    const zip = new URL(url).searchParams.get("zip");
    if (zip === "10001") return { ok: true, json: () => new Promise(resolve => {
      finishOlderBody = resolve;
      olderBodyStarted();
    }) };
    if (zip === "10002") return new Promise((resolve, reject) => { rejectOlderSearch = reject; });
    if (zip === "abc") return { ok: false, status: 400 };
    return { ok: true, json: async () => zip ? [{ name: "Newest clinic" }] : [] };
  });
  const fetchVets = zip => vm.runInContext(`fetchVets(${JSON.stringify(zip)})`, page.context);

  const staleBody = fetchVets("10001");
  await bodyStarted;
  const staleFailure = fetchVets("10002");
  await fetchVets("10003");
  finishOlderBody([{ name: "Outdated clinic" }]);
  rejectOlderSearch(new Error("A previous request failed."));
  await Promise.all([staleBody, staleFailure]);
  expect(page.element("vet-container").innerHTML).toContain("Newest clinic");
  expect(page.element("vet-container").innerHTML).not.toContain("Outdated clinic");
  await fetchVets("abc");
  expect(page.element("vet-container").textContent).toMatch(/Check the ZIP code/);
});

test("clearing vet filters ignores a location callback that was already requested", async () => {
  const page = loadReturnPage(new Map(), "", []);
  await page.done;
  let locationFound;
  page.context.navigator.geolocation = { getCurrentPosition(onSuccess) { locationFound = onSuccess; } };
  page.element("nearby-search-btn").listeners.click();
  page.element("clear-btn").listeners.click();
  locationFound({ coords: { latitude: 40, longitude: -73 } });
  expect(page.fetch.mock.calls.some(([url]) => url.includes("lat="))).toBe(false);
  expect(page.element("nearby-search-status").hidden).toBe(true);
  expect(page.element("nearby-search-btn").disabled).toBe(false);
});
