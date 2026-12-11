// ============================================================
// app.js — Frontend JavaScript
// ============================================================
// This file does 3 things:
//   1. Fetches vet listings from your API and displays them
//   2. Handles search and filter
//   3. Handles the submit form
// ============================================================

// The base URL of your API
// This is the only place you need to change it if your port changes
const API_URL = window.location.origin + "/api/vets";

// ---- Grab all the HTML elements we need ----
// document.getElementById() finds an element by its id="" attribute
const vetContainer    = document.getElementById("vet-container");
const paginationBottom = document.getElementById("pagination-bottom");
const vetDetailDialog = document.getElementById("vet-detail-dialog");
const vetDialogTitle = document.getElementById("vet-dialog-title");
const vetDialogContent = document.getElementById("vet-dialog-content");
const closeVetDialogButton = document.getElementById("close-vet-dialog");
const userAuthDialog = document.getElementById("user-auth-dialog");
const userAuthTitle = document.getElementById("user-auth-title");
const publicAuthActions = document.getElementById("public-auth-actions");
const publicUserProfile = document.getElementById("public-user-profile");
const publicUsername = document.getElementById("public-username");
const publicUserButton = document.getElementById("public-user-button");
const publicUserDropdown = document.getElementById("public-user-dropdown");
const currentUserLoginForm = document.getElementById("user-login-form");
const currentUserSignupForm = document.getElementById("user-signup-form");
const zipInput        = document.getElementById("zip-input");
const serviceSelect   = document.getElementById("service-select");
const distanceRadius  = document.getElementById("distance-radius");
const searchBtn       = document.getElementById("search-btn");
const nearbySearchBtn = document.getElementById("nearby-search-btn");
const nearbySearchStatus = document.getElementById("nearby-search-status");
const clearBtn        = document.getElementById("clear-btn");
const submitForm      = document.getElementById("submit-form");
const formMessage     = document.getElementById("form-message");
const productCategory = document.getElementById("product-category");
const productStatus = document.getElementById("product-status");
const productGrid = document.getElementById("product-grid");
const productPaginationBottom = document.getElementById("product-pagination-bottom");
const cartToggle = document.getElementById("cart-toggle");
const cartCount = document.getElementById("cart-count");
const productCartDialog = document.getElementById("product-cart-dialog");
const productCartItems = document.getElementById("product-cart-items");
const productCartSubtotal = document.getElementById("product-cart-subtotal");
const closeProductCartButton = document.getElementById("close-product-cart");
const proceedToCheckoutButton = document.getElementById("proceed-to-checkout");
const productCheckoutDialog = document.getElementById("product-checkout-dialog");
const closeProductCheckoutButton = document.getElementById("close-product-checkout");
const checkoutOrderSummary = document.getElementById("checkout-order-summary");
const checkoutSubtotal = document.getElementById("checkout-subtotal");
const checkoutCustomerInfo = document.getElementById("checkout-customer-info");
const continueToPaymentButton = document.getElementById("continue-to-payment");
const orderConfirmation = document.getElementById("order-confirmation");
const orderStatus = document.getElementById("order-status");
const orderDetails = document.getElementById("order-details");
const retryOrderStatus = document.getElementById("retry-order-status");
const orderSignIn = document.getElementById("order-sign-in");
const backToCartButton = document.getElementById("back-to-cart");
const productDialog = document.getElementById("product-detail-dialog");
const productDialogTitle = document.getElementById("product-dialog-title");
const productDialogContent = document.getElementById("product-dialog-content");
const closeProductDialogButton = document.getElementById("close-product-dialog");

const RESOURCE_TYPE_LABELS = {
  FULL_SERVICE_CLINIC: "Full-service clinic",
  LOW_COST_CLINIC: "Low-cost clinic",
  VACCINE_CLINIC: "Vaccine clinic",
  SPAY_NEUTER_PROGRAM: "Spay/neuter program",
  MOBILE_CLINIC: "Mobile clinic",
  COMMUNITY_VET_PROGRAM: "Community veterinary program",
  FINANCIAL_ASSISTANCE: "Financial assistance",
  OTHER_ANIMAL_WELFARE_VET_RESOURCE: "Animal-welfare veterinary resource"
};

const COST_TYPE_LABELS = {
  free: "Free services (see details)",
  low_cost: "Low-cost",
  sliding_scale: "Sliding scale",
  income_qualified: "Income-qualified",
  discounted: "Discounted services",
  financial_assistance: "Financial assistance",
  unknown: "Cost details unverified"
};

const SERVICE_LABELS = {
  vaccines: "Vaccines",
  spay: "Spay",
  neuter: "Neuter",
  checkup: "Checkup",
  dental: "Dental",
  emergency: "Urgent/emergency care",
  microchip: "Microchip",
  diagnostics: "Diagnostics",
  medication: "Medication"
};

const LISTINGS_PER_PAGE = 9;
const PRODUCTS_PER_PAGE = 9;
let currentVets = [];
let currentPage = 1;
let currentProductPage = 1;
let currentPageId = "home";
let dialogOpener = null;
let currentUser = null;
let currentCoordinates = null;
let products = [];
let productsLoaded = false;
let productsLoading = false;
let productsLoadingPromise = null;
let productDialogOpener = null;
let resumeOrderAfterSignIn = false;
const authChangeStorageKey = "pawaid-auth-change";
let checkoutStarting = false;
let authRevision = 0;
let productCartQuantities = readProductCart();
updateCartIcon();

function updateCartIcon() {
  const quantityTotal = Object.values(productCartQuantities).reduce((total, quantity) => total + quantity, 0);
  cartCount.textContent = String(quantityTotal);
  cartToggle.hidden = currentPageId !== "pet-essentials" || quantityTotal === 0;
  cartToggle.setAttribute("aria-label", quantityTotal === 1 ? "Open cart, 1 item" : `Open cart, ${quantityTotal} items`);
}

function readProductCart() {
  try {
    return cartQuantities(readCartState(currentUser?.id));
  } catch {
    return {};
  }
}

async function changeProductCart(update) {
  const accountId = currentUser?.id;
  try {
    const quantities = await updateCartStorage(accountId, cart => editCart(cart, update));
    if (accountId !== currentUser?.id) return;
    productCartQuantities = quantities;
  } catch {
    productStatus.textContent = "Your cart could not be saved. Check browser storage and try again.";
  }
  renderProductCart();
}

