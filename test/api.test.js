const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const request = require("supertest");
const catalog = require("../server/data/petProducts.json");
const { normalizeProductName, seedProducts } = require("../server/seedProducts");

jest.setTimeout(30000);

const TEST_ADMIN_USERNAME = "pawaid-test-admin";
const TEST_ADMIN_PASSWORD = "pawaid-test-admin-password";
const TEST_JWT_SECRET = "pawaid-automated-test-secret";
const TEST_USER_PASSWORD = "pawaid-test-user-password";

let mongoServer;
let app;
let User;
let Vet;
let CommunityReport;
let Product;
let testAdminPasswordHash;

beforeAll(async () => {
  // Use an ephemeral database. The application's MONGO_URI is never used here.
  mongoServer = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongoServer.getUri("pawaid_api_tests");
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.ADMIN_USERNAME = TEST_ADMIN_USERNAME;
  testAdminPasswordHash = await bcrypt.hash(TEST_ADMIN_PASSWORD, 4);
  process.env.ADMIN_PASSWORD_HASH = testAdminPasswordHash;

  await mongoose.connect(process.env.MONGO_URI);
  app = require("../server/server");
  User = require("../server/models/User");
  Vet = require("../server/models/Vet");
  CommunityReport = require("../server/models/CommunityReport");
  Product = require("../server/models/Product");
  await Promise.all([User.init(), Vet.init(), CommunityReport.init(), Product.init()]);
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Vet.deleteMany({}),
    CommunityReport.deleteMany({}),
    Product.deleteMany({})
  ]);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
  delete process.env.MONGO_URI;
  delete process.env.JWT_SECRET;
  delete process.env.ADMIN_USERNAME;
  delete process.env.ADMIN_PASSWORD_HASH;
});

async function signup(agent = request(app), overrides = {}) {
  return agent.post("/api/auth/signup").send({
    username: "test-user",
    email: "test-user@example.test",
    password: TEST_USER_PASSWORD,
    confirmPassword: TEST_USER_PASSWORD,
    ...overrides
  });
}

async function loginAsAdmin() {
  // The existing admin route logs status details. Keep those logs out of test output.
  const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  try {
    return await request(app)
      .post("/api/admin/login")
      .send({ username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD });
  } finally {
    logSpy.mockRestore();
  }
}

function validVet(overrides = {}) {
  return {
    name: "Test Veterinary Clinic",
    address: "10 Test Street",
    city: "New York",
    state: "NY",
    zip: "10001",
    phone: "212-555-0100",
    website: "https://example.test/clinic",
    services: ["vaccines"],
    isApproved: true,
    isDeleted: false,
    ...overrides
  };
}

function vetAt(name, longitude, latitude, overrides = {}) {
  return validVet({
    name,
    location: { type: "Point", coordinates: [longitude, latitude] },
    ...overrides
  });
}

