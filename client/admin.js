// ========================================
// ADMIN PAGE ELEMENTS
// ========================================

const pendingContainer = document.getElementById("pending-container");
const approvedContainer = document.getElementById("approved-container");
const binContainer = document.getElementById("bin-container");

const loginForm = document.getElementById("login-form");
const loginMessage = document.getElementById("login-message");

const loginSection = document.getElementById("login-section");
const adminDashboard = document.getElementById("admin-dashboard");

const profileMenu = document.getElementById("profile-menu");
const profileButton = document.getElementById("profile-button");
const profileDropdown = document.getElementById("profile-dropdown");
const logoutButton = document.getElementById("logout-button");

const profileUsername = document.getElementById("profile-username");

const adminNavLinks = document.querySelectorAll(".admin-nav-link");
const adminPages = document.querySelectorAll(".admin-page");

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
  free: "Free",
  low_cost: "Low-cost",
  sliding_scale: "Sliding scale",
  income_qualified: "Income-qualified",
  discounted: "Discounted",
  financial_assistance: "Financial assistance",
  unknown: "Unknown"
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

function adminSourceLink(url) {
  try {
    if (typeof url !== "string" || !url.trim()) return "";
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) return "";
    return `<a href="${escapeHtml(parsed.href)}" target="_blank" rel="noopener noreferrer">Source</a>`;
  } catch {
    return "";
  }
}

function adminWebsiteLink(url) {
  const safeUrl = adminSafeHttpUrl(url);
  return safeUrl ? `<p><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">Website</a></p>` : "";
}

function adminSafeHttpUrl(value) {
  try {
    if (typeof value !== "string" || !value.trim()) return "";
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) && parsed.hostname ? parsed.href : "";
  } catch {
    return "";
  }
}

function adminHtmlJsArg(value) {
  return escapeHtml(JSON.stringify(String(value ?? "")));
}

function adminResourceDetails(vet) {
  const type = RESOURCE_TYPE_LABELS[vet.resourceType] || "Unclassified";
  const costTypes = Array.isArray(vet.costType) && vet.costType.length
    ? vet.costType.map(value => COST_TYPE_LABELS[value] || value).join(", ")
    : "Unknown";
  const verifiedDate = vet.verifiedAt
    ? String(vet.verifiedAt).slice(0, 10)
    : "Not recorded";
  const status = vet.verificationStatus || "unverified";
  const sources = (Array.isArray(vet.sourceUrls) ? vet.sourceUrls : [])
    .map(adminSourceLink)
    .filter(Boolean)
    .join(" · ") || "No source recorded";

  return `
    <div class="admin-resource-details">
      <p><strong>Resource:</strong> ${escapeHtml(type)} (${escapeHtml(vet.locationType || "fixed")})</p>
      <p><strong>Cost:</strong> ${escapeHtml(costTypes)}</p>
      ${vet.eligibility ? `<p><strong>Eligibility:</strong> ${escapeHtml(vet.eligibility)}</p>` : ""}
      <p><strong>Verification:</strong> ${escapeHtml(status)} · ${escapeHtml(verifiedDate)}</p>
      <p><strong>Sources:</strong> ${sources}</p>
    </div>
  `;
}

function adminLocationLine(vet) {
  const place = [vet.city, vet.state, vet.zip].filter(Boolean).join(" ");
  const location = [vet.address, place].filter(Boolean).map(escapeHtml).join(", ");
  return location ? `<p>📍 ${location}</p>` : "";
}


// ========================================
// HELPER: GET ADMIN TOKEN
// ========================================

function getAdminToken() {
  return localStorage.getItem("adminToken");
}


// ========================================
// HELPER: ADMIN REQUEST HEADERS
// ========================================

function getAdminHeaders() {
  const token = getAdminToken();

  return {
    "Authorization": `Bearer ${token}`
  };
}


// ========================================
// LOGIN
// ========================================

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const username = document.getElementById("username").value.trim();
  const password = document.getElementById("password").value;

  try {
    const response = await fetch("/api/admin/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        username,
        password
      })
    });

    const data = await response.json();

    if (!response.ok) {
      loginMessage.textContent = data.message || "Login failed.";
      return;
    }

    // Save authentication token
    localStorage.setItem("adminToken", data.token);

    // Show dashboard
    loginSection.style.display = "none";
    adminDashboard.style.display = "block";

    // Show profile menu
    profileMenu.style.display = "block";
    profileUsername.textContent = username;

    // Clear login message/form
    loginMessage.textContent = "";
    loginForm.reset();

    // Start on Home
    showAdminPage("admin-home");

    // Load admin data
    fetchPendingVets();
    fetchApprovedVets();
    fetchDeletedVets();

  } catch (error) {
    console.error(error);
    loginMessage.textContent = "Unable to connect to the server.";
  }
});