window.addEventListener("storage", event => {
  if (event.key === authChangeStorageKey) {
    authRevision++;
    setPublicUser(null);
    loadCurrentUser();
    return;
  }
  if (event.key !== productCartStorageKey) return;
  productCartQuantities = readProductCart();
  renderProductCart();
});

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function safeHttpUrl(value) {
  try {
    if (typeof value !== "string" || !value.trim()) return "";
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && url.hostname ? url.href : "";
  } catch {
    return "";
  }
}

function setGuestChoiceMade() {
  try {
    sessionStorage.setItem("pawaidGuestChoiceMade", "true");
  } catch (error) {
    // Guest browsing remains available when storage is disabled.
  }
}

function hasGuestChoiceBeenMade() {
  try {
    return sessionStorage.getItem("pawaidGuestChoiceMade") === "true";
  } catch (error) {
    return false;
  }
}

function signalAuthChange() {
  try { localStorage.setItem(authChangeStorageKey, cartUUID()); } catch { /* Storage may be disabled. */ }
}

function setPublicUser(user) {
  const changedAccount = currentUser?.id !== user?.id;
  currentUser = user;
  productCartQuantities = readProductCart();
  if (changedAccount && productCheckoutDialog.open) {
    if (user) renderCheckoutOrderSummary();
    else productCheckoutDialog.close();
  }
  renderProductCart();
  const isLoggedIn = Boolean(user && user.role === "user");
  publicAuthActions.hidden = isLoggedIn;
  publicUserProfile.hidden = !isLoggedIn;
  publicUsername.textContent = isLoggedIn ? String(user.username) : "";
  publicUserDropdown.hidden = true;
  publicUserButton.setAttribute("aria-expanded", "false");
  renderCheckoutCustomerInfo();
}

function setUserAuthView(view) {
  const headings = {
    welcome: "Welcome to PawAid",
    login: "Log In",
    signup: "Create an Account"
  };
  userAuthTitle.textContent = headings[view] || headings.welcome;
  userAuthDialog.querySelectorAll("[data-auth-view]").forEach(panel => {
    panel.hidden = panel.dataset.authView !== view;
  });
  document.getElementById("user-login-message").textContent = "";
  document.getElementById("user-signup-message").textContent = "";
}

function openUserAuth(view) {
  setUserAuthView(view);
  if (!userAuthDialog.open) userAuthDialog.showModal();
  if (view === "login") document.getElementById("user-login-identifier").focus();
  if (view === "signup") document.getElementById("user-signup-username").focus();
}

function continueAsGuest() {
  setGuestChoiceMade();
  if (userAuthDialog.open) userAuthDialog.close();
}

async function loadCurrentUser() {
  const revision = authRevision;
  try {
    const response = await fetch("/api/auth/me", { credentials: "same-origin" });
    if (response.ok) {
      const user = await response.json();
      if (revision !== authRevision) return;
      setPublicUser(user);
      setGuestChoiceMade();
      return;
    }
  } catch (error) {
    // A failed session check leaves the public directory in guest mode.
  }

  if (revision !== authRevision) return;
  setPublicUser(null);
  const orderId = new URLSearchParams(location.search).get("order_id");
  if (!/^[a-f\d]{24}$/i.test(orderId || "") && !hasGuestChoiceBeenMade()) openUserAuth("welcome");
}

async function submitUserAuthForm(form, endpoint, messageElement, body) {
  messageElement.textContent = "";
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({}));

    if (!response.ok) {
      messageElement.textContent = result.message || "We could not complete that request. Please try again.";
      return false;
    }

    // Only an explicit sign-in claims this browser's guest cart.
    authRevision++;
    await updateCartStorage(result.id, () => {}, true).catch(() => {});
    setPublicUser(result);
    signalAuthChange();
    setGuestChoiceMade();
    form.reset();
    if (userAuthDialog.open) userAuthDialog.close();
    if (resumeOrderAfterSignIn) {
      resumeOrderAfterSignIn = false;
      confirmOrderReturn();
    }
    return true;
  } catch (error) {
    messageElement.textContent = "Unable to connect right now. Please try again.";
    return false;
  } finally {
    submitButton.disabled = false;
  }
}

document.getElementById("continue-as-guest").addEventListener("click", continueAsGuest);
document.getElementById("close-user-auth").addEventListener("click", continueAsGuest);
document.getElementById("open-user-login").addEventListener("click", () => openUserAuth("login"));
document.getElementById("open-user-signup").addEventListener("click", () => openUserAuth("signup"));

userAuthDialog.addEventListener("click", event => {
  const viewButton = event.target.closest("[data-open-auth-view]");
  if (viewButton) setUserAuthView(viewButton.dataset.openAuthView);
});

userAuthDialog.addEventListener("close", () => {
  if (!currentUser) setGuestChoiceMade();
});

currentUserLoginForm.addEventListener("submit", async event => {
  event.preventDefault();
  await submitUserAuthForm(
    currentUserLoginForm,
    "/api/auth/login",
    document.getElementById("user-login-message"),
    {
      identifier: document.getElementById("user-login-identifier").value.trim(),
      password: document.getElementById("user-login-password").value
    }
  );
});

currentUserSignupForm.addEventListener("submit", async event => {
  event.preventDefault();
  const password = document.getElementById("user-signup-password").value;
  const confirmPassword = document.getElementById("user-signup-confirm-password").value;
  const message = document.getElementById("user-signup-message");
  if (password !== confirmPassword) {
    message.textContent = "Password confirmation does not match.";
    return;
  }

  await submitUserAuthForm(
    currentUserSignupForm,
    "/api/auth/signup",
    message,
    {
      username: document.getElementById("user-signup-username").value.trim(),
      email: document.getElementById("user-signup-email").value.trim(),
      password,
      confirmPassword
    }
  );
});

publicUserButton.addEventListener("click", () => {
  const isExpanded = publicUserButton.getAttribute("aria-expanded") === "true";
  publicUserButton.setAttribute("aria-expanded", String(!isExpanded));
  publicUserDropdown.hidden = isExpanded;
});

document.addEventListener("click", event => {
  if (!publicUserProfile.contains(event.target)) {
    publicUserDropdown.hidden = true;
    publicUserButton.setAttribute("aria-expanded", "false");
  }
});

document.getElementById("public-user-logout").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin"
    });
    if (!response.ok) throw new Error("Logout failed");

    authRevision++;
    setGuestChoiceMade();
    setPublicUser(null);
    signalAuthChange();
  } catch (error) {
    window.alert("Unable to log out right now. Please try again.");
  } finally {
    button.disabled = false;
  }
});

