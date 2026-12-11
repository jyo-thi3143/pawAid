const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const Vet = require("../models/Vet");
const CommunityReport = require("../models/CommunityReport");
const { requireAdmin } = require("../admin");
const rateLimit = require("../middleware/authRateLimit");
const { logServerFailure } = require("../utils/serverDiagnostics");

const publicWriteLimit = (scope, count) => rateLimit(scope, count, "This action is temporarily unavailable.");
const isBodyObject = value => value && typeof value === "object" && !Array.isArray(value);

router.param("id", (req, res, next, id) => mongoose.isObjectIdOrHexString(id)
  ? next() : res.status(400).json({ message: "Invalid listing ID" }));

function listingFailure(res, error) {
  if (error.name === "ValidationError" || error.name === "CastError") {
    return res.status(400).json({ message: "Invalid listing data." });
  }
  logServerFailure("vet_request_failed", error, {});
  return res.status(500).json({ message: "Unable to complete the listing request." });
}

const PUBLIC_LISTING = { isApproved: true, isDeleted: { $ne: true } };

const EDITABLE_FIELDS = [
  "name", "organizationId", "resourceType", "locationType", "address", "city",
  "state", "zip", "phone", "website", "services", "costType", "eligibility",
  "sourceUrls", "verifiedAt", "verificationStatus", "nextReviewAt",
  "lastContactedAt", "isFree", "notes"
];
const METERS_PER_MILE = 1609.344;
const DEFAULT_RADIUS_MILES = 5;
const MAX_RADIUS_MILES = 100;
const GEO_NUMBER_PATTERN = /^-?(?:\d+\.?\d*|\.\d+)$/;

function parseGeoNumber(value) {
  if (typeof value !== "string" || value.length > 32 || !GEO_NUMBER_PATTERN.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function validateVetInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "Listing data must be an object";
  if (typeof input.name !== "string" || !input.name.trim()) return "Name is required";
  if (!Array.isArray(input.services) || input.services.length === 0) return "Select at least one valid service";
  for (const field of ["services", "costType", "sourceUrls"]) {
    if (input[field] !== undefined && !Array.isArray(input[field])) return `${field} must be an array`;
  }
  if (input.services.some(value => typeof value !== "string")) return "Services must contain strings";
  if (input.costType?.some(value => typeof value !== "string")) return "Cost types must contain strings";
  if (input.sourceUrls?.some(value => typeof value !== "string")) return "Source URLs must contain strings";
  if (input.website !== undefined && typeof input.website !== "string") return "Website must be a string";
  if (input.phone !== undefined && input.phone !== null && typeof input.phone !== "string") return "Phone must be a string";
  if (input.locationType && !["fixed", "mobile", "event", "service_area"].includes(input.locationType)) return "Invalid location type";
  if ((input.locationType || "fixed") === "fixed") {
    for (const field of ["address", "city", "state", "zip"]) {
      if (typeof input[field] !== "string" || !input[field].trim()) return `${field} is required for fixed locations`;
    }
  }
  if (input.state && !/^[A-Za-z]{2}$/.test(input.state)) return "State must be a two-letter code";
  if (input.zip && !/^\d{5}(?:-\d{4})?$/.test(input.zip)) return "ZIP must be 5 digits or ZIP+4";
  return null;
}

function pickFields(input, fields) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(input, field)).map(field => [field, input[field]]));
}
// ============================================================
// GET /api/vets
// Get approved vet listings
// Optional filters: zip and service
// ============================================================
router.get("/", async (req, res) => {
  try {
    const { zip, service } = req.query;

    if (zip !== undefined && (typeof zip !== "string" || !/^\d{5}(?:-\d{4})?$/.test(zip))) return res.status(400).json({ message: "Invalid ZIP code" });
    if (service !== undefined && !Vet.schema.path("services").embeddedSchemaType.enumValues.includes(service)) {
      return res.status(400).json({ message: "Invalid service" });
    }

    const geoParams = ["lat", "lng", "radiusMiles"];
    const hasGeoSearch = geoParams.some(param => Object.hasOwn(req.query, param));
    let latitude;
    let longitude;
    let radiusMiles = DEFAULT_RADIUS_MILES;

    if (hasGeoSearch) {
      if (!Object.hasOwn(req.query, "lat") || !Object.hasOwn(req.query, "lng")) {
        return res.status(400).json({ message: "Latitude and longitude are required for distance search" });
      }

      latitude = parseGeoNumber(req.query.lat);
      longitude = parseGeoNumber(req.query.lng);
      if (latitude === null || latitude < -90 || latitude > 90) {
        return res.status(400).json({ message: "Latitude must be between -90 and 90" });
      }
      if (longitude === null || longitude < -180 || longitude > 180) {
        return res.status(400).json({ message: "Longitude must be between -180 and 180" });
      }

      if (Object.hasOwn(req.query, "radiusMiles")) {
        radiusMiles = parseGeoNumber(req.query.radiusMiles);
        if (radiusMiles === null || radiusMiles <= 0 || radiusMiles > MAX_RADIUS_MILES) {
          return res.status(400).json({ message: `Radius must be greater than 0 and no more than ${MAX_RADIUS_MILES} miles` });
        }
      }
    }

    const filter = { ...PUBLIC_LISTING };

    if (zip) filter.zip = zip;
    if (service) filter.services = { $in: [service] };

    if (hasGeoSearch) {
      const vets = await Vet.aggregate([
        {
          $geoNear: {
            near: {
              type: "Point",
              coordinates: [longitude, latitude]
            },
            key: "location",
            distanceField: "distanceMeters",
            maxDistance: radiusMiles * METERS_PER_MILE,
            spherical: true,
            query: filter
          }
        },
        {
          $addFields: {
            distanceMiles: { $divide: ["$distanceMeters", METERS_PER_MILE] }
          }
        },
        { $sort: { distanceMeters: 1 } },
        { $project: { distanceMeters: 0 } }
      ]);
      return res.status(200).json(vets);
    }

    const vets = await Vet.find(filter).sort({ createdAt: -1 });

    res.status(200).json(vets);
  } catch (error) {
    return listingFailure(res, error);
  }
});

