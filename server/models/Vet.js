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

const vetSchema = new mongoose.Schema(
  {
    name:      { type: String, required: true, trim: true },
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
      default: null
    },
    city: {
      type: String,
      trim: true,
      required: function () { return this.locationType === "fixed"; },
      default: null
    },
    state: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 2,
      required: function () { return this.locationType === "fixed"; },
      default: null
    },
    zip: {
      type: String,
      trim: true,
      required: function () { return this.locationType === "fixed"; },
      default: null
    },
    phone:     { type: String, trim: true, default: null },
    website:   { type: String, trim: true, default: "" },
    services:  { type: [String], enum: SERVICE_TYPES, required: true },
    costType:  { type: [{ type: String, enum: COST_TYPES }], default: ["unknown"] },
    eligibility: { type: String, trim: true, default: "" },
    sourceUrls: { type: [{ type: String, trim: true }], default: [] },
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