setPublicUser(null);
const initialUserLoaded = loadCurrentUser();

function displayCostTypes(vet) {
  const costTypes = Array.isArray(vet.costType) && vet.costType.length
    ? vet.costType.filter(type => type !== "unknown")
    : [];

  if (!costTypes.length) return [COST_TYPE_LABELS.unknown];

  const labels = [];
  if (costTypes.includes("free")) {
    labels.push(
      costTypes.includes("income_qualified") || vet.eligibility
        ? "Free for eligible clients"
        : "Free services"
    );
  }

  const otherLabels = costTypes
    .filter(type => type !== "free")
    .map(type => COST_TYPE_LABELS[type] || COST_TYPE_LABELS.unknown);

  return [...new Set([
    ...labels,
    ...otherLabels
  ])];
}

function renderPagination() {
  const pageCount = Math.ceil(currentVets.length / LISTINGS_PER_PAGE);

  if (pageCount === 0) {
    paginationBottom.innerHTML = "";
    return;
  }

  const start = (currentPage - 1) * LISTINGS_PER_PAGE + 1;
  const end = Math.min(currentPage * LISTINGS_PER_PAGE, currentVets.length);
  const countMarkup = `<span class="pagination-count">Showing ${start}–${end} of ${currentVets.length} listings</span>`;
  if (pageCount === 1) {
    paginationBottom.innerHTML = countMarkup;
    return;
  }

  const firstPage = Math.max(1, Math.min(currentPage - 2, pageCount - 4));
  const lastPage = Math.min(pageCount, firstPage + 4);
  const pageButtons = [];

  if (firstPage > 1) pageButtons.push('<button type="button" data-page="1">1</button>');
  if (firstPage > 2) pageButtons.push('<span class="pagination-ellipsis" aria-hidden="true">…</span>');
  for (let page = firstPage; page <= lastPage; page++) {
    pageButtons.push(`<button type="button" data-page="${page}" ${page === currentPage ? 'aria-current="page"' : ""}>${page}</button>`);
  }
  if (lastPage < pageCount - 1) pageButtons.push('<span class="pagination-ellipsis" aria-hidden="true">…</span>');
  if (lastPage < pageCount) pageButtons.push(`<button type="button" data-page="${pageCount}">${pageCount}</button>`);

  const markup = `
    ${countMarkup}
    <div class="pagination-controls">
      <button type="button" data-page="${currentPage - 1}" ${currentPage === 1 ? "disabled" : ""} aria-label="Previous page">‹ Previous</button>
      ${pageButtons.join("")}
      <button type="button" data-page="${currentPage + 1}" ${currentPage === pageCount ? "disabled" : ""} aria-label="Next page">Next ›</button>
    </div>
  `;
  paginationBottom.innerHTML = markup;
}

function renderCurrentPage() {
  const start = (currentPage - 1) * LISTINGS_PER_PAGE;
  displayVets(currentVets.slice(start, start + LISTINGS_PER_PAGE));
  renderPagination();
}

paginationBottom.addEventListener("click", event => {
  const button = event.target.closest("button[data-page]");
  if (!button || button.disabled) return;
  const nextPage = Number(button.dataset.page);
  const pageCount = Math.ceil(currentVets.length / LISTINGS_PER_PAGE);
  if (!Number.isInteger(nextPage) || nextPage < 1 || nextPage > pageCount) return;
  currentPage = nextPage;
  renderCurrentPage();
  vetContainer.scrollIntoView({ behavior: "smooth", block: "start" });
});

vetContainer.addEventListener("click", event => {
  const button = event.target.closest("button[data-open-vet-details]");
  if (!button) return;

  const vet = currentVets[Number(button.dataset.vetIndex)];
  if (!vet) return;

  dialogOpener = button;
  vetDialogTitle.textContent = String(vet.name ?? "Listing details");
  vetDialogContent.innerHTML = renderVetDetails(vet);
  document.body.classList.add("dialog-open");
  vetDetailDialog.showModal();
});

closeVetDialogButton.addEventListener("click", () => vetDetailDialog.close());

vetDetailDialog.addEventListener("click", event => {
  if (event.target === vetDetailDialog) vetDetailDialog.close();
});

vetDetailDialog.addEventListener("close", () => {
  document.body.classList.remove("dialog-open");
  if (dialogOpener?.isConnected) dialogOpener.focus();
  dialogOpener = null;
});

// ============================================================
// NAVIGATION — Switch between PawAid views
// ============================================================

const navLinks = document.querySelectorAll(".nav-links a");
const pageLinks = document.querySelectorAll("[data-page-link]");
const pageSections = document.querySelectorAll(".page-section");

// Show the selected page section
function showPage(pageId) {
  const targetSection = document.getElementById(pageId);
  if (!targetSection || !targetSection.classList.contains("page-section")) return false;

  pageSections.forEach(section => {
    section.classList.toggle(
      "active-section",
      section.id === pageId
    );
  });
  return true;
}

function navigateToPage(pageId) {
  if (!showPage(pageId)) return;

  currentPageId = pageId;
  updateCartIcon();
  navLinks.forEach(navLink => navLink.removeAttribute("aria-current"));
  const activeNavLink = [...navLinks].find(link => link.getAttribute("href") === `#${pageId}`);
  activeNavLink?.setAttribute("aria-current", "page");
  if (pageId === "pet-essentials") loadProducts();
}

// Handle public navigation, including the logo and the Home call to action.
pageLinks.forEach(link => {
  link.addEventListener("click", (event) => {
    event.preventDefault();
    navigateToPage(link.dataset.pageLink);
  });
});

function productImageMarkup(product, detail = false) {
  const imageUrl = safeHttpUrl(product.imageUrl);
  const imageClass = detail ? "product-detail-image" : "product-image";
  const imageMarkup = imageUrl
    ? `<img class="${imageClass}" src="${escapeHtml(imageUrl)}" alt="${escapeHtml(product.name)}" loading="lazy" decoding="async"><p class="product-image-placeholder" hidden>Product image unavailable</p>`
    : '<p class="product-image-placeholder">Product image unavailable</p>';
  return `<div class="${detail ? "product-detail-image-wrap" : "product-image-wrap"}">${imageMarkup}</div>`;
}