describe("User authentication API", () => {
  test("signs up a user and sets an HTTP-only, scoped session cookie without returning a hash", async () => {
    const agent = request.agent(app);
    const response = await signup(agent);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      username: "test-user",
      email: "test-user@example.test",
      role: "user"
    });
    expect(response.body).not.toHaveProperty("passwordHash");
    const setCookie = response.headers["set-cookie"].join(";");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/api/auth");
    expect((await agent.get("/api/auth/me")).status).toBe(200);
  });

  test("rejects missing, malformed, short, and mismatched signup fields", async () => {
    const missing = await request(app).post("/api/auth/signup").send({});
    const invalidEmail = await signup(request(app), { email: "not-an-email" });
    const shortPassword = await signup(request(app), { password: "short", confirmPassword: "short" });
    const mismatch = await signup(request(app), { confirmPassword: "different-password" });

    expect(missing.status).toBe(400);
    expect(invalidEmail.status).toBe(400);
    expect(shortPassword.status).toBe(400);
    expect(mismatch.status).toBe(400);
  });

  test("rejects duplicate usernames and duplicate emails", async () => {
    expect((await signup()).status).toBe(201);
    expect((await signup(request(app), { email: "another@example.test" })).status).toBe(409);
    expect((await signup(request(app), { username: "another-user" })).status).toBe(409);
  });

  test("stores only a bcrypt password hash", async () => {
    expect((await signup()).status).toBe(201);
    const storedUser = await User.findOne({ username: "test-user" }).select("+passwordHash");

    expect(storedUser.passwordHash).not.toBe(TEST_USER_PASSWORD);
    expect(await bcrypt.compare(TEST_USER_PASSWORD, storedUser.passwordHash)).toBe(true);
  });

  test("logs in by username or email and rejects bad credentials", async () => {
    await signup();
    const byUsername = await request(app).post("/api/auth/login").send({
      identifier: "test-user",
      password: TEST_USER_PASSWORD
    });
    const byEmail = await request(app).post("/api/auth/login").send({
      identifier: "TEST-USER@EXAMPLE.TEST",
      password: TEST_USER_PASSWORD
    });
    const wrongPassword = await request(app).post("/api/auth/login").send({
      identifier: "test-user",
      password: "incorrect-password"
    });
    const missingUser = await request(app).post("/api/auth/login").send({
      identifier: "missing@example.test",
      password: TEST_USER_PASSWORD
    });

    expect(byUsername.status).toBe(200);
    expect(byEmail.status).toBe(200);
    expect(byUsername.body).not.toHaveProperty("passwordHash");
    expect(byUsername.headers["set-cookie"].join(";")).toContain("HttpOnly");
    expect(wrongPassword.status).toBe(401);
    expect(missingUser.status).toBe(401);
  });

  test("returns a safe profile from /me and rejects unauthenticated requests", async () => {
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
    const agent = request.agent(app);
    await signup(agent);
    const response = await agent.get("/api/auth/me");

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      username: "test-user",
      email: "test-user@example.test",
      role: "user"
    });
    expect(response.body).not.toHaveProperty("passwordHash");
  });

  test("logout clears the session cookie and makes /me unauthenticated", async () => {
    const agent = request.agent(app);
    await signup(agent);
    expect((await agent.get("/api/auth/me")).status).toBe(200);

    const logout = await agent.post("/api/auth/logout");
    expect(logout.status).toBe(200);
    expect(logout.headers["set-cookie"].join(";")).toContain("pawaidUserSession=");
    expect((await agent.get("/api/auth/me")).status).toBe(401);
    expect((await agent.get("/api/vets")).status).toBe(200);
  });

  test("does not allow signup to assign an admin role", async () => {
    const response = await signup(request(app), { role: "admin" });
    const storedUser = await User.findOne({ username: "test-user" });

    expect(response.status).toBe(201);
    expect(response.body.role).toBe("user");
    expect(storedUser.role).toBe("user");
  });
});

describe("Public vet API", () => {
  test("lists approved active listings and filters by ZIP and service", async () => {
    await Vet.create([
      validVet({ name: "Approved match" }),
      validVet({ name: "Approved other ZIP", zip: "10002" }),
      validVet({ name: "Pending listing", isApproved: false }),
      validVet({ name: "Deleted listing", isDeleted: true })
    ]);

    const all = await request(app).get("/api/vets");
    const byZip = await request(app).get("/api/vets?zip=10001");
    const byService = await request(app).get("/api/vets?service=vaccines");
    const invalidZip = await request(app).get("/api/vets?zip=abc");
    const invalidService = await request(app).get("/api/vets?service=low_cost");

    expect(all.status).toBe(200);
    expect(all.body.map(vet => vet.name).sort()).toEqual(["Approved match", "Approved other ZIP"]);
    expect(byZip.body.map(vet => vet.name)).toEqual(["Approved match"]);
    expect(byService.body).toHaveLength(2);
    expect(invalidZip.status).toBe(400);
    expect(invalidService.status).toBe(400);
  });

  test("retrieves a listing by a valid ID and rejects an invalid ID", async () => {
    const vet = await Vet.create(validVet());
    const valid = await request(app).get(`/api/vets/${vet._id}`);
    const invalid = await request(app).get("/api/vets/not-a-mongodb-id");

    expect(valid.status).toBe(200);
    expect(valid.body.name).toBe(vet.name);
    // The current route catches Mongoose cast errors as a server error.
    expect(invalid.status).toBe(500);
  });

  test("accepts a public submission as pending and returns user text as JSON data", async () => {
    const name = '<script>alert("xss")</script>';
    const response = await request(app).post("/api/vets").send({
      ...validVet({ name }),
      isApproved: true,
      isDeleted: true,
      verificationStatus: "verified"
    });

    expect(response.status).toBe(201);
    expect(response.body.name).toBe(name);
    expect(response.body.isApproved).toBe(false);
    expect(response.body.isDeleted).toBe(false);
    expect(response.body.verificationStatus).toBe("unverified");
    expect((await request(app).get("/api/vets")).body).toHaveLength(0);
  });

  test("rejects invalid service values and unsafe website protocols", async () => {
    const invalidService = await request(app).post("/api/vets").send(validVet({ services: ["low_cost"] }));
    const unsafeWebsite = await request(app).post("/api/vets").send(validVet({ website: "javascript:alert(1)" }));

    expect(invalidService.status).toBe(400);
    expect(unsafeWebsite.status).toBe(400);
  });

  test("validates community report reason and detail length", async () => {
    const vet = await Vet.create(validVet());
    const valid = await request(app).post(`/api/vets/${vet._id}/report`).send({ reason: "website", details: "The link needs review." });
    const invalidReason = await request(app).post(`/api/vets/${vet._id}/report`).send({ reason: "unknown" });
    const longDetails = await request(app).post(`/api/vets/${vet._id}/report`).send({ reason: "other", details: "x".repeat(501) });

    expect(valid.status).toBe(201);
    expect(valid.body.report.details).toBe("The link needs review.");
    expect(invalidReason.status).toBe(400);
    expect(longDetails.status).toBe(400);
  });
});

