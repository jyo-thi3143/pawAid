// One-time bootstrap. The default path makes read-only requests.
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const dotenv = require("dotenv");
const mongoose = require("mongoose");

const { MongoClient } = mongoose.mongo;
const production = "test";
const development = "pawaid_dev";
const envFile = path.join(__dirname, "../.env");
const readOptions = { maxTimeMS: 15000 };
const maxRecords = 10000;
const catalog = {
  vets: {
    filter: { isApproved: true, isDeleted: { $ne: true } },
    fields: ["_id", "name", "organizationId", "resourceType", "locationType", "address",
      "city", "state", "zip", "phone", "website", "services", "costType", "eligibility",
      "sourceUrls", "verifiedAt", "verificationStatus", "nextReviewAt", "lastContactedAt",
      "isFree", "notes", "location", "isApproved", "isDeleted", "createdAt", "updatedAt"]
  },
  products: {
    filter: {},
    fields: ["_id", "name", "normalizedName", "category", "price", "imageUrl", "description",
      "stock", "isActive", "createdAt", "updatedAt"]
  }
};
const emptyCollections = ["users", "orders", "communityreports", "authratelimits"];
const models = ["Vet", "Product", "User", "Order", "CommunityReport", "AuthRateLimit"];

class GuardError extends Error {}

function scopedClient(uri, expectedName) {
  if (!uri) throw new GuardError(`Missing connection configuration for ${expectedName}.`);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  if (client.db().databaseName !== expectedName) {
    throw new GuardError(`Connection must explicitly select ${expectedName}.`);
  }
  return client;
}

function sameCluster(source, target) {
  const identity = client => [
    client.options.srvHost?.toLowerCase() ?? null,
    client.options.srvHost ? [] : client.options.hosts.map(host => String(host).toLowerCase()).sort()
  ];
  return isDeepStrictEqual(identity(source), identity(target));
}

async function privileges(client) {
  const { authInfo } = await client.db("admin").command({ connectionStatus: 1, showPrivileges: true });
  if (!authInfo?.authenticatedUserPrivileges?.length) {
    throw new GuardError("Could not verify Atlas database privileges.");
  }
  return authInfo.authenticatedUserPrivileges;
}

const clusterReadActions = new Set(["listDatabases"]);

async function assertScopedAccess(client, database, collections) {
  const readActions = new Set([
    "find", "listIndexes", "listCollections", "collStats", "indexStats", "dbStats",
    "changeStream", "dbHash", "killCursors", "listSearchIndexes", "planCacheRead"
  ]);
  const permissions = await privileges(client);
  for (const { resource, actions } of permissions) {
    if (actions.length && actions.every(action => clusterReadActions.has(action))) continue;
    if (resource.anyResource || resource.db !== database ||
        (collections && (!collections.includes(resource.collection) || !actions.every(action => readActions.has(action))))) {
      throw new GuardError(`Credentials must be scoped to ${database}${collections ? " catalog reads" : " only"}.`);
    }
  }
}

function validateAndPrepare(data) {
  const summary = { invalidVetLocations: 0, invalidProductStock: 0, invalidProductPrice: 0,
    missingNormalizedNames: 0, duplicateNormalizedNames: 0 };
  for (const vet of data.vets) {
    const point = vet.location;
    if (point == null || (!point.type && Array.isArray(point.coordinates) && point.coordinates.length === 0)) {
      delete vet.location;
    } else if (point.type !== "Point" || !Array.isArray(point.coordinates) || point.coordinates.length !== 2 ||
        !point.coordinates.every(Number.isFinite) || Math.abs(point.coordinates[0]) > 180 ||
        Math.abs(point.coordinates[1]) > 90) {
      summary.invalidVetLocations++;
    }
    vet.confirmations = 0;
  }

  const names = new Set();
  for (const product of data.products) {
    if (product.stock != null && (!Number.isSafeInteger(product.stock) || product.stock < 0)) {
      summary.invalidProductStock++;
    }
    if (!Number.isFinite(product.price) || product.price < 0) summary.invalidProductPrice++;
    if (typeof product.normalizedName !== "string" || !product.normalizedName.trim()) {
      summary.missingNormalizedNames++;
    } else if (names.has(product.normalizedName)) {
      summary.duplicateNormalizedNames++;
    } else {
      names.add(product.normalizedName);
    }
    product.reservedStock = 0;
  }
  return summary;
}