function formatProductPrice(price) {
  return Number(price).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function productStockLabel(product) {
  const stock = Number(product.stock);
  return Number.isInteger(stock) && stock >= 0 ? `${stock} left` : "Availability unavailable";
}

function renderProductCart() {
  const activeProducts = new Map(products.map(product => [String(product._id), product]));
  const quantityTotal = Object.values(productCartQuantities).reduce((total, quantity) => total + quantity, 0);
  updateCartIcon();
  proceedToCheckoutButton.disabled = quantityTotal === 0;
  if (quantityTotal === 0) {
    productCartItems.innerHTML = '<p class="product-cart-empty">Your cart is empty.</p>';
    productCartSubtotal.textContent = "Subtotal: $0.00";
    return;
  }

  let subtotalCents = 0;
  productCartItems.innerHTML = Object.entries(productCartQuantities).map(([id, quantity]) => {
    const product = activeProducts.get(id);
    if (!product) {
      return `<article class="product-cart-item">
        <p>Unavailable product · Quantity: ${quantity}</p>
        <button type="button" data-cart-action="remove" data-product-id="${escapeHtml(id)}">Remove</button>
      </article>`;
    }
    const lineTotalCents = Math.round(Number(product.price) * 100) * quantity;
    subtotalCents += lineTotalCents;
    return `
      <article class="product-cart-item">
        <div>
          <strong>${escapeHtml(product.name)}</strong>
          <p>${escapeHtml(formatProductPrice(product.price))} each · ${escapeHtml(productStockLabel(product))}</p>
          <p>Line total: ${escapeHtml(formatProductPrice(lineTotalCents / 100))}</p>
        </div>
        <div class="product-cart-controls" aria-label="Quantity for ${escapeHtml(product.name)}">
          <button type="button" data-cart-action="decrease" data-product-id="${escapeHtml(id)}" aria-label="Decrease quantity of ${escapeHtml(product.name)}">−</button>
          <span>${quantity}</span>
          <button type="button" data-cart-action="increase" data-product-id="${escapeHtml(id)}" aria-label="Increase quantity of ${escapeHtml(product.name)}">+</button>
          <button type="button" data-cart-action="remove" data-product-id="${escapeHtml(id)}" aria-label="Remove ${escapeHtml(product.name)} from cart">Remove</button>
        </div>
      </article>
    `;
  }).join("");
  productCartSubtotal.textContent = `Subtotal: ${formatProductPrice(subtotalCents / 100)}`;
}

function renderCheckoutOrderSummary() {
  const activeProducts = new Map(products.map(product => [String(product._id), product]));
  let subtotalCents = 0;
  const rows = Object.entries(productCartQuantities).map(([id, quantity]) => {
    const product = activeProducts.get(id);
    if (!product) return "";
    const lineTotalCents = Math.round(Number(product.price) * 100) * quantity;
    subtotalCents += lineTotalCents;
    return `
      <article class="product-cart-item checkout-summary-item">
        <div>
          <strong>${escapeHtml(product.name)}</strong>
          <p>Quantity: ${quantity} · ${escapeHtml(formatProductPrice(product.price))} each</p>
        </div>
        <strong>${escapeHtml(formatProductPrice(lineTotalCents / 100))}</strong>
      </article>
    `;
  }).filter(Boolean);

  checkoutOrderSummary.innerHTML = rows.length ? rows.join("") : '<p class="product-cart-empty">Your cart is empty.</p>';
  checkoutSubtotal.textContent = `Subtotal: ${formatProductPrice(subtotalCents / 100)}`;
  continueToPaymentButton.disabled = checkoutStarting || rows.length === 0;
}

function renderCheckoutCustomerInfo() {
  if (!checkoutCustomerInfo) return;
  if (currentUser?.role === "user") {
    checkoutCustomerInfo.innerHTML = `
      <p><strong>Username:</strong> ${escapeHtml(currentUser.username)}</p>
      <p><strong>Email:</strong> ${escapeHtml(currentUser.email)}</p>
    `;
    return;
  }

  checkoutCustomerInfo.innerHTML = `
    <p>Guests can review the order. Log in or sign up before continuing to payment.</p>
    <div class="checkout-auth-actions">
      <button id="checkout-login" class="checkout-secondary-button" type="button">Log In</button>
      <button id="checkout-signup" class="checkout-secondary-button" type="button">Sign Up</button>
    </div>
  `;
}

function openProductCheckout() {
  renderCheckoutOrderSummary();
  renderCheckoutCustomerInfo();
  if (productCartDialog.open) productCartDialog.close();
  productCheckoutDialog.showModal();
}

async function addProductToCart(product) {
  const stock = Number(product.stock);
  if (!Number.isInteger(stock) || stock < 1) {
    productStatus.textContent = "This product is currently unavailable.";
    return;
  }

  const id = String(product._id);
  await changeProductCart(quantities => {
    const currentQuantity = quantities[id] || 0;
    if (currentQuantity >= stock) {
      productStatus.textContent = `Only ${stock} available for ${product.name}.`;
      return;
    }
    quantities[id] = currentQuantity + 1;
    productStatus.textContent = `${product.name} added to your cart.`;
  });
}

function renderProductPagination(productCount) {
  const pageCount = Math.ceil(productCount / PRODUCTS_PER_PAGE);
  if (pageCount === 0) {
    productPaginationBottom.innerHTML = "";
    return;
  }

  const start = (currentProductPage - 1) * PRODUCTS_PER_PAGE + 1;
  const end = Math.min(currentProductPage * PRODUCTS_PER_PAGE, productCount);
  const countMarkup = `<span class="pagination-count">Showing ${start}–${end} of ${productCount} products</span>`;
  if (pageCount === 1) {
    productPaginationBottom.innerHTML = countMarkup;
    return;
  }

  const firstPage = Math.max(1, Math.min(currentProductPage - 2, pageCount - 4));
  const lastPage = Math.min(pageCount, firstPage + 4);
  const pageButtons = [];

  if (firstPage > 1) pageButtons.push('<button type="button" data-product-page="1">1</button>');
  if (firstPage > 2) pageButtons.push('<span class="pagination-ellipsis" aria-hidden="true">…</span>');
  for (let page = firstPage; page <= lastPage; page++) {
    pageButtons.push(`<button type="button" data-product-page="${page}" ${page === currentProductPage ? 'aria-current="page"' : ""}>${page}</button>`);
  }
  if (lastPage < pageCount - 1) pageButtons.push('<span class="pagination-ellipsis" aria-hidden="true">…</span>');
  if (lastPage < pageCount) pageButtons.push(`<button type="button" data-product-page="${pageCount}">${pageCount}</button>`);

  productPaginationBottom.innerHTML = `
    ${countMarkup}
    <div class="pagination-controls">
      <button type="button" data-product-page="${currentProductPage - 1}" ${currentProductPage === 1 ? "disabled" : ""} aria-label="Previous product page">‹ Previous</button>
      ${pageButtons.join("")}
      <button type="button" data-product-page="${currentProductPage + 1}" ${currentProductPage === pageCount ? "disabled" : ""} aria-label="Next product page">Next ›</button>
    </div>
  `;
}

function renderProducts() {
  const selectedCategory = productCategory.value;
  const visibleProducts = products
    .map((product, index) => ({ product, index }))
    .filter(({ product }) => !selectedCategory || product.category === selectedCategory);

  if (visibleProducts.length === 0) {
    productGrid.innerHTML = "";
    productPaginationBottom.innerHTML = "";
    productStatus.textContent = selectedCategory ? "No products found in this category." : "No products are available right now.";
    return;
  }

  const pageCount = Math.ceil(visibleProducts.length / PRODUCTS_PER_PAGE);
  if (currentProductPage > pageCount) currentProductPage = 1;
  const start = (currentProductPage - 1) * PRODUCTS_PER_PAGE;
  const pageProducts = visibleProducts.slice(start, start + PRODUCTS_PER_PAGE);

  productStatus.textContent = "";
  productGrid.innerHTML = pageProducts.map(({ product, index }) => `
    <article class="product-card">
      ${productImageMarkup(product)}
      <p class="product-category">${escapeHtml(product.category)}</p>
      <button class="product-details-trigger" type="button" data-product-index="${index}" aria-haspopup="dialog" aria-controls="product-detail-dialog">
        ${escapeHtml(product.name)}
      </button>
      <p class="product-price">${escapeHtml(formatProductPrice(product.price))}</p>
      <p class="product-availability">${escapeHtml(productStockLabel(product))}</p>
      <button class="product-add-button" type="button" data-product-add="${escapeHtml(product._id)}">Add to Cart</button>
    </article>
  `).join("");
  renderProductPagination(visibleProducts.length);
}

async function loadProducts() {
  if (productsLoaded) return;
  if (productsLoading) return productsLoadingPromise;
  productsLoading = true;
  productStatus.textContent = "Loading products…";

  productsLoadingPromise = (async () => {
    try {
      const response = await fetch("/api/products", { credentials: "same-origin" });
      if (!response.ok) throw new Error("Product catalog unavailable");
      const result = await response.json();
      products = Array.isArray(result) ? result : [];
      const categories = [...new Set(products.map(product => product.category))].sort();
      productCategory.innerHTML = `<option value="">All categories</option>${categories.map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("")}`;
      renderProductCart();
      productsLoaded = true;
      renderProducts();
    } catch (error) {
      productStatus.textContent = "Unable to load products right now. Please try again later.";
      productGrid.innerHTML = "";
    } finally {
      productsLoading = false;
      productsLoadingPromise = null;
    }
  })();
  return productsLoadingPromise;
}

function closeProductDialog() {
  if (productDialog.open) productDialog.close();
}

productCategory.addEventListener("change", () => {
  currentProductPage = 1;
  renderProducts();
});

productPaginationBottom.addEventListener("click", event => {
  const button = event.target.closest("button[data-product-page]");
  if (!button || button.disabled) return;
  const nextPage = Number(button.dataset.productPage);
  const productCount = products.filter(product => !productCategory.value || product.category === productCategory.value).length;
  const pageCount = Math.ceil(productCount / PRODUCTS_PER_PAGE);
  if (!Number.isInteger(nextPage) || nextPage < 1 || nextPage > pageCount) return;
  currentProductPage = nextPage;
  renderProducts();
  productGrid.scrollIntoView({ behavior: "smooth", block: "start" });
});

cartToggle.addEventListener("click", async () => {
  await loadProducts();
  if (!productsLoaded) {
    productCartItems.innerHTML = '<p class="product-cart-empty">Your cart is temporarily unavailable. Please try again.</p>';
    productCartSubtotal.textContent = "";
    proceedToCheckoutButton.disabled = true;
    if (!productCartDialog.open) productCartDialog.showModal();
    return;
  }
  renderProductCart();
  if (!productCartDialog.open) productCartDialog.showModal();
});

productCartItems.addEventListener("click", async event => {
  const button = event.target.closest("button[data-cart-action][data-product-id]");
  if (!button) return;
  const id = button.dataset.productId;
  const product = products.find(item => String(item._id) === id);
  const action = button.dataset.cartAction;
  await changeProductCart(quantities => {
    if (!quantities[id]) return;
    if (action === "remove") {
      delete quantities[id];
    } else if (action === "decrease") {
      quantities[id] -= 1;
      if (quantities[id] === 0) delete quantities[id];
    } else if (action === "increase" && quantities[id] < product?.stock) {
      quantities[id] += 1;
    }
  });
});

closeProductCartButton.addEventListener("click", () => productCartDialog.close());
productCartDialog.addEventListener("click", event => {
  if (event.target === productCartDialog) productCartDialog.close();
});
proceedToCheckoutButton.addEventListener("click", openProductCheckout);

checkoutCustomerInfo.addEventListener("click", event => {
  if (event.target.closest("#checkout-login")) openUserAuth("login");
  if (event.target.closest("#checkout-signup")) openUserAuth("signup");
});

continueToPaymentButton.addEventListener("click", async () => {
  if (currentUser?.role !== "user") {
    openUserAuth("login");
    return;
  }

  if (checkoutStarting) return;
  checkoutStarting = true;
  const accountId = currentUser.id;
  continueToPaymentButton.disabled = true;
  continueToPaymentButton.textContent = "Opening Stripe...";

  try {
    const snapshot = await updateCartStorage(accountId, startCartCheckout);
    if (!snapshot || accountId !== currentUser?.id) return;
    const response = await fetch("/api/stripe/create-checkout-session", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ ...snapshot, accountId })
    });

    const data = await response.json();

    if (accountId !== currentUser?.id) return;
    if (data.newAttemptRequired) {
      await updateCartStorage(accountId, cart => finishCartCheckout(cart, {
        attemptId: snapshot.attemptId, status: "failed"
      }));
    }
    if (response.ok && data.status === "paid") {
      window.location.href = `/?payment=success&order_id=${encodeURIComponent(data.orderId)}`;
      return;
    }
    if (data.resumeUrl && window.confirm("An earlier checkout is open. Open it in Stripe to review or cancel it?")) {
      window.location.href = data.resumeUrl;
      return;
    }
    if (!response.ok || !data.url) throw new Error(data.error || data.message || "Unable to start payment.");
    window.location.href = data.url;
  } catch (error) {
    alert(error.message || "Unable to start payment. Please try again.");
  } finally {
    checkoutStarting = false;
    continueToPaymentButton.textContent = "Continue to Payment";
    renderCheckoutOrderSummary();
  }
});