describe("Geographic vet search", () => {
  test("returns only locations inside the radius, nearest first, with distance in miles", async () => {
    await Vet.create([
      vetAt("Nearest clinic", -73.989, 40.75),
      vetAt("Farther clinic", -73.98, 40.75),
      vetAt("Outside radius", -73.95, 40.75),
      validVet({ name: "No coordinates" })
    ]);

    const response = await request(app).get("/api/vets?lat=40.75&lng=-73.99&radiusMiles=1");

    expect(response.status).toBe(200);
    expect(response.body.map(vet => vet.name)).toEqual(["Nearest clinic", "Farther clinic"]);
    expect(response.body[0].distanceMiles).toBeGreaterThanOrEqual(0);
    expect(response.body[0].distanceMiles).toBeLessThan(response.body[1].distanceMiles);
    expect(response.body[1].distanceMiles).toBeLessThanOrEqual(1);
    expect(response.body.every(vet => typeof vet.distanceMiles === "number")).toBe(true);
  });

  test("accepts a latitude/longitude search with the default five-mile radius", async () => {
    await Vet.create([
      vetAt("Within default radius", -73.95, 40.75),
      vetAt("Outside default radius", -73.8, 40.75)
    ]);

    const response = await request(app).get("/api/vets?lat=40.75&lng=-73.99");

    expect(response.status).toBe(200);
    expect(response.body.map(vet => vet.name)).toEqual(["Within default radius"]);
  });

  test("rejects invalid coordinates, incomplete geographic input, and invalid radii", async () => {
    const invalidLatitude = await request(app).get("/api/vets?lat=91&lng=-73.99");
    const malformedLatitude = await request(app).get("/api/vets?lat=NaN&lng=-73.99");
    const invalidLongitude = await request(app).get("/api/vets?lat=40.75&lng=181");
    const missingLongitude = await request(app).get("/api/vets?lat=40.75");
    const zeroRadius = await request(app).get("/api/vets?lat=40.75&lng=-73.99&radiusMiles=0");
    const excessiveRadius = await request(app).get("/api/vets?lat=40.75&lng=-73.99&radiusMiles=101");
    const malformedRadius = await request(app).get("/api/vets?lat=40.75&lng=-73.99&radiusMiles=nearby");
    const radiusWithoutCoordinates = await request(app).get("/api/vets?radiusMiles=5");

    for (const response of [invalidLatitude, malformedLatitude, invalidLongitude, missingLongitude,
      zeroRadius, excessiveRadius, malformedRadius, radiusWithoutCoordinates]) {
      expect(response.status).toBe(400);
    }
  });
});

