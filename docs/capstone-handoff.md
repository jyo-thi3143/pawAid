# PawAid capstone handoff

## Local checklist

Use a disposable MongoDB replica set or a separate Atlas development database. The automated suite starts its own replica set and mocks Stripe API calls.

1. From the project root, verify Node 24.x and install the locked dependencies.

   ```sh
   node --version
   npm ci
   npm test
   npm audit
   npm audit --omit=dev
   git check-ignore -v .env
   git ls-files -- .env
   ```

   The last command should print nothing. The audited lockfile has no reported production advisories. See the dependency review below for the remaining development findings.

2. In the local ignored `.env`, set `MONGO_URI` to the development database, `CLIENT_URL=http://localhost:5001`, `JWT_SECRET` and a distinct `ADMIN_JWT_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH` (a bcrypt hash), and the sandbox `STRIPE_SECRET_KEY`. Keep all credentials server-side and use independent secrets for each environment.
3. Sign in to the same Stripe sandbox as the key. Start the listener and use the signing secret it prints as the local `STRIPE_WEBHOOK_SECRET`.

   ```sh
   stripe login
   stripe listen \
     --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired \
     --forward-to http://localhost:5001/api/stripe/webhook
   ```

4. From another terminal, seed Pet Essentials only if the disposable catalog is empty, then start the server.

   ```sh
   node server/seedProducts.js
   PORT=5001 NODE_ENV=development npm start
   ```

5. Visit `http://localhost:5001` and `http://localhost:5001/admin.html`. Verify signup, login, logout, ZIP/service and nearby search, listing submission and moderation, product filtering, and a cart for two separate accounts. In Stripe Checkout, use the sandbox card `4242 4242 4242 4242`, a future expiry, and any three-digit CVC. Verify the webhook returns a successful response, the order shows Paid, and inventory and the correct cart update once.
6. For a separate sandbox checkout, select Stripe’s back link. Confirm PawAid displays payment status without cancelling the session. Click **Cancel checkout**, then confirm the order status updates and the cart stays intact. Verify the existing checkout URL can be resumed after a repeated request while it is still open.

## Vercel checklist after approval