backToCartButton.addEventListener("click", () => {
  productCheckoutDialog.close();
  renderProductCart();
  productCartDialog.showModal();
});

closeProductCheckoutButton.addEventListener("click", () => productCheckoutDialog.close());
productCheckoutDialog.addEventListener("click", event => {
  if (event.target === productCheckoutDialog) productCheckoutDialog.close();
});

productGrid.addEventListener("click", event => {
  const addButton = event.target.closest("button[data-product-add]");
  if (addButton) {
    const product = products.find(item => String(item._id) === addButton.dataset.productAdd);
    if (product) addProductToCart(product);
    return;
  }

  const trigger = event.target.closest("button[data-product-index]");
  if (!trigger) return;
  const product = products[Number(trigger.dataset.productIndex)];
  if (!product) return;

  productDialogOpener = trigger;
  productDialogTitle.textContent = String(product.name ?? "Product details");
  productDialogContent.innerHTML = `
    ${productImageMarkup(product, true)}
    <p class="product-category">${escapeHtml(product.category)}</p>
    <p class="product-price">${escapeHtml(formatProductPrice(product.price))}</p>
    ${product.description ? `<p>${escapeHtml(product.description)}</p>` : ""}
    <p class="product-availability">${escapeHtml(productStockLabel(product))}</p>
  `;
  productDialog.showModal();
});