async function readCatalog(source) {
  const data = {};
  for (const [name, { filter, fields }] of Object.entries(catalog)) {
    const projection = Object.fromEntries(fields.map(field => [field, 1]));
    data[name] = await source.db().collection(name)
      .find(filter, { projection, ...readOptions }).limit(maxRecords + 1).toArray();
    if (data[name].length > maxRecords) throw new GuardError(`${name} exceeded the copy limit.`);
  }
  return data;
}

async function assertEmptyDatabase(db) {
  const names = await db.listCollections({}, { nameOnly: true }).toArray();
  for (const { name, type } of names) {
    if (type !== "collection" || ![...Object.keys(catalog), ...emptyCollections].includes(name) ||
        await db.collection(name).findOne({}, { projection: { _id: 1 }, ...readOptions })) {
      throw new GuardError("Development database contains existing data or unexpected collections. No copy attempted.");
    }
  }
}

async function copyCatalog(target, data) {
  const db = target.db();
  await assertEmptyDatabase(db);
  await target.withSession(session => session.withTransaction(async () => {
    for (const [name, records] of Object.entries(data)) {
      const collection = db.collection(name);
      if (await collection.findOne({}, { session, projection: { _id: 1 }, ...readOptions })) {
        throw new GuardError("Development catalog changed since preflight. No copy applied.");
      }
      if (records.length) await collection.insertMany(records, { session });
    }
  }));
}

async function initializeIndexes(uri) {
  // Only called after checking the effective namespace and scoped credentials.
  await mongoose.connect(uri, { dbName: development, autoCreate: true, autoIndex: true });
  try {
    for (const name of models) await require(`./models/${name}`).init();
  } finally {
    await mongoose.disconnect();
  }
}

async function verifyContents(target, expectedCounts) {
  const db = target.db();
  const counts = {};
  for (const name of [...Object.keys(catalog), ...emptyCollections]) {
    counts[name] = await db.collection(name).countDocuments({}, readOptions);
  }
  if (!counts.vets || !counts.products ||
      emptyCollections.some(name => counts[name] !== 0) ||
      (expectedCounts && Object.keys(expectedCounts).some(name => expectedCounts[name] !== counts[name]))) {
    throw new GuardError("Development counts do not match the bootstrap expectations.");
  }
  if (await db.collection("products").countDocuments({ reservedStock: { $ne: 0 } }, readOptions)) {
    throw new GuardError("Development stock reservations are not all zero.");
  }

  return counts;
}

async function verifyDatabase(target, expectedCounts) {
  const counts = await verifyContents(target, expectedCounts);
  const db = target.db();
  const verifiedIndexes = {};
  for (const name of models) {
    const model = require(`./models/${name}`);
    const collection = model.collection.name;
    const indexes = await db.collection(collection).indexes();
    const optionKeys = ["unique", "sparse", "expireAfterSeconds", "partialFilterExpression"];
    const expected = model.schema.indexes();
    if (!indexes.some(index => index.name === "_id_") || expected.some(([key, options]) =>
      !indexes.some(index => isDeepStrictEqual(Object.entries(index.key), Object.entries(key)) &&
        optionKeys.every(option => isDeepStrictEqual(index[option], options[option]))))) {
      throw new GuardError(`Missing or mismatched required index in ${collection}.`);
    }
    verifiedIndexes[collection] = indexes.map(index => index.name);
  }
  console.log(JSON.stringify({ database: db.databaseName, counts, verifiedIndexes, reservationsZero: true }));
}

