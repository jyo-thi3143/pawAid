jest.mock("stripe", () => {
  const Stripe = jest.requireActual("stripe");
  return Object.assign(jest.fn(() => ({
    checkout: { sessions: { create: jest.fn(), retrieve: jest.fn(), expire: jest.fn() } },
    events: { list: jest.fn() }
  })), { webhooks: Stripe.webhooks });
});

const Stripe = require("stripe");
const stripe = new Stripe();
Stripe.mockImplementation(() => stripe);
const WEBHOOK_SECRET = "whsec_pawaid_automated_test";

const { randomUUID } = require("node:crypto");
const os = require("node:os");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const request = require("supertest");
const catalog = require("../server/data/petProducts.json");
const { normalizeProductName, seedProducts } = require("../server/seedProducts");

jest.setTimeout(30000);

const TEST_ADMIN_USERNAME = "pawaid-test-admin";
const TEST_ADMIN_PASSWORD = "pawaid-test-admin-password";
const ADMIN_ORIGIN = { Host: "localhost:5001", Origin: "http://localhost:5001", "X-PawAid-Admin": "1" };
const TEST_JWT_SECRET = "pawaid-automated-test-secret";
const TEST_USER_PASSWORD = "pawaid-test-user-password";

let mongoServer;
let app;
let User;
let Vet;
let CommunityReport;
let Product;
let Order;
let AuthRateLimit;
let testAdminPasswordHash;

beforeAll(async () => {
  // Use an ephemeral database. The application's MONGO_URI is never used here.
  mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  process.env.MONGO_URI = mongoServer.getUri("pawaid_api_tests");
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.ADMIN_JWT_SECRET = "isolated-admin-test-signing-secret";
  process.env.STRIPE_SECRET_KEY = "sk_test_pawaid_automated_test";
  process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.CLIENT_URL = "http://localhost:5001";
  process.env.ADMIN_USERNAME = TEST_ADMIN_USERNAME;
  testAdminPasswordHash = await bcrypt.hash(TEST_ADMIN_PASSWORD, 4);
  process.env.ADMIN_PASSWORD_HASH = testAdminPasswordHash;

  // Supply Node's OS adapter explicitly for the driver handshake inside Jest (NODE-7832).
  await mongoose.connect(process.env.MONGO_URI, { runtimeAdapters: { os } });
  app = require("../server/server");
  User = require("../server/models/User");
  Vet = require("../server/models/Vet");
  CommunityReport = require("../server/models/CommunityReport");
  Product = require("../server/models/Product");
  Order = require("../server/models/Order");
  AuthRateLimit = require("../server/models/AuthRateLimit");
  await Promise.all([AuthRateLimit.init(), Order.init(), User.init(), Vet.init(), CommunityReport.init(), Product.init()]);
});