function handleProductImageFailure(event) {
  const image = event.target;
  if (!image.matches("img.product-image, img.product-detail-image")) return;
  image.hidden = true;
  const placeholder = image.nextElementSibling;
  if (placeholder?.classList.contains("product-image-placeholder")) placeholder.hidden = false;
}

productGrid.addEventListener("error", handleProductImageFailure, true);
productDialogContent.addEventListener("error", handleProductImageFailure, true);
closeProductDialogButton.addEventListener("click", closeProductDialog);
productDialog.addEventListener("click", event => {
  if (event.target === productDialog) closeProductDialog();
});
productDialog.addEventListener("close", () => {
  if (productDialogOpener?.isConnected) productDialogOpener.focus();
  productDialogOpener = null;
});

// Home is the default page when the app first loads
navLinks[0].setAttribute("aria-current", "page");


// ============================================================
// FUNCTION 1 — fetchVets(zip, service)
// Fetches vet listings from the API and displays them
// ============================================================
async function fetchVets(zip = "", service = "", coordinates = null, radiusMiles = Number(distanceRadius.value)) {
  currentPage = 1;
  // Build the URL — add filters if they exist
  // e.g. http://localhost:5001/api/vets?zip=11226&service=vaccines
  let url = API_URL;
  const params = [];
  if (zip)     params.push(`zip=${encodeURIComponent(zip)}`);
  if (service) params.push(`service=${encodeURIComponent(service)}`);
  if (coordinates) {
    params.push(`lat=${encodeURIComponent(coordinates.latitude)}`);
    params.push(`lng=${encodeURIComponent(coordinates.longitude)}`);
    params.push(`radiusMiles=${encodeURIComponent(radiusMiles)}`);
  }
  if (params.length > 0) url += "?" + params.join("&");

  try {
    // fetch() sends a GET request to the URL
    // await pauses here until the server responds
    const response = await fetch(url);
    if (!response.ok) throw new Error("Failed to load listings");

    // .json() converts the raw response into a JavaScript array
    const vets = await response.json();

    currentVets = Array.isArray(vets) ? vets : [];
    currentPage = 1;
    renderCurrentPage();

  } catch (error) {
    // If fetch fails (e.g. server is off) show an error
    vetContainer.innerHTML = "<p>Error loading listings. Is your server running?</p>";
    currentVets = [];
    paginationBottom.innerHTML = "";
  }
}

function formatDistance(vet) {
  if (vet.distanceMiles === undefined || vet.distanceMiles === null || vet.distanceMiles === "") return "";
  const distance = Number(vet.distanceMiles);
  return Number.isFinite(distance) && distance >= 0 ? distance.toFixed(1) : "";
}


// ============================================================
// FUNCTION 2 — displayVets(vets)
// Takes an array of vet objects and builds HTML cards
// ============================================================
function formatVetLocation(vet) {
  const place = [vet.city, vet.state, vet.zip].filter(Boolean).join(" ");
  return [vet.address, place].filter(Boolean).map(escapeHtml).join(", ");
}

function renderVetDetails(vet) {
  const sources = (Array.isArray(vet.sourceUrls) ? vet.sourceUrls : [])
    .map(url => {
      const safeUrl = safeHttpUrl(url);
      return safeUrl
        ? `<li><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a></li>`
        : "";
    })
    .filter(Boolean);
  const services = (Array.isArray(vet.services) ? vet.services : [])
    .map(service => `<span class="service-tag">${escapeHtml(SERVICE_LABELS[service] || service)}</span>`)
    .join("");
  const costTypes = displayCostTypes(vet)
    .map(label => `<span class="badge ${label.startsWith("Free") ? "free" : "affordable"}">${escapeHtml(label)}</span>`)
    .join("");
  const verification = String(vet.verificationStatus || "unverified").replaceAll("_", " ");
  const verifiedDate = vet.verifiedAt ? ` · ${String(vet.verifiedAt).slice(0, 10)}` : "";

  return `
    <div class="vet-dialog-badges">
      <span class="badge resource-type">${escapeHtml(RESOURCE_TYPE_LABELS[vet.resourceType] || "Resource type unverified")}</span>
      ${costTypes}
    </div>
    ${formatVetLocation(vet) ? `<p class="address">📍 ${formatVetLocation(vet)}</p>` : ""}
    ${formatDistance(vet) ? `<p class="vet-distance">${formatDistance(vet)} miles away</p>` : ""}
    ${vet.phone ? `<p class="phone">📞 ${escapeHtml(vet.phone)}</p>` : ""}
    ${safeHttpUrl(vet.website) ? `<p><a href="${escapeHtml(safeHttpUrl(vet.website))}" target="_blank" rel="noopener noreferrer">🌐 Visit Website</a></p>` : ""}
    ${services ? `<div class="services">${services}</div>` : ""}
    ${vet.notes ? `<section class="vet-dialog-detail"><h3>About / Notes</h3><p>${escapeHtml(vet.notes)}</p></section>` : ""}
    ${vet.eligibility ? `<section class="vet-dialog-detail"><h3>Eligibility</h3><p>${escapeHtml(vet.eligibility)}</p></section>` : ""}
    ${sources.length ? `<section class="vet-dialog-detail"><h3>Source / Learn more</h3><ul>${sources.join("")}</ul></section>` : ""}
    <section class="vet-dialog-detail"><p><strong>Verification:</strong> ${escapeHtml(verification)}${escapeHtml(verifiedDate)}</p></section>
  `;
}

