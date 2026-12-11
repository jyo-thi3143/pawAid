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

   The last command should print nothing. The audited lockfile currently reports advisories. See the dependency review below.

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

1. Review the production dependency fixes below, rerun both audits and the full suite after any lockfile changes, and verify the same Node major in the build and function. Node 24.x is the local verification baseline and a Vercel project setting. The repository currently does not pin it.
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

`npm audit` reported 24 affected package entries: 3 critical, 2 high, and 19 moderate. `npm audit --omit=dev` reported 4 entries: 3 critical and 1 high. These are package entries, including dependency chains, rather than 24 independent security defects. No packages were upgraded.

| Scope | Findings | Recommended compatible path |
|---|---|---|
| Production | Critical entries for `mongoose`, `mongodb`, and `proxy-addr`; high for `body-parser`. | Test Mongoose `9.13.4` within the existing 9.x range and verify the new lock resolves MongoDB driver `7.9.0` or later in the supported range. Test Express `5.3.0` and verify `body-parser >=2.4.0` and `proxy-addr >=2.0.8` actually resolve before re-auditing. |
| Development only | One high `brace-expansion` entry and 19 moderate entries in the Jest, glob/minimatch, coverage, and nodemon chains. | Test a scoped same-major resolution for `brace-expansion >=5.0.12`. Prefer supported parent-package updates for glob/minimatch. npm proposes Jest `30.4.2` and nodemon `3.1.11` outside the declared ranges, so review and test those downgrade candidates separately if patched parent resolutions are unavailable. Avoid forcing a transitive major version. |

References: [MongoDB driver advisory](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c), [Mongoose advisory](https://github.com/advisories/GHSA-pcrw-h46h-c93h), [proxy-addr advisory](https://github.com/advisories/GHSA-jqcg-44mw-7w3h), [body-parser advisory](https://github.com/advisories/GHSA-27r3-jxmh-p828).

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