describe("Pet Essentials product API", () => {
  test("returns catalog products with the public fields and seeded stock", async () => {
    await seedProducts();
    const response = await request(app).get("/api/products");

    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(37);
    for (const product of response.body) {
      expect(product).toEqual(expect.objectContaining({
        name: expect.any(String),
        category: expect.any(String),
        price: expect.any(Number),
        imageUrl: expect.stringMatching(/^https:\/\/res\.cloudinary\.com\//),
        stock: expect.any(Number),
        isActive: true
      }));
      expect(product.stock).toBeGreaterThanOrEqual(3);
      expect(product.stock).toBeLessThanOrEqual(15);
      expect(product).not.toHaveProperty("normalizedName");
    }
  });

  test("returns active products only", async () => {
    await seedProducts();
    await Product.updateOne(
      { normalizedName: normalizeProductName(catalog[0].name) },
      { $set: { isActive: false } }
    );

    const response = await request(app).get("/api/products");
    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(36);
    expect(response.body.some(product => product.name === catalog[0].name)).toBe(false);
  });

  test("filters by a valid category and rejects invalid query values", async () => {
    await seedProducts();
    const category = await request(app).get("/api/products?category=Cat%20Treat");
    const invalidCategory = await request(app).get("/api/products?category=Cat%20Food%20%3Cscript%3E");
    const unsupportedQuery = await request(app).get("/api/products?isActive=false");

    expect(category.status).toBe(200);
    expect(category.body).toHaveLength(3);
    expect(category.body.every(product => product.category === "Cat Treat")).toBe(true);
    expect(invalidCategory.status).toBe(400);
    expect(unsupportedQuery.status).toBe(400);
  });

  test("imports exactly 37 exact catalog products idempotently", async () => {
    const firstRun = await seedProducts();
    const secondRun = await seedProducts();
    const products = await Product.find({ normalizedName: { $in: catalog.map(product => normalizeProductName(product.name)) } });

    expect(firstRun.importedCount).toBe(37);
    expect(secondRun.importedCount).toBe(37);
    expect(products).toHaveLength(37);
    const rabbit = products.find(product => product.name === "KOHA Limited Ingredient Diet Rabbit Au Jus Grain-Free Paté");
    expect(rabbit.category).toBe("Cat Food");
    expect(rabbit.price).toBe(2.79);
    expect(rabbit.imageUrl).toBe(catalog[1].imageUrl);
    expect(rabbit.stock).toBe(catalog[1].stock);
    const lastProduct = products.find(product => product.name === "Chewy Made Dog Poop Bag");
    expect(lastProduct.price).toBe(10.49);
    expect(lastProduct.imageUrl).toBe(catalog[36].imageUrl);
    expect(products.every(product => product.stock >= 3 && product.stock <= 15)).toBe(true);
  });

  test("does not reset stock or active status when the catalog importer runs again", async () => {
    await seedProducts();
    const normalizedName = normalizeProductName(catalog[0].name);
    await Product.updateOne({ normalizedName }, { $set: { stock: 0, isActive: false } });

    await seedProducts();
    const product = await Product.findOne({ normalizedName });

    expect(product.stock).toBe(0);
    expect(product.isActive).toBe(false);
  });
});

describe("Admin authentication and listing workflow", () => {
  test("rejects unauthenticated and normal-user access to protected endpoints", async () => {
    const unauthenticated = await request(app).get("/api/vets/pending");
    const user = await signup();
    const userToken = user.headers["set-cookie"][0].split(";")[0].split("=")[1];
    const userAccess = await request(app)
      .get("/api/vets/pending")
      .set("Authorization", `Bearer ${userToken}`);

    expect(unauthenticated.status).toBe(401);
    expect(userAccess.status).toBe(403);
  });

  test("preserves admin login and allows an authenticated admin to read protected listings", async () => {
    await Vet.create(validVet({ isApproved: false }));
    const login = await loginAsAdmin();
    expect(login.status).toBe(200);
    expect(login.body).toHaveProperty("token");

    const pending = await request(app)
      .get("/api/vets/pending")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(pending.status).toBe(200);
    expect(pending.body).toHaveLength(1);
  });

  test("supports approval, soft-delete to Bin, restore, and permanent deletion", async () => {
    const vet = await Vet.create(validVet({ isApproved: false }));
    const login = await loginAsAdmin();
    const auth = { Authorization: `Bearer ${login.body.token}` };

    const approval = await request(app).put(`/api/vets/${vet._id}/approve`).set(auth);
    expect(approval.status).toBe(200);
    expect((await request(app).get("/api/vets")).body).toHaveLength(1);

    expect((await request(app).delete(`/api/vets/${vet._id}`).set(auth)).status).toBe(200);
    expect((await request(app).get("/api/vets")).body).toHaveLength(0);
    expect((await request(app).get("/api/vets/bin").set(auth)).body).toHaveLength(1);

    expect((await request(app).put(`/api/vets/${vet._id}/restore`).set(auth)).status).toBe(200);
    expect((await request(app).get("/api/vets")).body).toHaveLength(1);
    await request(app).delete(`/api/vets/${vet._id}`).set(auth);

    const permanentDelete = await request(app).delete(`/api/vets/${vet._id}/permanent`).set(auth);
    expect(permanentDelete.status).toBe(200);
    expect(await Vet.findById(vet._id)).toBeNull();
  });
});
