const mongoose = require("mongoose");

const SERVICE_TYPES = [
  "vaccines",
  "spay",
  "neuter",
  "checkup",
  "dental",
  "emergency",
  "microchip",
  "diagnostics",
  "medication"
];

const RESOURCE_TYPES = [
  "FULL_SERVICE_CLINIC",
  "LOW_COST_CLINIC",
  "VACCINE_CLINIC",
  "SPAY_NEUTER_PROGRAM",
  "MOBILE_CLINIC",
  "COMMUNITY_VET_PROGRAM",
  "FINANCIAL_ASSISTANCE",
  "OTHER_ANIMAL_WELFARE_VET_RESOURCE"
];

const LOCATION_TYPES = ["fixed", "mobile", "event", "service_area"];
const COST_TYPES = [
  "free",
  "low_cost",
  "sliding_scale",
  "income_qualified",
  "discounted",
  "financial_assistance",
  "unknown"
];

function isHttpUrl(value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname);
  } catch {
    return false;
  }
}

const vetSchema = new mongoose.Schema(
  {
    name:      { type: String, required: true, trim: true, maxlength: 200 },
    organizationId: { type: String, trim: true, default: "" },
    resourceType: {
      type: String,
      enum: RESOURCE_TYPES,
      default: null
    },
    locationType: {
      type: String,
      enum: LOCATION_TYPES,
      default: "fixed"
    },
    address: {
      type: String,
      trim: true,
      required: function () { return this.locationType === "fixed"; },
      default: null,
      maxlength: 300
    },
    city: {
      type: String,
      trim: true,
      required: function () { return this.locationType === "fixed"; },
      default: null,
      maxlength: 100
    },
    state: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 2,
      match: /^(?:[A-Z]{2})?$/,
      required: function () { return this.locationType === "fixed"; },
      default: null
    },
    zip: {
      type: String,
      trim: true,
      required: function () { return this.locationType === "fixed"; },
      default: null,
      match: /^(?:\d{5}(?:-\d{4})?)?$/
    },
    phone:     { type: String, trim: true, default: null, maxlength: 40, match: /^[+\d().\-\s]*$/ },
    website:   { type: String, trim: true, default: "", maxlength: 2048, validate: { validator: isHttpUrl, message: "Website must be an HTTP or HTTPS URL" } },
    services:  { type: [String], enum: SERVICE_TYPES, required: true },
    costType:  { type: [{ type: String, enum: COST_TYPES }], default: ["unknown"] },
    eligibility: { type: String, trim: true, default: "", maxlength: 1000 },
    sourceUrls: { type: [{ type: String, trim: true, maxlength: 2048, validate: { validator: isHttpUrl, message: "Source URLs must use HTTP or HTTPS" } }], default: [] },
    verifiedAt: { type: Date, default: null },
    verificationStatus: {
      type: String,
      enum: ["verified", "needs_verification", "unverified"],
      default: "unverified"
    },
    nextReviewAt: { type: Date, default: null },
    lastContactedAt: { type: Date, default: null },
    isFree:    { type: Boolean, default: false },
    notes:     { type: String, trim: true, default: "", maxlength: 500 },
    location:  { type: {type: String, enum: ["Point"]},coordinates: {type: [Number]}},
    isApproved:{ type: Boolean, default: false },
    isDeleted: { type: Boolean, default: false},
    confirmations: {type: Number, default: 0},
  },
  { timestamps: true }
);
vetSchema.index({ location: "2dsphere" });
module.exports = mongoose.model("Vet", vetSchema);