// ============================================================
// GET /api/vets/pending
// Get listings waiting for admin approval
// ============================================================
router.get("/pending", requireAdmin, async (req, res) => {
  try {
    const vets = await Vet.find({
       isApproved: false,
       isDeleted: { $ne: true }
      })
      .sort({ createdAt: -1 });

    res.status(200).json(vets);
  } catch (error) {
    return listingFailure(res, error);
  }
});

// ============================================================
// GET /api/vets/approved
// Get all approved listings for the admin portal
// ============================================================
router.get("/approved",requireAdmin, async (req, res) => {
  try {
    const vets = await Vet.find({
      isApproved: true,
      isDeleted: {$ne: true}
    })
      .sort({ createdAt: -1 });

    res.status(200).json(vets);
  } catch (error) {
    return listingFailure(res, error);
  }
});

// ============================================================
// PUT /api/vets/:id/approve
// Approve a pending vet listing
// ============================================================
router.put("/:id/approve", requireAdmin, async (req, res) => {
  try {
    const updatedVet = await Vet.findByIdAndUpdate(
      req.params.id,
      { isApproved: true },
      { returnDocument: "after", runValidators: true }
    );

    if (!updatedVet) {
      return res.status(404).json({
        message: "Vet listing not found"
      });
    }

    res.status(200).json(updatedVet);
  } catch (error) {
    return listingFailure(res, error);
  }
});


// To confirm that a vet listing is still accurate
router.put("/:id/confirm", publicWriteLimit("vet-confirm", 30), async (req, res) => {
  try {
    if (req.body !== undefined && (!isBodyObject(req.body) || Object.keys(req.body).length)) {
      return res.status(400).json({ message: "Confirmation does not accept listing data." });
    }
    const listing = { ...PUBLIC_LISTING, _id: req.params.id };
    const updatedVet = await Vet.findOneAndUpdate(listing, {
      $inc: { confirmations: 1 }
    }, { returnDocument: "after" });

    if (!updatedVet) {
      return res.status(404).json({
        message: "Vet listing not found"
      });
    }

    res.status(200).json(updatedVet);

  } catch (error) {
    return listingFailure(res, error);
  }
});

// Submit a community report for a vet listing
router.post("/:id/report", publicWriteLimit("vet-report", 10), async (req, res) => {
  try {
    if (!isBodyObject(req.body) || Object.keys(req.body).some(field => !["reason", "details"].includes(field))) {
      return res.status(400).json({ message: "Invalid report data." });
    }
    const listing = { ...PUBLIC_LISTING, _id: req.params.id };
    const { reason, details } = req.body;

    if (!CommunityReport.schema.path("reason").enumValues.includes(reason)) {
      return res.status(400).json({ message: "Invalid report reason" });
    }
    if (details !== undefined && (typeof details !== "string" || details.length > 500)) {
      return res.status(400).json({ message: "Report details must be 500 characters or fewer" });
    }

    // Make sure the vet exists
    const vet = await Vet.exists(listing);

    if (!vet) {
      return res.status(404).json({
        message: "Vet listing not found"
      });
    }

    // Create the community report
    const report = await CommunityReport.create({
      vet: req.params.id,
      reason: reason,
      details: details || ""
    });

    res.status(201).json({
      message: "Thank you for helping keep PawAid accurate!",
      report
    });

  } catch (error) {
    return listingFailure(res, error);
  }
});
// ============================================================
// Get deleted listings for the admin Bin
// ============================================================
router.get("/bin", requireAdmin, async (req, res) => {
  try {
    const vets = await Vet.find({ isDeleted: true })
      .sort({ updatedAt: -1 });

    res.status(200).json(vets);
  } catch (error) {
    return listingFailure(res, error);
  }
});

