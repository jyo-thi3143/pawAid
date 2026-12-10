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
let currentVets = [];
let currentPage = 1;
let dialogOpener = null;
let currentUser = null;
let currentCoordinates = null;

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

function setPublicUser(user) {
  currentUser = user;
  const isLoggedIn = Boolean(user && user.role === "user");
  publicAuthActions.hidden = isLoggedIn;
  publicUserProfile.hidden = !isLoggedIn;
  publicUsername.textContent = isLoggedIn ? String(user.username) : "";
  publicUserDropdown.hidden = true;
  publicUserButton.setAttribute("aria-expanded", "false");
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
  try {
    const response = await fetch("/api/auth/me", { credentials: "same-origin" });
    if (response.ok) {
      const user = await response.json();
      setPublicUser(user);
      setGuestChoiceMade();
      return;
    }
  } catch (error) {
    // A failed session check leaves the public directory in guest mode.
  }

  setPublicUser(null);
  if (!hasGuestChoiceBeenMade()) openUserAuth("welcome");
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

    setPublicUser(result);
    setGuestChoiceMade();
    form.reset();
    if (userAuthDialog.open) userAuthDialog.close();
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

    setGuestChoiceMade();
    setPublicUser(null);
  } catch (error) {
    window.alert("Unable to log out right now. Please try again.");
  } finally {
    button.disabled = false;
  }
});

setPublicUser(null);
loadCurrentUser();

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
const pageSections = document.querySelectorAll(".page-section");

// Show the selected page section
function showPage(pageId) {
  pageSections.forEach(section => {
    section.classList.toggle(
      "active-section",
      section.id === pageId
    );
  });
}

// Handle navigation clicks
navLinks.forEach(link => {
  link.addEventListener("click", (event) => {
    event.preventDefault();

    const pageId = link.getAttribute("href").substring(1);

    // Show the selected page
    showPage(pageId);

    // Tell assistive technology which page is currently active
    navLinks.forEach(navLink => {
      navLink.removeAttribute("aria-current");
    });

    link.setAttribute("aria-current", "page");
  });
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