function displayVets(vets) {
  if (vets.length === 0) {
    vetContainer.innerHTML =
      '<p class="listing-empty">No listings found. Try a different search.</p>';
    return;
  }

  const pageStart = (currentPage - 1) * LISTINGS_PER_PAGE;
  const html = vets.map((vet, index) => `
    <article class="vet-card">
      <div class="card-header">
        <button class="listing-name-button" type="button" data-open-vet-details data-vet-index="${pageStart + index}" aria-haspopup="dialog" aria-controls="vet-detail-dialog">
          <span class="card-toggle-name">${escapeHtml(vet.name)}</span>
        </button>
        <div class="card-badges" aria-label="Resource and cost information">
          <span class="badge resource-type">
            ${escapeHtml(RESOURCE_TYPE_LABELS[vet.resourceType] || "Resource type unverified")}
          </span>
          ${displayCostTypes(vet).map(label => `<span class="badge ${label.startsWith("Free") ? "free" : "affordable"}">${escapeHtml(label)}</span>`).join("")}
        </div>
      </div>

      ${(vet.address || vet.city || vet.state || vet.zip)
        ? `<p class="address">📍 ${[
            vet.address,
            [vet.city, vet.state, vet.zip].filter(Boolean).join(" ")
          ].filter(Boolean).map(escapeHtml).join(", ")}</p>`
        : ""
      }

      ${formatDistance(vet) ? `<p class="vet-distance">${formatDistance(vet)} miles away</p>` : ""}

      ${vet.phone ? `<p class="phone">📞 ${escapeHtml(vet.phone)}</p>` : ""}

      ${safeHttpUrl(vet.website)
        ? `<p><a href="${escapeHtml(safeHttpUrl(vet.website))}" target="_blank" rel="noopener noreferrer">🌐 Visit Website</a></p>`
        : ""
      }

      ${Array.isArray(vet.services) && vet.services.length ? `<div class="services">
        ${vet.services
          .map(service => `<span class="service-tag">${escapeHtml(SERVICE_LABELS[service] || service)}</span>`)
          .join("")
        }
      </div>` : ""}

    </article>
  `).join("");

  vetContainer.innerHTML = html;
}

// Confirm that a vet listing is still accurate
async function confirmVet(id) {
  try {
    const response = await fetch(`/api/vets/${id}/confirm`, {
      method: "PUT"
    });

    if (!response.ok) {
      throw new Error("Failed to confirm listing");
    }

    alert("✅ Thank you for helping keep PawAid accurate!");

    // Refresh the listings so the new count appears
    fetchVets(
      zipInput.value.trim(),
      serviceSelect.value,
      currentCoordinates
    );

  } catch (error) {
    alert("❌ Could not confirm this listing.");
  }
}
// Show the report form
function showReportForm(id) {
  const form = document.getElementById(`report-form-${id}`);

  if (form) {
    form.style.display = "block";
  }
}


// Hide the report form
function hideReportForm(id) {
  const form = document.getElementById(`report-form-${id}`);

  if (form) {
    form.style.display = "none";
  }
}


// Submit a community report
async function submitReport(id) {
  try {

    // Find the selected reason
    const selectedReason = document.querySelector(
      `input[name="reason-${id}"]:checked`
    );

    if (!selectedReason) {
      alert("Please select a reason for your report.");
      return;
    }


    // Get optional details
    const detailsInput = document.getElementById(
      `details-${id}`
    );

    const details = detailsInput
      ? detailsInput.value.trim()
      : "";


    // Send report to backend
    const response = await fetch(
      `/api/vets/${id}/report`,
      {
        method: "POST",

        headers: {
          "Content-Type": "application/json"
        },

        body: JSON.stringify({
          reason: selectedReason.value,
          details: details
        })
      }
    );


    if (!response.ok) {
      const error = await response.json();

      throw new Error(
        error.message || "Failed to submit report"
      );
    }


    alert(
      "✅ Thank you! Your report has been submitted."
    );


    // Hide the report form
    hideReportForm(id);


  } catch (error) {

    alert(
      "❌ Could not submit report: " +
      error.message
    );

  }
}


// ============================================================
// FUNCTION 3 — Handle search button click
// ============================================================
searchBtn.addEventListener("click", () => {
  // .trim() removes accidental spaces before/after
  const zip     = zipInput.value.trim();
  const service = serviceSelect.value;
  fetchVets(zip, service, currentCoordinates);
});

nearbySearchBtn.addEventListener("click", () => {
  if (!navigator.geolocation) {
    nearbySearchStatus.textContent = "Location search is not available in this browser.";
    nearbySearchStatus.hidden = false;
    return;
  }

  currentCoordinates = null;
  nearbySearchBtn.disabled = true;
  nearbySearchStatus.textContent = "Finding your location…";
  nearbySearchStatus.hidden = false;
  navigator.geolocation.getCurrentPosition(
    position => {
      currentCoordinates = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude
      };
      const radiusMiles = Number(distanceRadius.value);
      nearbySearchStatus.textContent = `Nearby search active: within ${radiusMiles} miles.`;
      nearbySearchBtn.disabled = false;
      fetchVets(zipInput.value.trim(), serviceSelect.value, currentCoordinates, radiusMiles);
    },
    () => {
      nearbySearchStatus.textContent = "We could not access your location. Check your browser permission and try again.";
      nearbySearchBtn.disabled = false;
    },
    { enableHighAccuracy: false, maximumAge: 300000, timeout: 10000 }
  );
});