// ========================================
// ADMIN NAVIGATION
// ========================================

adminNavLinks.forEach((link) => {
  link.addEventListener("click", () => {
    const pageId = link.getAttribute("data-page");

    showAdminPage(pageId);
    if(pageId == "bin-page"){
      fetchDeletedVets();

    }
  });
});


function showAdminPage(pageId) {
  adminPages.forEach((page) => {
    page.classList.remove("active-admin-page");
  });

  adminNavLinks.forEach((navLink) => {
    navLink.classList.remove("active");
  });

  const selectedPage = document.getElementById(pageId);
  const selectedNavLink = document.querySelector(
    `.admin-nav-link[data-page="${pageId}"]`
  );

  if (selectedPage) {
    selectedPage.classList.add("active-admin-page");
  }

  if (selectedNavLink) {
    selectedNavLink.classList.add("active");
  }
}


// ========================================
// PROFILE MENU
// ========================================

profileButton.addEventListener("click", () => {
  profileDropdown.classList.toggle("show");
});


// ========================================
// LOG OUT
// ========================================

logoutButton.addEventListener("click", () => {
  localStorage.removeItem("adminToken");

  profileDropdown.classList.remove("show");

  profileMenu.style.display = "none";

  adminDashboard.style.display = "none";
  loginSection.style.display = "block";

  loginForm.reset();
  loginMessage.textContent = "";
});


// ========================================
// PENDING LISTINGS
// ========================================

async function fetchPendingVets() {
  try {
    const token = getAdminToken();

    const response = await fetch("/api/vets/pending", {
      headers: {
        "Authorization": `Bearer ${token}`
      }
    });

    if (!response.ok) {
      throw new Error("Failed to load pending listings");
    }

    const vets = await response.json();

    displayPendingVets(vets);

  } catch (error) {
    console.error(error);

    pendingContainer.innerHTML = `
      <p>❌ Error loading pending listings.</p>
    `;
  }
}


// ========================================
// DISPLAY PENDING LISTINGS
// ========================================

function displayPendingVets(vets) {

  if (vets.length === 0) {
    pendingContainer.innerHTML = `
      <p>🎉 No pending listings!</p>
    `;

    return;
  }

  const html = vets.map((vet) => `
    <div class="vet-card">

      <h3>${escapeHtml(vet.name)}</h3>

      ${adminLocationLine(vet)}

      ${vet.phone ? `<p>📞 ${escapeHtml(vet.phone)}</p>` : ""}

      ${adminResourceDetails(vet)}

      <p>
        Services:
        ${(vet.services || []).map(service => escapeHtml(SERVICE_LABELS[service] || service)).join(", ")}
      </p>

      ${
        vet.notes
          ? `<p>📝 ${escapeHtml(vet.notes)}</p>`
          : ""
      }

     <div class="admin-actions">

      <button onclick="approveVet(${adminHtmlJsArg(vet._id)})">
        ✅ Approve
      </button>

      <button onclick="deleteVet(${adminHtmlJsArg(vet._id)})">
        🗑️ Delete
      </button>
     </div>

    </div>

  `).join("");

  pendingContainer.innerHTML = html;
}


// ========================================
// APPROVE LISTING
// ========================================

async function approveVet(id) {

  try {
    const token = getAdminToken();

    const response = await fetch(`/api/vets/${id}/approve`, {
      method: "PUT",
      headers: {
        "Authorization": `Bearer ${token}`
      }
    });

    if (!response.ok) {
      throw new Error("Failed to approve listing");
    }

    alert("Vet listing approved!");

    fetchPendingVets();
    fetchApprovedVets();

  } catch (error) {
    console.error(error);
    alert("❌ Could not approve listing.");
  }
}


// ========================================
// DELETE PENDING LISTING
// ========================================

async function deleteVet(id) {

  const confirmed = confirm(
    "Are you sure you want to delete this listing?"
  );

  if (!confirmed) {
    return;
  }

  try {
    const token = getAdminToken();

    const response = await fetch(`/api/vets/${id}`, {
      method: "DELETE",
      headers: {
        "Authorization": `Bearer ${token}`
      }
    });

    if (!response.ok) {
      throw new Error("Failed to delete listing");
    }

    alert("Vet listing deleted!");

    fetchPendingVets();

  } catch (error) {
    console.error(error);
    alert("❌ Could not delete listing.");
  }
}