async function switchLocal(envText, uri) {
  const line = /^([ \t]*(?:export[ \t]+)?MONGO_URI[ \t]*=)[^\r\n]*/gm;
  if ([...envText.matchAll(line)].length !== 1) {
    throw new GuardError("Expected exactly one local MONGO_URI assignment.");
  }
  if (process.env.MONGO_URI && process.env.MONGO_URI !== uri) {
    throw new GuardError("Remove the exported MONGO_URI override before switching local settings.");
  }
  const updated = envText.replace(line, (_, prefix) => `${prefix}${JSON.stringify(uri)}`);
  if (!isDeepStrictEqual(dotenv.parse(updated), { ...dotenv.parse(envText), MONGO_URI: uri })) {
    throw new GuardError("Could not safely encode the local URI.");
  }
  // Keep even a temporary credential file under an already ignored directory.
  const temporary = path.join(__dirname, "../node_modules", `.pawaid-env-${randomUUID()}`);
  try {
    await fs.writeFile(temporary, updated, { mode: 0o600, flag: "wx" });
    if (await fs.readFile(envFile, "utf8") !== envText) throw new GuardError("Local .env changed. Retry the switch.");
    await fs.rename(temporary, envFile);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  console.log("Local .env now selects pawaid_dev.");
}

async function verifyApp(localUri, developmentUri) {
  if (localUri !== developmentUri) throw new GuardError("Local MONGO_URI has not been switched to the verified URI.");
  const app = require("./server");
  const listener = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve, reject) => {
      listener.once("listening", resolve);
      listener.once("error", reject);
    });
    const response = await fetch(`http://127.0.0.1:${listener.address().port}/api/products`, {
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok || mongoose.connection.name !== development) {
      throw new GuardError("The local app did not read the development catalog.");
    }
    const products = await response.json();
    if (!Array.isArray(products)) throw new GuardError("Unexpected catalog response.");
    console.log(JSON.stringify({ appDatabase: mongoose.connection.name, activeProductsReturned: products.length }));
  } finally {
    listener.closeAllConnections();
    await new Promise(resolve => listener.close(resolve));
    await mongoose.disconnect();
  }
}

async function main(args) {
  const [mode = "--dry-run"] = args;
  if (args.length > 1 || !["--dry-run", "--apply", "--init-indexes", "--verify", "--switch-local", "--verify-app"].includes(mode)) {
    throw new GuardError("Usage: node server/isolateDevDatabase.js [--dry-run|--apply|--init-indexes|--verify|--switch-local|--verify-app]");
  }
  const envText = await fs.readFile(envFile, "utf8");
  const localEnv = dotenv.parse(envText);
  const localUri = process.env.MONGO_URI ?? localEnv.MONGO_URI;
  const devUri = process.env.PAWAID_DEV_MONGO_URI ?? localEnv.PAWAID_DEV_MONGO_URI;
  const sourceReader = process.env.PAWAID_SOURCE_MONGO_URI ?? localEnv.PAWAID_SOURCE_MONGO_URI;
  const sourceUri = sourceReader ?? localUri;
  if (mode === "--apply" && !sourceReader) {
    throw new GuardError("Apply requires PAWAID_SOURCE_MONGO_URI for the scoped source reader.");
  }
  let source;
  let target;
  try {
    let data;
    let counts;
    if (mode === "--dry-run" || mode === "--apply") {
      source = scopedClient(sourceUri, production);
      await source.connect();
      if (sourceReader) await assertScopedAccess(source, production, Object.keys(catalog));
      data = await readCatalog(source);
      const issues = validateAndPrepare(data);
      counts = { vets: data.vets.length, products: data.products.length };
      console.log(JSON.stringify({ dryRun: mode === "--dry-run", source: production, target: development, counts, issues }));
      if (Object.values(issues).some(Boolean) || Object.values(counts).some(count => !count)) {
        throw new GuardError("Catalog preflight failed. No data copied.");
      }
      if (mode === "--dry-run" && !devUri) {
        console.log("The source passed preflight. Target checks require PAWAID_DEV_MONGO_URI.");
        return;
      }
    }

    target = scopedClient(devUri, development);
    if (source && (!sameCluster(source, target) ||
        source.options.credentials?.username === target.options.credentials?.username)) {
      throw new GuardError("Use distinct credentials for the source and development databases on the same cluster.");
    }
    await target.connect();
    await assertScopedAccess(target, development);
    if (mode === "--dry-run") {
      await assertEmptyDatabase(target.db());
      console.log("Development target passed the scope and emptiness checks. No writes attempted.");
      return;
    }
    if (mode === "--apply") {
      await copyCatalog(target, data);
    }
    if (mode === "--apply" || mode === "--init-indexes") {
      await verifyContents(target, counts);
      await initializeIndexes(devUri);
    }
    if (mode === "--verify-app") {
      await verifyApp(localUri, devUri);
      return;
    }
    await verifyDatabase(target, counts);
    if (mode === "--switch-local") await switchLocal(envText, devUri);
  } finally {
    await Promise.all([source?.close(), target?.close()]);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof GuardError ? error.message :
      `Isolation command failed (${error.name}${Number.isInteger(error.code) ? `, code ${error.code}` : ""}).`);
    process.exitCode = 1;
  });
}

module.exports = { assertScopedAccess, copyCatalog, initializeIndexes, verifyDatabase, validateAndPrepare, scopedClient, sameCluster };
