# PawAid

PawAid is a web application that helps pet owners find affordable veterinary care and shop for basic pet supplies. It was developed as a senior capstone project for CISC 4900 at Brooklyn College in Fall 2026.

**Live demo:** https://pawaid-one.vercel.app/

## Features

- **Veterinary directory:** Search approved listings by ZIP code or service. Use browser location to find listings within a selected radius. Listing details include contact information, available services, and verification status when available.
- **Listing moderation:** Visitors can submit listings for review. Administrators can approve, edit, remove, and restore listings through a dedicated dashboard.
- **Pet Essentials:** Browse products by category, check stock, and add items to a cart. Guest carts and signed-in customer carts are stored separately.
- **Checkout and order confirmation:** Signed-in customers can complete a Stripe sandbox checkout. PawAid verifies payment server-side, updates inventory, and removes the purchased quantities from the cart after confirmation.

Checkout uses Stripe test mode and does not process real charges.

## Technology Stack

| Component | Technology |
| --- | --- |
| Frontend | HTML, CSS, and JavaScript |
| Backend | Node.js and Express |
| Database | MongoDB Atlas and Mongoose |
| Authentication | bcrypt password hashing and JWT sessions in HttpOnly cookies |
| Payments | Stripe Checkout and signed webhooks |
| Testing | Jest, Supertest, and MongoDB Memory Server |
| Hosting | Vercel |

## Local Setup

**Requirements:** Node.js 24.x, npm, a development MongoDB replica set or Atlas database, and a Stripe sandbox for checkout testing.

```sh
git clone https://github.com/jyo-thi3143/pawAid.git
cd pawAid
npm ci
```

Create a `.env` file in the project root with the following variables. Replace the placeholders with your own development values.

| Variable | Purpose |
| --- | --- |
| `MONGO_URI` | MongoDB connection URI for the development database |
| `CLIENT_URL` | Local application origin, typically `http://localhost:5001` |
| `JWT_SECRET` | Signing secret for customer sessions |
| `ADMIN_JWT_SECRET` | Separate signing secret for administrator sessions |
| `ADMIN_USERNAME` | Local administrator username |
| `ADMIN_PASSWORD_HASH` | Bcrypt hash of the administrator password |
| `STRIPE_SECRET_KEY` | Stripe sandbox API key |
| `STRIPE_WEBHOOK_SECRET` | Stripe CLI signing secret for local webhooks |

Keep `.env` out of version control. Use a separate development database and credentials for local testing.

Start the server:

```sh
npm run dev
```

Open `http://localhost:5001` for the public application or `http://localhost:5001/admin.html` for the administrator dashboard.

For Stripe CLI setup, development catalog initialization, and Vercel configuration, see the [capstone handoff](docs/capstone-handoff.md).

## Testing

```sh
npm test
```

The automated suite uses an isolated MongoDB replica set and mocked Stripe API calls. It covers customer and administrator authentication, listing visibility and moderation, checkout and webhook verification, inventory updates, and cart behavior.

## Repository Structure

| Path | Contents |
| --- | --- |
| `client/` | Public website, Pet Essentials storefront, and administrator dashboard |
| `server/` | Express routes, authentication, database models, and payment services |
| `test/` | Automated API, checkout, and browser logic tests |
| `docs/` | Deployment, database isolation, and capstone documentation |

## Project Information

**Author:** JYO  
**Course:** CISC 4900, Brooklyn College  
**Term:** Fall 2026

AI-assisted coding tools, including GitHub Copilot, were used during development. Suggestions were reviewed and tested before incorporation.

Third-party license information is available in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
