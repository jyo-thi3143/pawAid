const productCartStorageKey = "pawaid-carts-v2";

function cartUUID() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // getRandomValues also works on the local HTTP network address.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function emptyCart() {
  return { batches: {}, attempts: {}, activeAttempt: null };
}

function readCarts() {
  try {
    return JSON.parse(localStorage.getItem(productCartStorageKey) || "{}") || {};
  } catch {
    return {};
  }
}

function cartQuantities(cart) {
  return Object.fromEntries(Object.entries(cart.batches).map(([id, batches]) => [
    id, batches.reduce((sum, batch) => sum + batch.quantity, 0)
  ]));
}

function readCartState(accountId) {
  return readCarts()[accountId || "guest"] || emptyCart();
}

function updateCartStorage(accountId, update, mergeGuest = false) {
  const save = () => {
    const carts = readCarts();
    const key = accountId || "guest";
    const cart = carts[key] || emptyCart();
    if (accountId && mergeGuest && carts.guest) {
      for (const [id, batches] of Object.entries(carts.guest.batches)) {
        cart.batches[id] = [...(cart.batches[id] || []), ...batches];
        cart.activeAttempt = null;
      }
      delete carts.guest;
    }
    const result = update(cart);
    carts[key] = cart;
    localStorage.setItem(productCartStorageKey, JSON.stringify(carts));
    return result;
  };
  // A single write moves the guest cart and serializes snapshots and edits across tabs.
  return navigator.locks ? navigator.locks.request(productCartStorageKey, save) : Promise.resolve().then(save);
}

function editCart(cart, update) {
  const before = cartQuantities(cart);
  const after = { ...before };
  update(after);
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    let delta = (after[id] || 0) - (before[id] || 0);
    if (!delta) continue;
    cart.activeAttempt = null;
    const batches = cart.batches[id] || [];
    if (delta > 0) {
      batches.push({ id: cartUUID(), quantity: delta });
    } else {
      // Remove newest units first so a pending order retains its original units.
      while (delta < 0 && batches.length) {
        const batch = batches.at(-1);
        const removal = Math.min(-delta, batch.quantity);
        delta += removal;
        batch.quantity -= removal;
        if (!batch.quantity) batches.pop();
      }
    }
    if (batches.length) cart.batches[id] = batches;
    else delete cart.batches[id];
  }
  return cartQuantities(cart);
}

function startCartCheckout(cart) {
  const items = Object.entries(cartQuantities(cart)).map(([productId, quantity]) => ({ productId, quantity }));
  if (!items.length) return null;
  const attemptId = cart.activeAttempt || cartUUID();
  if (!cart.activeAttempt) {
    cart.attempts[attemptId] = Object.fromEntries(Object.entries(cart.batches).map(([productId, batches]) => [
      productId, Object.fromEntries(batches.map(batch => [batch.id, batch.quantity]))
    ]));
    cart.activeAttempt = attemptId;
  }
  return { attemptId, items };
}

function finishCartCheckout(cart, order) {
  const snapshot = cart.attempts[order.attemptId];
  if (!snapshot || !["paid", "failed", "cancelled"].includes(order.status)) return cartQuantities(cart);
  if (order.status === "paid") {
    for (const { productId, quantity } of order.items) {
      const original = snapshot[productId];
      if (!original || Object.values(original).reduce((total, value) => total + value, 0) !== quantity) continue;
      const remaining = (cart.batches[productId] || []).map(batch => ({
        ...batch, quantity: batch.quantity - (original[batch.id] || 0)
      })).filter(batch => batch.quantity > 0);
      if (remaining.length) cart.batches[productId] = remaining;
      else delete cart.batches[productId];
    }
  }
  delete cart.attempts[order.attemptId];
  if (cart.activeAttempt === order.attemptId || order.status === "paid") cart.activeAttempt = null;
  return cartQuantities(cart);
}