distanceRadius.addEventListener("change", () => {
  if (!currentCoordinates) return;
  const radiusMiles = Number(distanceRadius.value);
  nearbySearchStatus.textContent = `Nearby search active: within ${radiusMiles} miles.`;
  fetchVets(zipInput.value.trim(), serviceSelect.value, currentCoordinates, radiusMiles);
});


// ============================================================
// FUNCTION 4 — Handle clear button click
// ============================================================
clearBtn.addEventListener("click", () => {
  zipInput.value      = "";
  serviceSelect.value = "";
  currentCoordinates = null;
  nearbySearchStatus.textContent = "";
  nearbySearchStatus.hidden = true;
  distanceRadius.value = "5";
  fetchVets(); // fetch all with no filters
});


// ============================================================
// FUNCTION 5 — Handle form submission (POST a new vet)
// ============================================================
submitForm.addEventListener("submit", async (e) => {
  // Prevent the default form behavior (page reload)
  e.preventDefault();

  // Collect all checked service checkboxes into an array
  const checkedBoxes = document.querySelectorAll(".checkbox-group input:checked");
  const services = Array.from(checkedBoxes).map(cb => cb.value);

  // Build the vet object from the form fields
  const newVet = {
    name:    document.getElementById("name").value.trim(),
    address: document.getElementById("address").value.trim(),
    city:    document.getElementById("city").value.trim(),
    state:   document.getElementById("state").value.trim(),
    zip:     document.getElementById("zip").value.trim(),
    phone:   document.getElementById("phone").value.trim(),
    website: document.getElementById("website").value.trim(),
    notes:   document.getElementById("notes").value.trim(),
    services: services,
    isFree:  document.getElementById("isFree").checked,
  };

  try {
    // fetch() with method POST sends data TO the server
    const response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json", // tell server we're sending JSON
      },
      body: JSON.stringify(newVet), // convert JS object to JSON string
    });

    if (response.ok) {
      formMessage.textContent = "✅ Listing submitted! It will appear after review.";
      formMessage.style.color = "green";
      submitForm.reset(); // clear the form
    } else {
      const error = await response.json();
      formMessage.textContent = "❌ Error: " + error.message;
      formMessage.style.color = "red";
    }

  } catch (error) {
    formMessage.textContent = "❌ Could not connect to server.";
    formMessage.style.color = "red";
  }
});


// ============================================================
// START — Load all vets when the page first opens
// ============================================================
// This runs immediately when app.js loads
fetchVets();

async function confirmOrderReturn() {
  const params = new URLSearchParams(location.search);
  const orderId = params.get("order_id");
  const payment = params.get("payment");
  if (!/^[a-f\d]{24}$/i.test(orderId || "") || !["success", "cancelled"].includes(payment)) return;

  await initialUserLoaded;
  const accountId = currentUser?.id;
  if (currentPageId !== "pet-essentials") navigateToPage("pet-essentials");
  if (!orderConfirmation.open) orderConfirmation.showModal();
  retryOrderStatus.hidden = true;
  orderSignIn.hidden = true;
  orderDetails.textContent = "";
  orderStatus.textContent = payment === "cancelled" ? "Checking cancellation…" : "Confirming your payment…";
  const endpoint = `/api/stripe/orders/${orderId}`;

  try {
    if (payment === "cancelled") {
      await fetch(`${endpoint}/cancel`, { method: "POST", credentials: "same-origin" }).catch(() => {});
    }

    for (let attempt = 0; attempt < 8; attempt++) {
      const response = await fetch(endpoint, { credentials: "same-origin", cache: "no-store" });
      if (response.status === 401) {
        orderStatus.textContent = "Sign in with the account you used at checkout to view your order.";
        orderSignIn.hidden = false;
        return;
      }
      if (response.status === 404) {
        orderStatus.textContent = "This order is unavailable for the signed-in account.";
        return;
      }
      if (!response.ok) throw new Error("Unable to check order status");
      let order = await response.json();

      if (attempt === 0 && order.status === "pending") {
        // Try Stripe directly once if webhook fulfillment hasn't reached PawAid.
        const recovery = await fetch(`${endpoint}/reconcile`, {
          method: "POST", credentials: "same-origin", cache: "no-store"
        }).catch(() => null);
        if (recovery?.ok) order = await recovery.json();
      }

      if (order.status === "paid") {
        let cartUpdated = true;
        try {
          if (accountId && accountId === order.accountId && accountId === currentUser?.id) {
            const quantities = await updateCartStorage(accountId, cart => finishCartCheckout(cart, order));
            if (accountId === currentUser?.id) {
              productCartQuantities = quantities;
              renderProductCart();
            }
          }
        } catch {
          cartUpdated = false;
        }
        orderStatus.textContent = cartUpdated ? "Payment status: Paid" : "Payment status: Paid. Your cart could not be saved.";
        retryOrderStatus.hidden = cartUpdated;
        orderDetails.innerHTML = `
          <p>Order number: ${escapeHtml(order.orderId)}</p>
          <ul>${order.items.map(item => `<li>${escapeHtml(item.name)} × ${item.quantity}</li>`).join("")}</ul>
          <p class="product-cart-subtotal">Total: ${escapeHtml(new Intl.NumberFormat("en-US", {
            style: "currency", currency: order.currency
          }).format(order.totalAmount / 100))}</p>`;
        await productsLoadingPromise;
        productsLoaded = false;
        await loadProducts();
        return;
      }

      if (order.status === "cancelled" || order.status === "failed") {
        orderStatus.textContent = order.status === "cancelled" ? "Payment cancelled." : "Payment failed.";
        if (accountId && accountId === order.accountId && accountId === currentUser?.id) {
          await updateCartStorage(accountId, cart => finishCartCheckout(cart, order)).catch(() => {});
        }
        await productsLoadingPromise;
        productsLoaded = false;
        await loadProducts();
        return;
      }
      if (!orderConfirmation.open || attempt === 7) break;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }

    orderStatus.textContent = "Your order is still processing. Check again in a moment.";
  } catch {
    orderStatus.textContent = "We couldn’t check your order. Please try again.";
  }
  retryOrderStatus.hidden = false;
}

retryOrderStatus.addEventListener("click", confirmOrderReturn);
orderSignIn.addEventListener("click", () => {
  resumeOrderAfterSignIn = true;
  orderConfirmation.close();
  openUserAuth("login");
});
document.getElementById("close-order-confirmation").addEventListener("click", () => orderConfirmation.close());
confirmOrderReturn();
