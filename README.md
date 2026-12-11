
# PawAid 🐾
A web app that helps low-income pet owners find affordable or free vet services.
## Live App
👉 👉 https://pawaid-qjk4.vercel.app/

## Features

- Search veterinary listings by ZIP code
- Filter listings by veterinary service
- Submit new veterinary listings
- Admin review and approval
- Edit and delete listings through the admin portal
- Duplicate listing checks
- API support for community confirmations and reports

## Technologies

- HTML, CSS, JavaScript — Frontend
- Node.js — Server-side JavaScript runtime
- Express.js — Backend API and routing
- MongoDB — Database
- Mongoose — Database modeling and validation
- Nodemon — Development tool
- Git/GitHub — Version control
- Vercel — Deployment

These tools were selected because they support the project's frontend, REST API, database, version control, and deployment requirements.


## How to Run

1. Clone the repository.

2. Install the dependencies:

   ```bash
   npm install
   ```

3. Create a `.env` file in the project root and add your MongoDB connection string:

   ```env
   MONGO_URI=your_mongodb_connection_string
   ```

   Replace the placeholder with your own MongoDB connection string.

   **Note:** Do not share or commit your `.env` file because it contains private credentials.

4. Start the development server:

   ```bash
   npm run dev
   ```

5. Visit:

   `http://localhost:5001`

## API Routes
| Method | URL | What it does |
|--------|-----|--------------|
| GET | /api/vets | Get all listings |
| GET | /api/vets/:id | Get one listing |
| POST | /api/vets | Add a listing |
| PUT | /api/vets/:id | Update a listing |
| DELETE | /api/vets/:id | Delete a listing |

## Project Status
The core application functionality has been implemented, including veterinary listing submission, search and filtering, admin review, duplicate prevention, and community feedback.
Current development focuses on:
- Verifying real veterinary service information
- Geolocation and distance-based search
- Admin authentication and API security
- Automated testing
- Stronger input validation
- Accessibility and UI improvements

## AI Tools Used
GitHub Copilot was used during development as an AI-assisted coding tool. Copilot instructions were included in the repository to provide project-specific context and guidelines.

AI assistance was used to support coding, explain code, troubleshoot issues, and suggest implementation approaches. Suggestions were reviewed and tested before being incorporated into the project.

## Third-Party Libraries
PawAid uses open-source packages listed in package.json. Their licenses and usage terms should be followed according to their respective licenses.

## Author
JYO - CISC 4900, Brooklyn College, Fall 2026

## Checkout reservation recovery

Use a development or authorized operations database and the Stripe sandbox key belonging to the order. Preview the result for one order before applying it:

```sh
node server/reconcileOrder.js <order-id>
node server/reconcileOrder.js <order-id> --apply
```

The first command reads MongoDB and Stripe and reports the current and proposed order status without writes. Run the second command only after verifying the database target and proposed status. It checks Stripe again and applies the same transaction used by checkout reconciliation. Repeating a completed recovery leaves stock unchanged. The command does not create a payment or expire a Stripe session.

Open and processing payments retain their reservations. For a completed, unpaid session with a PaymentIntent that requires a payment method, recovery requires the matching Stripe asynchronous failure event. If Stripe no longer retains the event, or it falls outside the bounded event lookup, the order remains pending. Use the sandbox dashboard and webhook delivery history to investigate.

## Authentication attempt limits

Admin login and signup allow five attempts each per IP per 15-minute window. User login allows ten. MongoDB stores shared counters in `authratelimits`, using the built-in unique `_id` index. Mongoose creates the `expiresAt` TTL index automatically when automatic index creation is enabled. If indexes are managed separately, create `{ expiresAt: 1 }` with `expireAfterSeconds: 0`. The database user needs access to read and write the counter collection.

## Manual Pet Essentials inventory in MongoDB Atlas

Use Atlas to add or edit product records with a unique `normalizedName`, a supported category, an HTTP(S) image URL, and a valid price. Use whole, non-negative counts for stock. The storefront treats a missing or null stock count as unavailable.

- `stock` is the physical quantity still on hand. It includes units currently held for unpaid checkouts.
- `reservedStock` is the quantity held by pending checkout. Leave this field to PawAid's checkout and recovery code.
- Available inventory is `stock - reservedStock`, with a display floor of zero. A paid order decrements both values. Expiration or terminal payment failure decrements only the reservation.

When adding stock, increase the physical count. When correcting it downward, keep `stock` at least as high as `reservedStock` and avoid editing stock during an active settlement. Set `isActive: false` to hide a product and prevent new reservations. Keep the record while any reservation or order can still reference it. Prefer deactivation for retired products so historical references remain intact. Use the reconciliation command to resolve stale holds.

## Phase 2 deployment setup

- Configure a distinct, strong `ADMIN_JWT_SECRET` for the server in each Vercel environment and local development. Existing admin bearer tokens and pre-audience customer cookies require a new sign-in.
- Verify the indexes in `orders` are built before enabling checkout, especially if automatic indexing is disabled. Both are unique. The `{ userId: 1, attemptId: 1 }` index is partial on `{ attemptId: { $exists: true } }`. The `{ userId: 1, status: 1 }` index is partial on `{ status: "pending", attemptId: { $exists: true } }`. Existing orders without an attempt ID are excluded from these indexes, but any existing pending order still blocks a new attempt for that customer until resolved.
- The site and API use the same origin. Keep Stripe `CLIENT_URL` set to the storefront origin. Public vet writes reuse the Phase 1 counter collection and allow 10 submissions, 30 confirmations, and 10 reports per IP per 15 minutes.
- The new cart stores guest quantities separately from each account. Explicit login or signup transfers the current guest cart once. The old shared cart cannot be attributed safely to an account, so it is left untouched. Orders created before attempt tracking still display their confirmation without modifying the new cart.

For deployment verification, dependency findings, and the implemented algorithms, see the [capstone handoff](docs/capstone-handoff.md).
