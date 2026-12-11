const productCartStorageKey = "pawaid-product-cart";

function readCartState() {
  const saved = localStorage.getItem(productCartStorageKey);
  if (!saved) return { quantities: {}, appliedOrders: [] };

  try {
    const state = JSON.parse(saved);
    const quantities = Object.fromEntries(Object.entries(state?.quantities ?? state ?? {})
      .filter(([id, quantity]) => /^[a-f\d]{24}$/i.test(id) && Number.isSafeInteger(quantity) && quantity > 0)
      .map(([id, quantity]) => [id.toLowerCase(), quantity]));
    const appliedOrders = Array.isArray(state?.appliedOrders) ? state.appliedOrders : [];
    return { quantities, appliedOrders };
  } catch {
    return { quantities: {}, appliedOrders: [] };
  }
}

function updateCartStorage(update) {
  // Serialize read/modify/write across tabs when Web Locks is available.
  const save = () => {
    const state = readCartState();
    update(state);
    localStorage.setItem(productCartStorageKey, JSON.stringify(state));
    return state.quantities;
  };
  return navigator.locks ? navigator.locks.request(productCartStorageKey, save) : Promise.resolve().then(save);
}

function applyPaidOrder(state, order) {
  if (order.status !== "paid" || state.appliedOrders.includes(order.orderId)) return;
  for (const { productId, quantity } of order.items) {
    const remaining = (state.quantities[productId] || 0) - quantity;
    if (remaining > 0) state.quantities[productId] = remaining;
    else delete state.quantities[productId];
  }
  state.appliedOrders.push(order.orderId);
}
