const { assertScopedAccess, scopedClient, validateAndPrepare } = require("../server/isolateDevDatabase");

test("requires the named namespace and rejects a Production URI as a development target", () => {
  expect(() => scopedClient("mongodb://localhost:27017/test", "pawaid_dev")).toThrow("pawaid_dev");
  expect(scopedClient("mongodb://localhost:27017/pawaid_dev", "pawaid_dev").db().databaseName).toBe("pawaid_dev");
});

test("resets holds without changing stock and flags catalog data that could fail indexing", () => {
  const first = { normalizedName: "dog food", stock: 8, reservedStock: 3, price: 4 };
  const second = { normalizedName: "dog food", stock: null, price: 1 };
  const vet = { location: { coordinates: [] }, confirmations: 12 };
  const badVet = { location: { type: "Point", coordinates: [0, 100] } };
  expect(validateAndPrepare({ products: [first, second], vets: [vet, badVet] })).toMatchObject({
    duplicateNormalizedNames: 1, invalidVetLocations: 1, invalidProductStock: 0
  });
  expect(first).toMatchObject({ stock: 8, reservedStock: 0 });
  expect(second).toMatchObject({ stock: null, reservedStock: 0 });
  expect(vet).toEqual({ confirmations: 0 });
});

test("refuses cross-database privileges and source write privileges", async () => {
  const fakeClient = privileges => ({
    db: () => ({ command: async () => ({ authInfo: { authenticatedUserPrivileges: privileges } }) })
  });
  const reader = {
    resource: { db: "test", collection: "vets" },
    actions: ["changeStream", "collStats", "dbHash", "dbStats", "find", "killCursors",
      "listCollections", "listIndexes", "listSearchIndexes", "planCacheRead"]
  };
  await expect(assertScopedAccess(fakeClient([reader]), "test", ["vets", "products"])).resolves.toBeUndefined();
  await expect(assertScopedAccess(fakeClient([reader]), "pawaid_dev")).rejects.toThrow("pawaid_dev");
  await expect(assertScopedAccess(fakeClient([{ ...reader, actions: ["insert"] }]), "test", ["vets", "products"]))
    .rejects.toThrow("catalog reads");
});
