const express = require("express");
const Product = require("../models/Product");
const { PRODUCT_CATEGORIES } = require("../models/Product");

const router = express.Router();

router.get("/", async (req, res) => {
  try {
    const queryKeys = Object.keys(req.query);
    if (queryKeys.some(key => key !== "category")) {
      return res.status(400).json({ message: "Unsupported product query parameter" });
    }

    const filter = { isActive: true };
    if (Object.hasOwn(req.query, "category")) {
      const { category } = req.query;
      if (typeof category !== "string" || !PRODUCT_CATEGORIES.includes(category)) {
        return res.status(400).json({ message: "Invalid product category" });
      }
      filter.category = category;
    }

    const products = await Product.find(filter)
      .select("name category price imageUrl description stock reservedStock isActive createdAt updatedAt")
      .sort({ category: 1, name: 1 })
      .lean();
    return res.status(200).json(products.map(({ reservedStock, ...product }) => ({
      ...product,
      stock: product.stock == null ? null : Math.max(0, product.stock - (reservedStock ?? 0))
    })));
  } catch (error) {
    return res.status(500).json({ message: "Unable to load products right now." });
  }
});

module.exports = router;