1. Use the remediated lockfile, rerun both audits and the full suite after any lockfile changes, and verify the same Node major in the build and function. Node 24.x is the local verification baseline and a Vercel project setting. The repository currently does not pin it.
2. In Vercel Preview, set `MONGO_URI`, `JWT_SECRET`, `ADMIN_JWT_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `CLIENT_URL`. Use the exact HTTPS storefront origin for `CLIENT_URL` and a replica set or sharded database reachable by Vercel. The admin secret must differ from the customer secret. Keep Stripe in sandbox mode. Existing bearer tokens and cookies issued before JWT audiences require a fresh sign-in.
3. In the target database, inspect the existing indexes in Atlas or with these read-only commands. If automatic indexing is disabled, have the database operator provision any missing required indexes after verifying the target and checking for conflicting data.

   ```javascript
   db.authratelimits.getIndexes()
   db.orders.getIndexes()
   ```

   | Collection | Required indexes |
   |---|---|
   | `authratelimits` | Unique `_id`, plus `{ expiresAt: 1 }` with `expireAfterSeconds: 0`. |
   | `orders` | Sparse unique `{ stripeSessionId: 1 }`; unique `{ userId: 1, attemptId: 1 }` partial on `{ attemptId: { $exists: true } }`; unique `{ userId: 1, status: 1 }` partial on `{ status: "pending", attemptId: { $exists: true } }`. |

   The app database user needs access to both collections. The limiter uses the time-window key to enforce quotas independently of background TTL deletion. Existing orders without attempt IDs are excluded from the two partial indexes; pending legacy orders can still block new attempts until resolved.
4. Register the Preview HTTPS `/api/stripe/webhook` endpoint with the four events in the local command. Use that endpoint's signing secret in Vercel. If Deployment Protection is enabled, make the webhook reachable through an approved bypass. Apply environment changes through a new Preview deployment.
5. Verify that `/`, `/admin.html`, JavaScript, CSS, and images load. Check that an unknown `/api/...` URL returns JSON `404`, an admin login sets an HttpOnly Secure cookie, protected mutations reject a foreign origin, and customer cookies expire on both paths at logout. Repeat the sandbox purchase and explicit cancellation checks. Use Stripe's delivery log to confirm webhook delivery. Validate rate limits and the order indexes in Preview before repeating the configuration checks in Production.

References: [Vercel Node runtimes](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions), [Vercel environments](https://vercel.com/docs/deployments/environments), [Vercel Deployment Protection](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection), [Stripe webhooks](https://docs.stripe.com/webhooks), [MongoDB transactions](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/).

## Concurrent listing submissions

The public create route checks the normalized input fields with `findOne()` and then inserts in a separate operation. Two concurrent requests can both observe no match and insert. The importer has separate exact and fuzzy checks, and the admin editor can also change the fields that identify a listing.

A safe future rollout is to agree on a canonical identity for fixed locations and explicitly define a separate policy for mobile and service-area records. Run a read-only dry report grouping records by the proposed key. Review collisions, including legitimate branches at shared addresses and deleted listings, without applying fuzzy matches automatically. Rehearse an approved backfill and unique-index rollout on a disposable copy, including edits and importer paths. Once collisions have been reviewed, use a database-enforced unique canonical key and map duplicate-key errors to HTTP `409`. Phase 3 leaves all records and vet indexes untouched. [MongoDB unique indexes](https://www.mongodb.com/docs/manual/core/index-unique/)

## Dependency review

The audits below count affected package entries, including packages that inherit findings through dependency chains.

| Audit | Before | After |
|---|---|---|
| `npm audit` | 24 (3 critical, 2 high, 19 moderate) | 19 (all moderate) |
| `npm audit --omit=dev` | 4 (3 critical, 1 high) | 0 |

Express remains at 5.2.1. Its existing `body-parser ^2.2.1` and `proxy-addr ^2.0.7` ranges accept the patched versions, so Express 5.3.0 was unnecessary. Mongoose 9.13.0 is the first release in the existing major with the required `mongodb ~7.9` range; the 9.12 line resolves MongoDB 7.8 and would retain the OIDC advisory. The MongoDB test harness still uses its separate 7.10.0 driver. The lockfile uses the minimum patched `brace-expansion` release without adding a direct dependency or persistent override.

| Package | Chain | Installed version before → after | PawAid applicability |
|---|---|---|---|
| `mongoose` | Production direct | 9.3.3 → 9.13.0 | Mongoose's filter, projection, and update casting are relevant to database reads and writes. PawAid uses field allowlists and builds its own query operators; it does not accept arbitrary filters or projections. The patched package removes the vulnerable behavior at the dependency level. |
| `mongodb` | Production through Mongoose | 7.1.1 → 7.9.1 | SRV validation is relevant to Atlas SRV connections. The timeout advisory concerns reply handling inside the driver. PawAid does not configure the OIDC callback path in application code. |
| `body-parser` | Production through Express | 2.2.2 → 2.4.0 | Express uses this package for public JSON bodies and raw Stripe webhook bodies. The compressed-input finding affects parser availability; the invalid-limit advisory requires an invalid limit configuration. |
| `proxy-addr` | Production through Express | 2.0.7 → 2.0.8 | The advisory concerns applications that configure trusted proxy subnets. PawAid does not enable Express trust proxy and uses Vercel's client-IP header or the socket for rate limiting. |
| `brace-expansion` | Development through minimatch | 5.0.5 → 5.0.12 | Brace expansion is used in tooling rather than by the public API. This patch addresses the audit's high-severity glob expansion findings within the parent's existing range. |
| `glob` | Development through Jest and test-exclude | 13.0.7 and 10.5.0 | Remaining issues affect filesystem traversal and ignore-pattern handling in tooling. |
| `minimatch` | Development through glob, test-exclude, and nodemon | 10.2.5 and 9.0.9 | Remaining issues affect glob matching and are not in the production install graph. |

The 19 remaining moderate package entries originate with the glob and minimatch advisories. Patched releases are outside the current parent ranges. A temporary audit of npm's suggested Jest 30.4.2 and nodemon 3.1.11 downgrades still reported 18 moderate entries and would roll both direct dependencies below their declared minimums. Keep the current toolchain until parent packages adopt compatible fixes. Keep development dependencies out of the deployed runtime.

The following affected ranges are the npm advisory ranges reported for this dependency tree. A package may have multiple advisories.

| Package | Advisory and affected range |
|---|---|
| `mongoose` | [GHSA-664h-wqgq-64gw](https://github.com/advisories/GHSA-664h-wqgq-64gw) · `>=9.0.0 <9.7.2` |
| `mongoose` | [GHSA-gg4r-jv3p-qx3c](https://github.com/advisories/GHSA-gg4r-jv3p-qx3c) · `>=9.0.0 <9.11.4` |
| `mongoose` | [GHSA-pcrw-h46h-c93h](https://github.com/advisories/GHSA-pcrw-h46h-c93h) · `>=9.0.0 <9.9.2` |
| `mongoose` | [GHSA-wr5m-5jph-8m96](https://github.com/advisories/GHSA-wr5m-5jph-8m96) · `>=9.0.0 <9.11.4` |
| `mongoose` | [GHSA-8332-j7wj-wjw4](https://github.com/advisories/GHSA-8332-j7wj-wjw4) · `>=9.0.0 <9.11.4` |
| `mongoose` | [GHSA-6972-9mcm-vhwj](https://github.com/advisories/GHSA-6972-9mcm-vhwj) · `>=9.0.0 <9.11.4` |
| `mongoose` | [GHSA-25v4-hrwm-qj9f](https://github.com/advisories/GHSA-25v4-hrwm-qj9f) · `>=9.0.0 <9.12.2` |
| `mongoose` | [GHSA-xfcm-rmv3-crmq](https://github.com/advisories/GHSA-xfcm-rmv3-crmq) · `>=9.0.0 <9.12.2` |
| `mongoose` | [GHSA-5554-xpxf-j3jr](https://github.com/advisories/GHSA-5554-xpxf-j3jr) · `>=9.0.0-rc0 <9.12.2` |
| `mongodb` | [GHSA-qmhq-mh7j-xr7c](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c) · `>=3.3.3 <7.8.0` |
| `mongodb` | [GHSA-77w5-j825-v4qm](https://github.com/advisories/GHSA-77w5-j825-v4qm) · `>=7.0.0 <7.8.0` |
| `mongodb` | [GHSA-c5cf-gf4q-92vj](https://github.com/advisories/GHSA-c5cf-gf4q-92vj) · `>=6.7.0 <7.9.0` |
| `body-parser` | [GHSA-v422-hmwv-36x6](https://github.com/advisories/GHSA-v422-hmwv-36x6) · `>=2.0.0 <2.3.0` |
| `body-parser` | [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828) · `>=2.0.0 <2.4.0` |
| `proxy-addr` | [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) · `>=1.1.0 <2.0.8` |
| `brace-expansion` | [GHSA-jxxr-4gwj-5jf2](https://github.com/advisories/GHSA-jxxr-4gwj-5jf2) · `>=5.0.0 <5.0.6` |
| `brace-expansion` | [GHSA-3jxr-9vmj-r5cp](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp) · `>=3.0.0 <5.0.7` |
| `brace-expansion` | [GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg) · `>=4.0.0 <5.0.8` |
| `brace-expansion` | [GHSA-rgw5-rvv9-x895](https://github.com/advisories/GHSA-rgw5-rvv9-x895) · `>=4.0.0 <5.0.9` |
| `brace-expansion` | [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr) · `>=4.0.0 <5.0.12` |
| `brace-expansion` | [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) · `>=4.0.0 <5.0.11` |
| `brace-expansion` | [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) · `>=4.0.0 <5.0.10` |
| `glob` | [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) · `>=9.0.0 <13.0.7` |
| `glob` | [GHSA-qxr8-q827-836c](https://github.com/advisories/GHSA-qxr8-q827-836c) · `>=13.0.5 <=14.0.5` |
| `glob` | [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) · `<=14.0.5` |
| `minimatch` | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) · `>=7.0.0 <11.0.1` |
| `minimatch` | [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) · `>=7.4.0 <=11.0.7` |

Node 24.x remains the verification and deployment baseline. Mongoose and the production MongoDB driver still require Node 20.19 or later. No new environment variables, migrations, or index changes are needed for these dependency updates. The API tests supply Node’s OS adapter explicitly for the driver handshake in Jest. Regular Node startup uses the default adapter. [MongoDB driver Jest compatibility](https://jira.mongodb.org/browse/NODE-7832)

## Implemented algorithms and data structures

These are estimates for the app's operations. Database query plans, remote service latency, and browser rendering can change actual costs.

| Code | Purpose and data structure | Estimated complexity |
|---|---|---|
| `server/routes/vets.js` and `server/models/Vet.js` | MongoDB filtering and descending date sort for the directory. Nearby search uses GeoJSON Points, a `2dsphere` index, radius-limited `$geoNear`, distance conversion and a final distance sort. | Ordinary query can scan O(N) without a suitable filter index and sort K matches in O(K log K). Spatial lookup is query-plan dependent; distance conversion is O(K) and the explicit final sort is O(K log K). |
| `client/app.js` | Vet results use an array and page slices; product rendering maps and filters a catalog array. A category Set removes duplicate categories before sorting. A request version rejects stale vet responses. | O(P) to render a vet page of size P; O(N + P) for a product page from N products; category collection O(N + C log C) for C categories. Request-version checks are O(1) each. |
| `server/importVets.js` | Exact normalized composite keys and sequential duplicate scans. Fuzzy comparison uses Levenshtein dynamic programming with two rows and locality/address/phone heuristics. | For two names of lengths A and B, edit distance is O(A × B) time and O(B) auxiliary space. For M candidates and up to N existing or newly accepted records, duplicate scanning is O(M × N × (L + A × B)) worst case with L normalized input length. |
| `server/routes/stripe.js`, `server/models/Order.js`, and `server/services/stripeOrders.js` | Map of product IDs to quantities, deterministic sort, fixed Stripe idempotency keys, unique attempt/active-order indexes, conditional MongoDB transactions, and verified event membership in a Set. Reconciliation searches at most three Stripe event pages. | Expected O(I) for cart validation and Map operations, O(I log I) to sort I order lines, and O(I) guarded inventory updates per reservation or settlement attempt, excluding database and Stripe service time. Event type membership is expected O(1). |
| `client/cart.js` | Per-account cart objects, product-keyed arrays of quantity batches, and attempt-keyed snapshots. Checkout records batch IDs so fulfillment removes only matching units. Web Locks serialize supported browsers’ storage writes. | Quantity and snapshot scans are O(B) for B batches in the cart. Settlement scans the order lines and their matching batches. Reading or saving the shared storage document is O(S) in serialized size. |
| `server/middleware/authRateLimit.js` and `server/models/AuthRateLimit.js` | Fixed time-window counters keyed by HMAC of route scope, client IP, and window. A MongoDB atomic increment and an expiry index support shared limits. | O(L) to hash L bytes and one indexed counter write per request in the usual path, approximately O(log W) for W counter entries. |
| `server/routes/auth.js`, `server/auth.js`, `server/admin.js`, and `server/routes/stripe.js` | bcrypt password hashing/comparison, HS256 JWTs with distinct audiences, linear cookie-header parsing, and Stripe SDK verification over the raw webhook payload. | bcrypt work grows approximately as O(2^c) for cost c. HMAC signing, signature verification, and header scanning are linear in the token, payload, or header length respectively. |
| `server/seedProducts.js` | A Set detects repeated normalized product names before indexed catalog upserts. Existing stocked records are preserved. | Expected O(N) normalization and Set work for N bounded-size records, plus indexed upsert and stock initialization operations per product. |

## One-time development database isolation

The bootstrap copies from `test` to `pawaid_dev` on Cluster0. Before applying it, use Atlas **Database & Network Access → Database Users → Add New Database User** to create two separate, Cluster0-scoped accounts. Use **Specific Privileges** for read/write access to `pawaid_dev` only. For the temporary source user, grant read access to `test.vets` and `test.products` only. Save their URIs with explicit database paths under `PAWAID_DEV_MONGO_URI` and `PAWAID_SOURCE_MONGO_URI` in the ignored local `.env`. Keep the original `MONGO_URI` until verification passes.

Run these commands from the project root:

```sh
node server/isolateDevDatabase.js --dry-run
node server/isolateDevDatabase.js --apply
node server/isolateDevDatabase.js --verify
node server/isolateDevDatabase.js --switch-local
node server/isolateDevDatabase.js --verify-app
```

The dry run works with the existing local source configuration when no temporary credentials exist. The apply command requires both scoped users, checks that the connections identify the same cluster, and refuses a populated development target. It copies only approved, non-deleted listings and catalog products, preserves their IDs and physical stock, and initializes all product reservations and vet confirmation counts to zero. A single transaction copies the two collections. It then initializes the current Mongoose indexes on the development database and verifies all counts, including empty user, order, report, and auth counter collections. If index initialization fails after the copy commits, use `--init-indexes` and `--verify` before switching local settings.

Keep the application stopped during bootstrap. After verifying the local app, remove `PAWAID_SOURCE_MONGO_URI` from local settings and remove or allow expiry of the temporary Atlas source user. Use the development URI for Vercel **Preview only**. Leave Production’s value and deployments in place.