// ========================================
// APPROVED LISTINGS
// ========================================

async function fetchApprovedVets() {

  try {
    const token = getAdminToken();

    const response = await fetch("/api/vets/approved", {
      headers: {
        "Authorization": `Bearer ${token}`
      }
    });

    if (!response.ok) {
      throw new Error("Failed to load approved listings");
    }

    const vets = await response.json();

    displayApprovedVets(vets);

  } catch (error) {
    console.error(error);

    approvedContainer.innerHTML = `
      <p>❌ Error loading approved listings.</p>
    `;
  }
}
// ========================================
// SOFT DELETE LISTINGS
// ========================================

async function fetchDeletedVets() {
try{
  const response = await fetch ("/api/vets/bin",{
    headers: getAdminHeaders()
  });
  if(!response.ok){
    throw new Error("Failed to fetch deleted listings ");
  }
  const vets = await response.json();

  displayDeletedVets(vets);
}catch(error){
  console.error("Error fetching deleted listings:", error);
  binContainer.innerHTML = "<p>Unable to load deleted listings</p>";
}

}

// ========================================
// DISPLAY DELETED LISTINGS
// ========================================
function displayDeletedVets(vets) {
  if (vets.length === 0) {
    binContainer.innerHTML = "<p>The Bin is empty.</p>";
    return;
  }

  binContainer.innerHTML = vets.map(vet => `
    <div class="vet-card">
      <h3>${escapeHtml(vet.name)}</h3>
      ${adminLocationLine(vet)}
      ${vet.phone ? `<p>${escapeHtml(vet.phone)}</p>` : ""}
      ${adminWebsiteLink(vet.website)}
      ${adminResourceDetails(vet)}
      <p><strong>Deleted listing</strong></p>
    <div class="bin-actions">
      <button onclick = "restoreVet(${adminHtmlJsArg(vet._id)})">
       ♻️ Restore
      </button>

      <button onclick="permanentlyDeleteVet(${adminHtmlJsArg(vet._id)})">
       🗑️ Permanently Delete
      </button>
    </div>

    </div>

  `).join("");
}
async function restoreVet(id) {
  try {
    const response = await fetch(`/api/vets/${id}/restore`, {
      method: "PUT",
      headers: getAdminHeaders()
    });

    if (!response.ok) {
      throw new Error("Failed to restore listing");
    }

    await response.json();

    fetchDeletedVets();
    fetchPendingVets();
    fetchApprovedVets();

  } catch (error) {
    console.error("Error restoring listing:", error);
    alert("Unable to restore listing.");
  }
}

async function permanentlyDeleteVet(id) {
  const confirmed = window.confirm(
    "Permanently delete this listing? This action cannot be undone."
  );

  if (!confirmed) return;

  try {
    const response = await fetch(`/api/vets/${id}/permanent`, {
      method: "DELETE",
      headers: getAdminHeaders()
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.message || "Failed to permanently delete listing");
    }

    await fetchDeletedVets();
  } catch (error) {
    console.error("Error permanently deleting listing:", error);
    alert(error.message || "Unable to permanently delete listing.");
  }
}

// ========================================
// DISPLAY APPROVED LISTINGS
// ========================================

function displayApprovedVets(vets) {

  if (vets.length === 0) {

    approvedContainer.innerHTML = `
      <p>There are no approved listings yet.</p>
    `;

    return;
  }

  const html = vets.map((vet) => `
    <div class="vet-card">

      <h3>${escapeHtml(vet.name)}</h3>

      ${adminLocationLine(vet)}

      ${vet.phone ? `<p>📞 ${escapeHtml(vet.phone)}</p>` : ""}

      ${
        vet.website
          ? `<p>🌐 ${escapeHtml(vet.website)}</p>`
          : ""
      }

      <p>
        Services:
        ${(vet.services || []).map(service => escapeHtml(SERVICE_LABELS[service] || service)).join(", ")}
      </p>

      ${adminResourceDetails(vet)}

      ${
        vet.notes
          ? `<p>📝 ${escapeHtml(vet.notes)}</p>`
          : ""
      }
     <div class="admin-actions">


      <button onclick="editVet(${adminHtmlJsArg(vet._id)})">
        ✏️ Edit
      </button>

      <button onclick="deleteApprovedVet(${adminHtmlJsArg(vet._id)})">
        🗑️ Delete
      </button>
     </div>

    </div>
  `).join("");

  approvedContainer.innerHTML = html;
}


