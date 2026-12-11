const mongoose = require("mongoose");

const PRODUCT_CATEGORIES = [
  "Cat Food",
  "Dog Food",
  "Cat Treat",
  "Dog Treats",
  "Cat Supplement",
  "Dog Supplement",
  "Pet Supplement",
  "Cat Litter",
  "Dog Poop Bags"
];

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname);
  } catch {
    return false;
  }
}

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 200 },
    normalizedName: { type: String, required: true, unique: true, select: false },
    category: { type: String, required: true, enum: PRODUCT_CATEGORIES },
    price: { type: Number, required: true, min: 0 },
    imageUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
      validate: { validator: isHttpUrl, message: "Product image URL must use HTTP or HTTPS" }
    },
    description: { type: String, default: null, maxlength: 1000 },
    // null means inventory is unknown; it must not be presented as in stock.
    stock: { type: Number, default: null, min: 0 },
    reservedStock: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
);

productSchema.index({ isActive: 1, category: 1, name: 1 });

module.exports = mongoose.model("Product", productSchema);
module.exports.PRODUCT_CATEGORIES = PRODUCT_CATEGORIES;