beforeEach(async () => {
  await Promise.all([
    AuthRateLimit.deleteMany({}),
    Order.deleteMany({}),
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
  delete process.env.ADMIN_JWT_SECRET;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.CLIENT_URL;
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

function loginAsAdmin() {
  return request(app).post("/api/admin/login").set(ADMIN_ORIGIN)
    .send({ username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD });
}

describe("Authentication rate limits", () => {
  test.each([
    ["/api/admin/login", 5, 401],
    ["/api/auth/login", 10, 401],
    ["/api/auth/signup", 5, 400]
  ])("%s enforces a shared limit across concurrent requests", async (route, limit, rejected) => {
    const responses = await Promise.all(Array.from({ length: limit + 2 }, () =>
      request(app).post(route).set(ADMIN_ORIGIN).send({})
    ));
    expect(responses.filter(response => response.status === rejected)).toHaveLength(limit);
    const blocked = responses.filter(response => response.status === 429);
    expect(blocked).toHaveLength(2);
    expect(Number(blocked[0].headers["retry-after"])).toBeGreaterThan(0);
    expect(await AuthRateLimit.findOne().lean()).toMatchObject({ attempts: limit + 2 });
  });

  test("keeps admin login usable and refuses non-string and oversized credentials without match logs", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    try {
      for (const body of [
        { username: {}, password: TEST_ADMIN_PASSWORD },
        { username: TEST_ADMIN_USERNAME, password: "é".repeat(37) }
      ]) {
        expect((await request(app).post("/api/admin/login").set(ADMIN_ORIGIN).send(body)).status).toBe(401);
      }
      expect((await loginAsAdmin()).status).toBe(200);
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});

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
    expect(setCookie).toContain("Path=/");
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
    expect(logout.headers["set-cookie"]).toEqual(expect.arrayContaining([
      expect.stringMatching(/^pawaidUserSession=; Path=\/;/),
      expect.stringMatching(/^pawaidUserSession=; Path=\/api\/auth;/)
    ]));
    expect((await agent.get("/api/auth/me")).status).toBe(401);
    expect((await agent.get("/api/vets")).status).toBe(200);
  });

  test("replaces the root session and expires the legacy authentication path on sign-in", async () => {
    await signup();
    const login = await request(app).post("/api/auth/login").send({
      identifier: "test-user", password: TEST_USER_PASSWORD
    });
    expect(login.status).toBe(200);
    expect(login.headers["set-cookie"]).toEqual(expect.arrayContaining([
      expect.stringMatching(/^pawaidUserSession=[^;]+; .*Path=\/;/),
      expect.stringMatching(/^pawaidUserSession=; Path=\/api\/auth;/)
    ]));

    const invalid = await request(app).get("/api/auth/me").set("Cookie", "pawaidUserSession=invalid");
    expect(invalid.status).toBe(401);
    expect(invalid.headers["set-cookie"]).toEqual(expect.arrayContaining([
      expect.stringMatching(/^pawaidUserSession=; Path=\/;/),
      expect.stringMatching(/^pawaidUserSession=; Path=\/api\/auth;/)
    ]));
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
    expect(invalid.status).toBe(400);
  });

  test("keeps pending, rejected, and deleted listings private and blocks public feedback", async () => {
    const hidden = await Vet.create([
      validVet({ isApproved: false }), validVet({ isApproved: false, isDeleted: true }),
      validVet({ isDeleted: true })
    ]);
    const adminCookie = (await loginAsAdmin()).headers["set-cookie"][0].split(";")[0];
    const userToken = require("../server/auth").createUserToken(await User.create({
      username: "visitor", email: "visitor@example.test", passwordHash: "not-used"
    }));
    for (const vet of hidden) {
      const listing = `/api/vets/${vet.id}`;
      const adminDetail = `/api/vets/admin/${vet.id}`;
      expect((await request(app).get(listing)).status).toBe(404);
      expect((await request(app).put(`${listing}/confirm`)).status).toBe(404);
      expect((await request(app).post(`${listing}/report`).send({ reason: "closed" })).status).toBe(404);
      expect((await Vet.findById(vet.id)).confirmations).toBe(0);
      expect((await request(app).get(adminDetail)).status).toBe(401);
      expect((await request(app).get(adminDetail).set("Cookie", `pawaidAdminSession=${userToken}`)).status).toBe(401);
      expect((await request(app).get(adminDetail).set("Cookie", adminCookie)).status).toBe(200);
    }
    expect(await CommunityReport.countDocuments()).toBe(0);
    const active = await Vet.create(validVet());
    expect((await request(app).put(`/api/vets/${active.id}/confirm`)).body.confirmations).toBe(1);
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

describe("Public API protections", () => {
  test("limits submissions, confirmations and reports independently in MongoDB", async () => {
    const vet = await Vet.create(validVet());
    const target = `/api/vets/${vet.id}`;
    for (const [method, endpoint, limit, status, body] of [
      ["post", "/api/vets", 10, 400, []],
      ["put", `${target}/confirm`, 30, 200, {}],
      ["post", `${target}/report`, 10, 201, { reason: "closed" }]
    ]) {
      const responses = await Promise.all(Array.from({ length: limit + 1 }, () => request(app)[method](endpoint).send(body)));
      expect(responses.filter(response => response.status === status)).toHaveLength(limit);
      expect(responses.filter(response => response.status === 429)).toHaveLength(1);
    }
    expect((await Vet.findById(vet.id)).confirmations).toBe(30);
    expect(await CommunityReport.countDocuments()).toBe(10);
  });

  test("returns JSON API 404s, blocks foreign origins, and hides database exception messages", async () => {
    const missing = await request(app).get("/api/does-not-exist").set(ADMIN_ORIGIN);
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ message: "API route not found." });
    expect(missing.headers["access-control-allow-origin"]).toBe(ADMIN_ORIGIN.Origin);
    const foreign = await request(app).get("/api").set({ ...ADMIN_ORIGIN, Origin: "https://untrusted.example" });
    expect(foreign.headers["access-control-allow-origin"]).toBeUndefined();
    expect((await request(app).post("/api/vets/not-an-id/report").send({ reason: "closed" })).status).toBe(400);
    expect((await request(app).post("/api/vets").send({ ...validVet(), isFree: "true" })).status).toBe(400);
    const query = jest.spyOn(Vet, "findOne").mockRejectedValueOnce(new Error("private database error"));
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await request(app).get(`/api/vets/${new mongoose.Types.ObjectId()}`);
      expect(response.status).toBe(500);
      expect(response.body).toEqual({ message: "Unable to complete the request." });
    } finally {
      query.mockRestore();
      log.mockRestore();
    }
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
    const userCookie = user.headers["set-cookie"].find(cookie => /; Path=\/;/.test(cookie)).split(";")[0];
    const userAccess = await request(app)
      .get("/api/vets/pending")
      .set("Cookie", userCookie);

    expect(unauthenticated.status).toBe(401);
    expect(userAccess.status).toBe(401);
  });

  test("preserves admin login and allows an authenticated admin to read protected listings", async () => {
    await Vet.create(validVet({ isApproved: false }));
    const login = await loginAsAdmin();
    expect(login.status).toBe(200);
    expect(login.body).toEqual({ username: TEST_ADMIN_USERNAME });
    expect(login.headers["set-cookie"][0]).toMatch(/HttpOnly.*SameSite=Strict/);

    const pending = await request(app)
      .get("/api/vets/pending")
      .set("Cookie", login.headers["set-cookie"][0].split(";")[0]);
    expect(pending.status).toBe(200);
    expect(pending.body).toHaveLength(1);
  });

  test("rejects cross-origin admin mutations and old bearer tokens, and clears the logout cookie", async () => {
    const vet = await Vet.create(validVet({ isApproved: false }));
    const login = await loginAsAdmin();
    const cookie = login.headers["set-cookie"][0].split(";")[0];
    const jwt = require("jsonwebtoken");
    const wrongAudience = jwt.sign({ role: "admin" }, process.env.ADMIN_JWT_SECRET, {
      algorithm: "HS256", audience: "pawaid-user"
    });
    const wrongAlgorithm = jwt.sign({ role: "admin" }, process.env.ADMIN_JWT_SECRET, {
      algorithm: "HS384", audience: "pawaid-admin"
    });
    for (const token of [wrongAudience, wrongAlgorithm]) {
      expect((await request(app).get("/api/admin/me")
        .set("Cookie", `pawaidAdminSession=${token}`)).status).toBe(401);
    }
    expect((await request(app).get("/api/admin/me").set("Authorization", `Bearer ${cookie.split("=")[1]}`)).status).toBe(401);
    expect((await request(app).get("/api/admin/me").set("Cookie", cookie)).status).toBe(200);
    const approve = `/api/vets/${vet.id}/approve`;
    expect((await request(app).put(approve).set("Cookie", cookie)).status).toBe(403);
    expect((await request(app).put(approve).set({ ...ADMIN_ORIGIN, Origin: "https://untrusted.example", Cookie: cookie })).status).toBe(403);
    expect((await Vet.findById(vet.id)).isApproved).toBe(false);
    expect((await request(app).post("/api/admin/logout").set(ADMIN_ORIGIN)).headers["set-cookie"][0])
      .toMatch(/^pawaidAdminSession=;/);
  });

  test("sets a Secure admin cookie and accepts only the exact Preview origin on Vercel", async () => {
    const previous = process.env.VERCEL;
    process.env.VERCEL = "1";
    try {
      const headers = {
        Host: "pawaid-preview.vercel.app",
        Origin: "https://pawaid-preview.vercel.app",
        "X-PawAid-Admin": "1"
      };
      const credentials = { username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD };
      const foreign = { ...headers, Origin: "https://different-preview.vercel.app" };
      expect((await request(app).post("/api/admin/login").set(foreign).send(credentials)).status).toBe(403);
      const response = await request(app).post("/api/admin/login").set(headers).send(credentials);
      expect(response.status).toBe(200);
      expect(response.headers["set-cookie"][0]).toMatch(/HttpOnly.*Secure.*SameSite=Strict/);
    } finally {
      if (previous === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = previous;
    }
  });

  test("supports approval, soft-delete to Bin, restore, and permanent deletion", async () => {
    const vet = await Vet.create(validVet({ isApproved: false }));
    const login = await loginAsAdmin();
    const auth = { ...ADMIN_ORIGIN, Cookie: login.headers["set-cookie"][0].split(";")[0] };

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

describe("Stripe test checkout and fulfillment", () => {
  const checkoutPath = "/api/stripe/create-checkout-session";
  let customer;
  let product;
  let sessionNumber;

  beforeEach(async () => {
    customer = request.agent(app);
    await signup(customer);
    product = await Product.create({
      name: "Test Dog Food",
      normalizedName: "test dog food",
      category: "Dog Food",
      price: 12.50,
      stock: 4,
      imageUrl: "https://example.test/food.jpg"
    });
    sessionNumber = 0;
    stripe.checkout.sessions.create.mockReset().mockImplementation(async () => {
      const id = `cs_test_${++sessionNumber}`;
      return { id, url: `https://checkout.stripe.test/${id}`, livemode: false };
    });
    stripe.checkout.sessions.retrieve.mockReset();
    stripe.events.list.mockReset();
    stripe.checkout.sessions.expire.mockReset().mockResolvedValue({});
  });

  function checkout(agent = customer, items = [{ productId: String(product.id), quantity: 2, price: 0.01 }], attemptId = randomUUID()) {
    return agent.post(checkoutPath).send({ items, attemptId });
  }

  function sessionFor(order, overrides = {}) {
    return {
      id: order.stripeSessionId,
      mode: "payment",
      livemode: false,
      metadata: { orderId: order.id },
      currency: order.currency,
      amount_total: order.totalAmount,
      status: "complete",
      payment_status: "paid",
      payment_intent: "pi_test",
      ...overrides
    };
  }

  function webhook(order, type = "checkout.session.completed", overrides = {}, validSignature = true) {
    const payload = JSON.stringify({
      type, livemode: false, created: Math.floor(Date.now() / 1000),
      data: { object: sessionFor(order, overrides) }
    }, null, 2);
    const signature = Stripe.webhooks.generateTestHeaderString({
      payload, secret: validSignature ? WEBHOOK_SECRET : "whsec_wrong"
    });
    return request(app).post("/api/stripe/webhook")
      .set("Content-Type", "application/json").set("Stripe-Signature", signature).send(payload);
  }

  test("creates an owned pending order, prices it from MongoDB, and reserves stock", async () => {
    const response = await checkout();
    expect(response.status).toBe(200);
    const order = await Order.findById(response.body.orderId);
    expect(order).toMatchObject({ totalAmount: 2500, currency: "usd", status: "pending", stripeSessionId: "cs_test_1" });
    expect(order.items[0]).toMatchObject({ name: product.name, quantity: 2, unitPrice: 1250 });
    const [params] = stripe.checkout.sessions.create.mock.calls[0];
    expect(params.metadata.orderId).toBe(order.id);
    expect(params.line_items[0].price_data.unit_amount).toBe(1250);
    expect(params.success_url).toContain(order.id);
    expect(params.cancel_url).toContain(order.id);
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 2 });
    const catalog = await request(app).get("/api/products");
    expect(catalog.body[0].stock).toBe(2);
    expect(catalog.body[0]).not.toHaveProperty("reservedStock");
  });

  test("deduplicates parallel clicks, resumes the original URL, and allows a new attempt after payment", async () => {
    const attemptId = randomUUID();
    const same = () => checkout(customer, undefined, attemptId);
    const create = stripe.checkout.sessions.create.getMockImplementation();
    const sessions = new Map();
    stripe.checkout.sessions.create.mockImplementation((params, options) => {
      if (!sessions.has(options.idempotencyKey)) sessions.set(options.idempotencyKey, create(params, options));
      return sessions.get(options.idempotencyKey);
    });
    const parallel = await Promise.all([same(), same()]);
    const successful = parallel.find(result => result.status === 200);
    expect(successful).toBeDefined();
    const order = await Order.findById(successful.body.orderId);
    expect(await Order.countDocuments()).toBe(1);
    expect(sessions.size).toBe(1);
    stripe.checkout.sessions.retrieve.mockResolvedValue(sessionFor(order, {
      status: "open", payment_status: "unpaid", payment_intent: null, url: successful.body.url
    }));
    expect((await same()).body).toEqual(successful.body);
    expect((await checkout(customer)).status).toBe(409);
    expect((await checkout(customer, [{ productId: product.id, quantity: 1 }], attemptId)).status).toBe(409);
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 2 });
    expect((await webhook(order)).status).toBe(200);
    expect((await same()).body).toMatchObject({ status: "paid", orderId: order.id });
    expect((await checkout(customer)).status).toBe(200);
    expect(sessions.size).toBe(2);
  });

  test("allows only one reservation when different attempts race for the same customer", async () => {
    stripe.checkout.sessions.retrieve.mockImplementation(async id => {
      const order = await Order.findOne({ stripeSessionId: id });
      return sessionFor(order, { status: "open", payment_status: "unpaid", payment_intent: null });
    });
    const requests = await Promise.all([checkout(), checkout()]);
    expect(requests.map(response => response.status).sort()).toEqual([200, 409]);
    expect(await Order.countDocuments()).toBe(1);
    expect(stripe.checkout.sessions.create).toHaveBeenCalledTimes(1);
    expect(await Product.findById(product.id)).toMatchObject({ reservedStock: 2 });
    expect((await customer.post(checkoutPath).send({
      items: [{ productId: product.id, quantity: 1 }], attemptId: randomUUID(),
      accountId: new mongoose.Types.ObjectId().toString()
    })).status).toBe(403);
  });

  test("retries an uncertain Stripe request with the same parameters and idempotency key", async () => {
    const attemptId = randomUUID();
    stripe.checkout.sessions.create.mockRejectedValueOnce(new Error("Connection interrupted"));
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await checkout(customer, undefined, attemptId)).status).toBe(500);
      expect(await Order.countDocuments({ status: "pending" })).toBe(1);
      expect((await checkout(customer, undefined, attemptId)).status).toBe(200);
      expect(stripe.checkout.sessions.create.mock.calls[0]).toEqual(stripe.checkout.sessions.create.mock.calls[1]);
      expect(await Product.findById(product.id)).toMatchObject({ reservedStock: 2 });
    } finally {
      log.mockRestore();
    }
  });

  test("rejects checkout without user authentication", async () => {
    expect((await checkout(request(app))).status).toBe(401);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
    expect(await Order.countDocuments()).toBe(0);
  });

  test("rejects malformed, missing, and duplicate products and invalid quantities", async () => {
    for (const items of [
      [], [null], [{ productId: "bad", quantity: 1 }],
      [{ productId: new mongoose.Types.ObjectId().toString(), quantity: 1 }],
      ...[0, -1, 1.5, "2", true].map(quantity => [{ productId: product.id, quantity }]),
      [{ productId: product.id, quantity: 1 }, { productId: product.id.toUpperCase(), quantity: 1 }]
    ]) {
      expect((await checkout(customer, items)).status).toBe(400);
    }
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  test("rejects insufficient and unknown stock", async () => {
    expect((await checkout(customer, [{ productId: product.id, quantity: 5 }])).status).toBe(409);
    await Product.updateOne({ _id: product.id }, { $set: { stock: null } });
    expect((await checkout()).status).toBe(409);
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  test("concurrent customers cannot reserve the same stock", async () => {
    const second = request.agent(app);
    await signup(second, { username: "second", email: "second@example.test" });
    const items = [{ productId: product.id, quantity: 3 }];
    const results = await Promise.all([checkout(customer, items), checkout(second, items)]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect(await Order.countDocuments({ status: "pending" })).toBe(1);
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 3 });
  });

  test("logs safe Stripe diagnostics and marks the order failed without reserving inventory", async () => {
    const sensitive = "sk_test_never_print customer@example.test mongodb://user:pass@host whsec_never_print";
    const { errors } = jest.requireActual("stripe");
    stripe.checkout.sessions.create.mockRejectedValueOnce(new errors.StripeInvalidRequestError({
      message: sensitive, statusCode: 400, param: "expires_at", requestId: "req_testdiagnostics",
      headers: { authorization: sensitive }
    }));
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await checkout();
      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: "Unable to create Stripe checkout session.", newAttemptRequired: true });
      expect(log.mock.calls).toHaveLength(1);
      expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
        event: "stripe_checkout_failed",
        stage: "create_stripe_session",
        errorType: "StripeInvalidRequestError",
        stripeParameter: "expires_at",
        stripeRequestId: "req_testdiagnostics",
        upstreamHttpStatus: 400,
        pendingOrderCreated: true,
        stripeSessionCreated: false
      });
      expect(log.mock.calls[0][0]).not.toMatch(/never_print|customer@example|mongodb:\/\//);
    } finally {
      log.mockRestore();
    }
    expect(await Order.findOne()).toMatchObject({ status: "failed", failedAt: expect.any(Date) });
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 0 });
  });

  test("logs the failing reservation stage and rolls back stock when session linking fails", async () => {
    const { MongoServerError } = mongoose.mongo;
    const mongoError = new MongoServerError({ message: "mongodb://user:pass@host", code: 13 });
    const update = jest.spyOn(Order, "updateOne").mockRejectedValueOnce(mongoError);
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await checkout()).status).toBe(500);
      expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({
        event: "stripe_checkout_failed",
        stage: "link_order_to_stripe_session",
        errorType: "MongoServerError",
        code: 13,
        stripeSessionCreated: true
      });
      expect(log.mock.calls[0][0]).not.toContain("user:pass");
      expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith("cs_test_1");
      expect(await Order.findOne()).toMatchObject({ status: "failed" });
      expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 0 });
    } finally {
      update.mockRestore();
      log.mockRestore();
    }
  });

  test("verifies raw webhook signatures and updates inventory exactly once across concurrent deliveries", async () => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    expect((await webhook(order, undefined, {}, false)).status).toBe(400);
    expect((await Order.findById(order.id)).status).toBe("pending");
    const results = await Promise.all([webhook(order), webhook(order), webhook(order)]);
    expect(results.map(result => result.status)).toEqual([200, 200, 200]);
    expect(await Order.findById(order.id)).toMatchObject({
      status: "paid", stripePaymentIntentId: "pi_test", paidAt: expect.any(Date)
    });
    expect(await Product.findById(product.id)).toMatchObject({ stock: 2, reservedStock: 0 });
  });

  test("rejects signed session details that do not match the pending order", async () => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const details of [{ id: "cs_other" }, { amount_total: 1 }, { currency: "eur" }]) {
        expect((await webhook(order, undefined, details)).status).toBe(400);
      }
    } finally {
      log.mockRestore();
    }
    expect((await Order.findById(order.id)).status).toBe("pending");
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 2 });
  });

  test("waits for asynchronous payment success after unpaid checkout completion", async () => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    expect((await webhook(order, undefined, { payment_status: "unpaid" })).status).toBe(200);
    expect(await Order.findById(order.id)).toMatchObject({
      status: "pending", stripePaymentIntentId: "pi_test"
    });
    expect((await webhook(order, "checkout.session.async_payment_succeeded")).status).toBe(200);
    expect((await Order.findById(order.id)).status).toBe("paid");
    expect(await Product.findById(product.id)).toMatchObject({ stock: 2, reservedStock: 0 });
  });

  test.each([
    ["checkout.session.async_payment_failed", "complete", "failed"],
    ["checkout.session.expired", "expired", "cancelled"]
  ])("%s releases reserved stock without reducing inventory", async (event, sessionStatus, orderStatus) => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    expect((await webhook(order, event, { status: sessionStatus, payment_status: "unpaid" })).status).toBe(200);
    expect((await Order.findById(order.id)).status).toBe(orderStatus);
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 0 });
  });

  test("only confirmed same-origin cancellation expires the session and releases stock", async () => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    const endpoint = `/api/stripe/orders/${order.id}/cancel`;
    expect((await customer.post(endpoint).set(ADMIN_ORIGIN)).status).toBe(400);
    expect((await customer.post(endpoint).set({ ...ADMIN_ORIGIN, Origin: "https://untrusted.example" })
      .send({ confirmed: true })).status).toBe(403);
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 2 });

    const unpaid = { payment_status: "unpaid", payment_intent: null };
    stripe.checkout.sessions.retrieve.mockResolvedValueOnce(sessionFor(order, { ...unpaid, status: "open" }));
    stripe.checkout.sessions.expire.mockResolvedValueOnce(sessionFor(order, { ...unpaid, status: "expired" }));
    expect((await customer.post(endpoint).set(ADMIN_ORIGIN).send({ confirmed: true })).status).toBe(204);
    expect(stripe.checkout.sessions.expire).toHaveBeenCalledWith(order.stripeSessionId);
    expect((await Order.findById(order.id)).status).toBe("cancelled");
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 0 });
  });

  function paidSessionFor(order, overrides = {}) {
    return sessionFor(order, {
      payment_intent: {
        id: "pi_test", status: "succeeded", livemode: false,
        amount_received: order.totalAmount, currency: order.currency
      },
      ...overrides
    });
  }

  test("recovers a missed webhook from Stripe and makes subsequent recovery or webhook delivery a no-op", async () => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    const path = `/api/stripe/orders/${order.id}/reconcile`;
    stripe.checkout.sessions.retrieve.mockResolvedValueOnce(paidSessionFor(order));

    const recovered = await customer.post(path).send({ sessionId: "cs_untrusted" });
    expect(recovered.status).toBe(200);
    expect(recovered.body).toMatchObject({ orderId: order.id, status: "paid", totalAmount: 2500 });
    expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledWith(
      order.stripeSessionId, { expand: ["payment_intent"] }, expect.any(Object)
    );
    expect((await customer.post(path)).body.status).toBe("paid");
    expect((await webhook(order)).status).toBe(200);
    expect(stripe.checkout.sessions.retrieve).toHaveBeenCalledTimes(1);
    expect(await Product.findById(product.id)).toMatchObject({ stock: 2, reservedStock: 0 });
  });

  test("concurrent reconciliation and webhook fulfillment decrement inventory once", async () => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    let releaseStripe;
    let markRetrieving;
    const retrieving = new Promise(resolve => { markRetrieving = resolve; });
    stripe.checkout.sessions.retrieve.mockImplementationOnce(() => new Promise(resolve => {
      releaseStripe = () => resolve(paidSessionFor(order));
      markRetrieving();
    }));
    const reconciling = customer.post(`/api/stripe/orders/${order.id}/reconcile`).then(response => response);
    await retrieving;

    try {
      expect((await webhook(order)).status).toBe(200);
    } finally {
      releaseStripe();
    }
    expect((await reconciling).body.status).toBe("paid");
    expect(await Product.findById(product.id)).toMatchObject({ stock: 2, reservedStock: 0 });
  });

  test("keeps unpaid orders pending and rejects mismatched Stripe payment details", async () => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    const path = `/api/stripe/orders/${order.id}/reconcile`;
    stripe.checkout.sessions.retrieve.mockResolvedValueOnce(sessionFor(order, {
      payment_status: "unpaid", payment_intent: null
    }));
    expect((await customer.post(path)).body.status).toBe("pending");

    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const overrides of [
        { id: "cs_wrong" }, { metadata: { orderId: "wrong" } },
        { amount_total: 1 }, { currency: "eur" }, { livemode: true },
        { payment_intent: { ...paidSessionFor(order).payment_intent, amount_received: 1 } },
        { payment_intent: { ...paidSessionFor(order).payment_intent, status: "processing" } }
      ]) {
        stripe.checkout.sessions.retrieve.mockResolvedValueOnce(paidSessionFor(order, overrides));
        expect((await customer.post(path)).status).toBe(502);
      }
      stripe.checkout.sessions.retrieve.mockRejectedValueOnce(new Error("Stripe unavailable"));
      expect((await customer.post(path)).status).toBe(502);
    } finally {
      log.mockRestore();
    }
    expect((await Order.findById(order.id)).status).toBe("pending");
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 2 });
  });

  test("recovery defaults to dry-run and applies an expired reservation exactly once", async () => {
    const { recoverOrder } = require("../server/reconcileOrder");
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    stripe.checkout.sessions.retrieve.mockResolvedValue(sessionFor(order, {
      status: "expired", payment_status: "unpaid", payment_intent: null
    }));
    expect(await recoverOrder(order.id)).toMatchObject({
      dryRun: true, currentStatus: "pending", reconciledStatus: "cancelled"
    });
    expect((await Order.findById(order.id)).status).toBe("pending");
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 2 });

    const path = `/api/stripe/orders/${order.id}/reconcile`;
    const results = await Promise.all([recoverOrder(order.id, { apply: true }), customer.post(path)]);
    expect(results[0]).toMatchObject({ dryRun: false, reconciledStatus: "cancelled" });
    expect(results[1].body.status).toBe("cancelled");
    expect((await customer.post(path)).body.status).toBe("cancelled");
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 0 });
  });

  test("releases a missed asynchronous failure only with matching Stripe evidence and an unpaid intent", async () => {
    const { body } = await checkout();
    const order = await Order.findById(body.orderId);
    const path = `/api/stripe/orders/${order.id}/reconcile`;
    const intent = { id: "pi_test", status: "requires_payment_method", livemode: false, currency: "usd", amount_received: 0 };
    const session = sessionFor(order, { payment_status: "unpaid", payment_intent: intent });
    const failure = {
      type: "checkout.session.async_payment_failed", livemode: false,
      data: { object: sessionFor(order, { payment_status: "unpaid" }) }
    };
    stripe.checkout.sessions.retrieve.mockResolvedValueOnce({
      ...session, payment_intent: { ...intent, status: "processing" }
    });
    expect((await customer.post(path)).body.status).toBe("pending");
    expect(stripe.events.list).not.toHaveBeenCalled();

    stripe.checkout.sessions.retrieve.mockResolvedValue(session);
    stripe.events.list.mockResolvedValueOnce({ data: [{
      ...failure, data: { object: { ...failure.data.object, id: "cs_wrong" } }
    }], has_more: false });
    expect((await customer.post(path)).body.status).toBe("pending");
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 2 });

    stripe.events.list.mockResolvedValueOnce({ data: [failure], has_more: false });
    expect((await customer.post(path)).body.status).toBe("failed");
    expect((await webhook(order, failure.type, { payment_status: "unpaid" })).status).toBe(200);
    expect(await Product.findById(product.id)).toMatchObject({ stock: 4, reservedStock: 0 });
  });

  test("only the authenticated owner can view or cancel an order", async () => {
    const { body } = await checkout();
    const path = `/api/stripe/orders/${body.orderId}`;
    const other = request.agent(app);
    await signup(other, { username: "other", email: "other@example.test" });
    expect((await request(app).get(path)).status).toBe(401);
    expect((await other.get(path)).status).toBe(404);
    expect((await other.post(`${path}/cancel`)).status).toBe(404);
    expect((await request(app).post(`${path}/reconcile`)).status).toBe(401);
    expect((await other.post(`${path}/reconcile`)).status).toBe(404);
    expect(stripe.checkout.sessions.retrieve).not.toHaveBeenCalled();
    const result = await customer.get(path);
    expect(result.status).toBe(200);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.body).toMatchObject({ orderId: body.orderId, status: "pending", totalAmount: 2500 });
    expect(result.body).not.toHaveProperty("stripeSessionId");
  });
});


test("removes the destructive vet reset while retaining the candidate importer and product seed", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const server = path.join(__dirname, "../server");
  expect(fs.existsSync(path.join(server, "seed.js"))).toBe(false);
  expect(fs.existsSync(path.join(server, "importVets.js"))).toBe(true);
  expect(typeof seedProducts).toBe("function");
});