// ========================================
// EDIT APPROVED LISTING
// ========================================

async function editVet(id) {

  try {

    // This GET route is public, so authentication
    // is not required here.
    const response = await fetch(`/api/vets/${id}`);

    if (!response.ok) {
      throw new Error("Failed to load vet listing");
    }

    const vet = await response.json();

    approvedContainer.innerHTML = `
      <div class="edit-form">

        <h3>✏️ Edit Veterinary Listing</h3>

        <label for="edit-organization-id">Organization ID:</label>
        <input type="text" id="edit-organization-id" value="${escapeHtml(vet.organizationId || "")}">

        <label for="edit-name">Clinic Name:</label>
        <input
          type="text"
          id="edit-name"
          value="${escapeHtml(vet.name)}"
        >

        <label for="edit-address">Address:</label>
        <input
          type="text"
          id="edit-address"
          value="${escapeHtml(vet.address)}"
        >

        <label for="edit-city">City:</label>
        <input
          type="text"
          id="edit-city"
          value="${escapeHtml(vet.city)}"
        >

        <label for="edit-state">State:</label>
        <input
          type="text"
          id="edit-state"
          value="${escapeHtml(vet.state)}"
          maxlength="2"
        >

        <label for="edit-zip">ZIP:</label>
        <input
          type="text"
          id="edit-zip"
          value="${escapeHtml(vet.zip)}"
        >

        <label for="edit-phone">Phone:</label>
        <input
          type="text"
          id="edit-phone"
          value="${escapeHtml(vet.phone)}"
        >

        <label for="edit-website">Website:</label>
        <input
          type="text"
          id="edit-website"
          value="${escapeHtml(vet.website || "")}"
        >

        <label for="edit-resource-type">Resource type:</label>
        <select id="edit-resource-type">
          <option value="" ${vet.resourceType ? "" : "selected"}>Unclassified</option>
          ${Object.entries(RESOURCE_TYPE_LABELS).map(([value, label]) => `
            <option value="${value}" ${vet.resourceType === value ? "selected" : ""}>${label}</option>
          `).join("")}
        </select>

        <label for="edit-location-type">Location type:</label>
        <select id="edit-location-type">
          ${["fixed", "mobile", "event", "service_area"].map(value => `
            <option value="${value}" ${(vet.locationType || "fixed") === value ? "selected" : ""}>${value.replace("_", " ")}</option>
          `).join("")}
        </select>

        <fieldset>
          <legend>Cost type:</legend>
          <div class="checkbox-group">
            ${Object.entries(COST_TYPE_LABELS).map(([value, label]) => `
              <label><input type="checkbox" name="edit-cost-type" value="${value}" ${(vet.costType || ["unknown"]).includes(value) ? "checked" : ""}> ${label}</label>
            `).join("")}
          </div>
        </fieldset>

        <label for="edit-eligibility">Eligibility:</label>
        <textarea id="edit-eligibility">${escapeHtml(vet.eligibility || "")}</textarea>

        <label for="edit-verification-status">Verification status:</label>
        <select id="edit-verification-status">
          ${["verified", "needs_verification", "unverified"].map(value => `
            <option value="${value}" ${(vet.verificationStatus || "unverified") === value ? "selected" : ""}>${value.replaceAll("_", " ")}</option>
          `).join("")}
        </select>

        <label for="edit-verified-at">Verified date:</label>
        <input type="date" id="edit-verified-at" value="${vet.verifiedAt ? escapeHtml(String(vet.verifiedAt).slice(0, 10)) : ""}">

        <label for="edit-source-urls">Source URLs (one per line):</label>
        <textarea id="edit-source-urls">${escapeHtml((vet.sourceUrls || []).join("\n"))}</textarea>

        <fieldset>

          <legend>Services:</legend>

          <div class="checkbox-group">

            <label>
              <input
                type="checkbox"
                name="edit-service"
                value="vaccines"
                ${(vet.services || []).includes("vaccines") ? "checked" : ""}
              >
              Vaccines
            </label>

            <label>
              <input
                type="checkbox"
                name="edit-service"
                value="spay"
                ${(vet.services || []).includes("spay") ? "checked" : ""}
              >
              Spay
            </label>

            <label>
              <input
                type="checkbox"
                name="edit-service"
                value="neuter"
                ${(vet.services || []).includes("neuter") ? "checked" : ""}
              >
              Neuter
            </label>

            <label>
              <input
                type="checkbox"
                name="edit-service"
                value="checkup"
                ${(vet.services || []).includes("checkup") ? "checked" : ""}
              >
              Checkup
            </label>

            <label>
              <input
                type="checkbox"
                name="edit-service"
                value="dental"
                ${(vet.services || []).includes("dental") ? "checked" : ""}
              >
              Dental
            </label>

            <label>
              <input
                type="checkbox"
                name="edit-service"
                value="emergency"
                ${(vet.services || []).includes("emergency") ? "checked" : ""}
              >
              Emergency
            </label>

            <label><input type="checkbox" name="edit-service" value="microchip" ${(vet.services || []).includes("microchip") ? "checked" : ""}> Microchip</label>
            <label><input type="checkbox" name="edit-service" value="diagnostics" ${(vet.services || []).includes("diagnostics") ? "checked" : ""}> Diagnostics</label>
            <label><input type="checkbox" name="edit-service" value="medication" ${(vet.services || []).includes("medication") ? "checked" : ""}> Medication</label>

          </div>

        </fieldset>

        <label>
          <input
            type="checkbox"
            id="edit-isFree"
            ${vet.isFree ? "checked" : ""}
          >
          Free service
        </label>

        <label for="edit-notes">Notes:</label>

        <textarea id="edit-notes">${escapeHtml(vet.notes || "")}</textarea>

        <br>

        <button onclick="saveVetChanges(${adminHtmlJsArg(vet._id)})">
          💾 Save Changes
        </button>

        <button onclick="fetchApprovedVets()">
          Cancel
        </button>

      </div>
    `;

  } catch (error) {
    console.error(error);
    alert("❌ Could not load listing for editing.");
  }
}