// Permanently delete a listing only while it is in the admin Bin.
router.delete("/:id/permanent", requireAdmin, async (req, res) => {
  try {
    const vet = await Vet.findById(req.params.id);

    if (!vet) {
      return res.status(404).json({
        message: "Vet listing not found"
      });
    }

    if (vet.isDeleted !== true) {
      return res.status(400).json({
        message: "Only listings in the Bin can be permanently deleted"
      });
    }

    const permanentlyDeletedVet = await Vet.findOneAndDelete({
      _id: req.params.id,
      isDeleted: true
    });

    if (!permanentlyDeletedVet) {
      return res.status(400).json({
        message: "Listing is no longer in the Bin"
      });
    }

    return res.status(200).json({
      message: "Listing permanently deleted"
    });
  } catch (error) {
    return listingFailure(res, error);
  }
});

// ============================================================
// GET /api/vets/:id
// Get one vet listing by ID
// ============================================================
router.get("/admin/:id", requireAdmin, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const vet = await Vet.findById(req.params.id);
  if (!vet) return res.status(404).json({ message: "Vet listing not found" });
  return res.json(vet);
});

router.get("/:id", async (req, res) => {
  const vet = await Vet.findOne({ ...PUBLIC_LISTING, _id: req.params.id });
  if (!vet) return res.status(404).json({ message: "Vet listing not found" });
  return res.json(vet);
});

// ============================================================
// POST /api/vets
// Submit a new vet listing
// Checks for duplicate listings first
// ============================================================
router.post("/", publicWriteLimit("vet-submit", 10), async (req, res) => {
  try {
    if (!isBodyObject(req.body)) return res.status(400).json({ message: "Listing data must be an object." });
    const input = pickFields(req.body, ["name", "address", "city", "state", "zip", "phone", "website", "notes", "services", "isFree"]);
    const validationError = validateVetInput({ ...input, locationType: "fixed" });
    if (validationError) return res.status(400).json({ message: validationError });
    if ((input.notes !== undefined && typeof input.notes !== "string") ||
        (input.isFree !== undefined && typeof input.isFree !== "boolean") ||
        input.services.length > Vet.schema.path("services").embeddedSchemaType.enumValues.length) {
      return res.status(400).json({ message: "Invalid listing data." });
    }
    for (const key of ["name", "address", "city", "state", "zip"]) input[key] = input[key].trim();
    input.state = input.state.toUpperCase();
    const { name, address, city, state, zip } = input;

    // Check if this vet listing already exists
    const existingVet = await Vet.findOne({
      name: name,
      address: address,
      city: city,
      state: state,
      zip: zip
    });

    if (existingVet) {
      return res.status(409).json({
        message:
          "A veterinary listing with this name and address already exists."
      });
    }

    // Create the new listing
    // isApproved will be false by default
    const newVet = new Vet({
      ...input,
      isApproved: false,
      isDeleted: false,
      verificationStatus: "unverified",
      verifiedAt: null
    });

    const savedVet = await newVet.save();

    res.status(201).json(savedVet);
  } catch (error) {
    return listingFailure(res, error);
  }
});

// ============================================================
// PUT /api/vets/:id
// Update an existing vet listing
// ============================================================
router.put("/:id",requireAdmin, async (req, res) => {
  try {
    const currentVet = await Vet.findById(req.params.id);
    if (!currentVet) return res.status(404).json({ message: "Vet listing not found" });

    const updates = pickFields(req.body, EDITABLE_FIELDS);
    const validationError = validateVetInput({ ...currentVet.toObject(), ...updates });
    if (validationError) return res.status(400).json({ message: validationError });
    Object.assign(currentVet, updates);
    const updatedVet = await currentVet.save();

    if (!updatedVet) {
      return res.status(404).json({
        message: "Vet listing not found"
      });
    }

    res.status(200).json(updatedVet);
  } catch (error) {
    return listingFailure(res, error);
  }
});

// Restore a deleted listing
router.put("/:id/restore", requireAdmin, async (req, res) => {
  try {
    const restoredVet = await Vet.findByIdAndUpdate(
      req.params.id,
      { isDeleted: false },
      { returnDocument: "after" }
    );

    if (!restoredVet) {
      return res.status(404).json({
        message: "Listing not found"
      });
    }

    res.status(200).json({
      message: "Listing restored successfully"
    });

  } catch (error) {
    return listingFailure(res, error);
  }
});

// ============================================================
// DELETE /api/vets/:id
// Delete a vet listing
// ============================================================
router.delete("/:id",requireAdmin, async (req, res) => {
  try {
    const deletedVet = await Vet.findByIdAndUpdate(
      req.params.id,
      {isDeleted: true},
      { returnDocument: "after" }
    );

    if (!deletedVet) {
      return res.status(404).json({
        message: "Vet listing not found"
      });
    }

    res.status(200).json({
      message: "Listing moved to Bin"
    });
  } catch (error) {
    return listingFailure(res, error);
  }
});

module.exports = router;
