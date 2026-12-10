const mongoose = require("mongoose");
const Product = require("./models/Product");
const catalog = require("./data/petProducts.json");

function normalizeProductName(name) {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

async function seedProducts() {
  if (catalog.length !== 37) throw new Error("Pet Essentials catalog must contain exactly 37 products");

  const normalizedNames = catalog.map(product => normalizeProductName(product.name));
  if (new Set(normalizedNames).size !== catalog.length) {
    throw new Error("Pet Essentials catalog contains duplicate normalized product names");
  }

  for (const product of catalog) {
    const normalizedName = normalizeProductName(product.name);
    await Product.updateOne(
      { normalizedName },
      {
        $setOnInsert: {
          name: product.name,
          normalizedName,
          category: product.category,
          price: product.price,
          imageUrl: product.imageUrl,
          description: null,
          stock: product.stock,
          isActive: true
        }
      },
      { upsert: true, runValidators: true }
    );

    // Initialize existing catalog records once while preserving later admin stock edits.
    await Product.updateOne(
      { normalizedName, stock: null },
      { $set: { stock: product.stock } },
      { runValidators: true }
    );
  }

  const importedCount = await Product.countDocuments({ normalizedName: { $in: normalizedNames } });
  if (importedCount !== catalog.length) {
    throw new Error(`Expected 37 Pet Essentials products after import; found ${importedCount}`);
  }

  return { importedCount };
}

if (require.main === module) {
  (async () => {
    try {
      require("dotenv").config({ path: require("path").join(__dirname, "../.env"), quiet: true });
      if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not configured");
      await mongoose.connect(process.env.MONGO_URI);
      const { importedCount } = await seedProducts();
      console.log(`Pet Essentials import verified: ${importedCount} products.`);
    } catch {
      console.error("Pet Essentials import failed. No connection details were printed.");
      process.exitCode = 1;
    } finally {
      await mongoose.disconnect();
    }
  })();
}

module.exports = { normalizeProductName, seedProducts };