// ========================================
// SAVE VET CHANGES
// ========================================

async function saveVetChanges(id) {

  try {

    const checkedServices = document.querySelectorAll(
      '.edit-form input[name="edit-service"]:checked'
    );

    const services = Array.from(checkedServices).map(
      checkbox => checkbox.value
    );

    const costType = Array.from(document.querySelectorAll(
      '.edit-form input[name="edit-cost-type"]:checked'
    )).map(input => input.value);

    const updatedVet = {
      name: document.getElementById("edit-name").value.trim(),
      address: document.getElementById("edit-address").value.trim(),
      city: document.getElementById("edit-city").value.trim(),
      state: document.getElementById("edit-state").value.trim(),
      zip: document.getElementById("edit-zip").value.trim(),
      phone: document.getElementById("edit-phone").value.trim(),
      website: document.getElementById("edit-website").value.trim(),
      organizationId: document.getElementById("edit-organization-id").value.trim(),
      resourceType: document.getElementById("edit-resource-type").value || null,
      locationType: document.getElementById("edit-location-type").value,
      services: services,
      costType: costType.length ? costType : ["unknown"],
      eligibility: document.getElementById("edit-eligibility").value.trim(),
      verificationStatus: document.getElementById("edit-verification-status").value,
      verifiedAt: document.getElementById("edit-verified-at").value || null,
      sourceUrls: document.getElementById("edit-source-urls").value
        .split("\n").map(url => url.trim()).filter(Boolean),
      isFree: document.getElementById("edit-isFree").checked,
      notes: document.getElementById("edit-notes").value.trim()
    };

    const token = getAdminToken();

    const response = await fetch(`/api/vets/${id}`, {
      method: "PUT",

      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`
      },

      body: JSON.stringify(updatedVet)
    });

    if (!response.ok) {

      const error = await response.json().catch(() => ({}));
      const detail = typeof error.error === "string"
        ? error.error
        : error.error?.message;

      throw new Error(detail || error.message || "Failed to update listing");
    }

    alert("✅ Vet listing updated successfully!");

    fetchApprovedVets();

  } catch (error) {

    console.error(error);

    alert(
      "❌ Could not update listing: " + error.message
    );
  }
}


// ========================================
// DELETE APPROVED LISTING
// ========================================

async function deleteApprovedVet(id) {

  const confirmed = confirm(
    "Are you sure you want to delete this approved listing?"
  );

  if (!confirmed) {
    return;
  }

  try {

    const token = getAdminToken();

    const response = await fetch(`/api/vets/${id}`, {
      method: "DELETE",

      headers: {
        "Authorization": `Bearer ${token}`
      }
    });

    if (!response.ok) {
      throw new Error("Failed to delete listing");
    }

    alert("🗑️ Approved listing deleted!");

    fetchApprovedVets();

  } catch (error) {

    console.error(error);

    alert("❌ Could not delete approved listing.");
  }
}


// ========================================
// ESCAPE HTML
// ========================================

function escapeHtml(value) {

  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
