# CasaLuxe - Ecommerce Backend (Furniture & Home Decor)

REST API for a furniture and home decor store with an IKEA-style storefront layout. The catalog has 10 room categories, 79 products, and 5 collections (season, common decor, price, trends, traditional Filipino).
The API sends ready-to-render page sections (hero, category tiles, product shelves, filters, variants, cart, checkout), so the frontend only needs to display the data.

## Tech stack

- Node.js 22.5+ (uses the built-in `node:sqlite` module, no database server needed)
- Express 5
- SQLite database file at `data/shop.db` (created and seeded on first run)
- No frontend framework. `public/index.html` is a small demo storefront that uses the API.

## Run

```bash
npm install
npm start
```

- API: `http://127.0.0.1:3000/api`
- Demo storefront (IKEA-style layout built from the API): `http://127.0.0.1:3000/`

## Live demo

A hosted copy of the demo runs on Cloudflare Workers with a D1 database. Open the hosted link and log in with the same demo accounts as `npm run demo`:

| Role | Email | Password |
| --- | --- | --- |
| Staff | `staff@casaluxe.test` | `staff1234` |
| Customer | `ana@casaluxe.test` | `ana12345` |

The live demo starts with the same 5 demo orders (pending, confirmed, shipped, delivered, cancelled). Accounts, carts and orders made there stay in its database.

How the live demo is built:
- `src/server.js` is still the main backend for local use, tests and your presentation. It uses Node.js, Express and SQLite.
- `worker/app.js` is the same API written for Cloudflare Workers, with D1 in place of SQLite. It serves the same storefront from `public/`. The seed data comes from `src/seed-data.js`.
- `npm run build:worker` joins the seed data and `worker/app.js` into `worker/dist/index.js` (one file, no imports).
- `site-manifest.json` tells the hosting which file to deploy and which folder holds the storefront.
- On the first request the Worker creates the tables and loads the products, the two demo accounts and the demo orders.
- The live demo has no register limit. The login limit (5 wrong passwords) is kept in memory per server instance.
- Files in `public/` and `worker/` are not needed for the local backend. `npm test` still tests `src/server.js` only.

Host the demo on your own Cloudflare account (optional):

1. Make a free account at https://dash.cloudflare.com and run `npx wrangler login`.
2. Run `npx wrangler d1 create casaluxe-db`. Copy the `database_id` from the output.
3. Put that id in `wrangler.jsonc`, in place of the zero id.
4. Run `npm run build:worker`, then `npx wrangler deploy`.
5. Your demo is at `https://casaluxe.<your-subdomain>.workers.dev`. You can add your own domain later in the Cloudflare dashboard.

Environment variables (optional):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Server port |
| `HOST` | `127.0.0.1` | Bind address |
| `CURRENCY` | `PHP` | Currency code used in API responses |
| `DB_PATH` | `data/shop.db` | SQLite file path |
| `ADMIN_KEY` | empty | Optional extra key for scripted order status changes (`X-Admin-Key`). Staff logins work without it |

Reset the database back to the demo data:

```bash
npm run seed
```

This also removes all accounts, carts and orders.

Reset the database and load presentation demo data (a staff account, a customer account, and one order in each status: pending, confirmed, shipped, delivered, cancelled):

```bash
npm run demo
```

The script prints the login details:

| Role | Email | Password |
| --- | --- | --- |
| Staff | `staff@casaluxe.test` | `staff1234` |
| Customer | `ana@casaluxe.test` | `ana12345` |

These passwords are for the demo only. Do not use them on a public server. `npm run seed` removes the demo accounts and orders again.

Give an account the staff role (use the email of an account that already exists):

```bash
npm run staff -- staff@example.com
```

Staff log in on the same login page as customers. After the role changes, log in again on the storefront. The header then shows a **Staff** link to the staff order page (`#/staff`).

Run the API tests:

```bash
npm test
```

The tests start the app on a free port with a temporary database file. They do not change `data/shop.db`. They cover catalog, product photos, collections, cart, orders, order status and cancel, accounts, login and register limits, and the order access rules. The script exits with code 1 when a check fails.

## API overview

All responses are JSON. Errors use the shape `{ "error": { "message": "...", "details": {...} } }`.
Prices are sent in major units (for example `24990` = 24,990.00) and stored as integer cents in the database.

### Accounts

| Method | Path | Header | Body | Description |
| --- | --- | --- | --- | --- |
| POST | `/api/auth/register` | - | `{ "name": "...", "email": "...", "password": "..." }` | Create an account and log in. Returns `user` and `token` |
| POST | `/api/auth/login` | - | `{ "email": "...", "password": "..." }` | Log in. Returns `user` and `token` |
| POST | `/api/auth/logout` | `Authorization: Bearer <token>` | - | End the current session. Returns `204` |
| GET | `/api/auth/me` | `Authorization: Bearer <token>` | - | The logged-in user |
| GET | `/api/auth/shipping` | `Authorization: Bearer <token>` | - | Read the saved shipping details (`shipping` is `null` if none) |
| PUT | `/api/auth/shipping` | `Authorization: Bearer <token>` | `{ "name": "...", "phone": "...", "address": "...", "city": "...", "postal_code": "...", "country": "..." }` | Save or replace the shipping details (`name` defaults to the account name) |
| DELETE | `/api/auth/shipping` | `Authorization: Bearer <token>` | - | Remove the saved shipping details. Returns `204` |

Notes:
- Each account has a `role`: `customer` or `staff`. New accounts are always `customer`. Register ignores any `role` value in the body. Change the role with `npm run staff -- <email>`. The role is in the `user` object of login, register and `/api/auth/me`.
- Password must be 8 to 200 characters. Name must be 2 to 80 characters. Email is not case-sensitive and must be unique. A duplicate email returns `409`.
- Passwords are hashed with scrypt and a random salt. Plain passwords are never stored.
- The token is valid for 30 days. Only a hash of the token is stored in the `sessions` table.
- To call a protected route, send the header `Authorization: Bearer <token>`.
- Login limit: after 5 wrong passwords, that email gets `429` with the header `Retry-After` and must wait 15 minutes. A correct password also gets `429` during the wait. A correct login clears the count. The limit is kept in memory and resets when the server restarts.
- Register limit: one address can create 20 accounts per hour. More gets `429` with `Retry-After`. The limit is kept in memory and resets when the server restarts.

### Catalog (storefront layout)

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/health` | Health check |
| GET | `/api/home` | Home page in IKEA-style sections: `hero`, `categories` tiles, `collections` tiles, `sections` (featured, new, bestsellers, seasonal, common-decor, trends, filipino-traditional) |
| GET | `/api/categories` | All categories with product counts |
| GET | `/api/categories/:slug` | One category and its products. Accepts the same filters as `/api/products` |
| GET | `/api/products` | Product list. Query: `q`, `category`, `collection`, `color`, `min_price`, `max_price`, `flag` (`featured`/`new`/`bestseller`), `sort`, `page`, `limit` |
| GET | `/api/search/suggestions` | Quick search suggestions for the search box. Query: `q`. Returns top `products`, `categories` and `collections` |
| GET | `/api/products/:slug` | Product detail: description, specs, `variants` (color/size options with own price and stock), `collections`, `related` products |
| GET | `/api/collections` | The 5 catalog collections with product counts |
| GET | `/api/collections/:slug` | One collection and its products. Tag collections take the same query options as `/api/products`. The price collection returns `bands` instead of `items` |
| GET | `/img/products/:file` | Product photos from `public/img/products/` (all 79 products) |
| GET | `/img/:name.svg` | Local SVG images for the hero, category tiles and any product without a photo: `hero.svg`, `cat-<category>.svg`, `<product-slug>.svg` |

### Collections

Collections group products across categories. The 5 collections are:

| Slug | Name | Kind | Content |
| --- | --- | --- | --- |
| `seasonal` | Seasonal Home Decor | tag | Christmas, Holy Week, summer, rainy days (10 products) |
| `common-decor` | Common Home Decor | tag | Normal, everyday decor (17 products) |
| `furniture-by-price` | Furniture by Price | price | Furniture grouped into 4 price bands |
| `trends` | Current Furniture (Trends) | tag | Current, popular furniture pieces (8 products) |
| `filipino-traditional` | Traditional Filipino Furniture & Decor | tag | Acacia and mahogany wood, capiz, rattan, bamboo, woven craft (9 products) |

- Tag collections: `GET /api/collections/:slug` returns `{ collection, items, page, limit, total, total_pages, sort, filters }`, the same list shape as `/api/products`. It takes the same query options as `/api/products`. Filter a product list with `GET /api/products?collection=<slug>`.
- Price collection: `GET /api/collections/furniture-by-price` returns `{ collection, bands, total }`. Each band has `key`, `label`, `min_price`, `max_price`, `total` and `products`. It ignores query options. Bands and their furniture categories are set in `src/seed-data.js`. The price collection has no rows in `product_collections`, so `GET /api/products?collection=furniture-by-price` returns no items.
- Collection definitions and their member product slugs are in `src/seed-data.js`. The home page makes one shelf for each tag collection, in collection order. Product photos are files in `public/img/products/`, set by the `image` field of each product.

Sort values: `popular` (default), `newest`, `price_asc`, `price_desc`, `rating`, `name`, and `relevance` (default when `q` is set).
Product list responses also include `filters.colors` and `filters.price_range` for the filter sidebar.

### Search

The `q` value is split into words. Each word must match one product. A word is checked against the product name, short description, description, material, color, category name, variant options and collection name. Word order does not matter. Search results use `relevance` by default: name matches first, then category, then description. The demo storefront shows live suggestions under the search box while you type.

### Cart

| Method | Path | Body | Description |
| --- | --- | --- | --- |
| POST | `/api/carts` | - | Create a cart. Returns the cart with a UUID `id` |
| GET | `/api/carts/:id` | - | Read the cart with items and totals |
| POST | `/api/carts/:id/items` | `{ "product_id": 1, "variant_id": 3, "quantity": 1 }` | Add an item (`variant_id` and `quantity` are optional) |
| PATCH | `/api/carts/:id/items/:itemId` | `{ "quantity": 2 }` | Change quantity. `0` removes the item |
| DELETE | `/api/carts/:id/items/:itemId` | - | Remove one item |
| DELETE | `/api/carts/:id/items` | - | Remove all items |

The cart stores the product and variant. If the same product and variant are added again, the quantity goes up.
Stock is checked on add and on update.

Delivery methods (add `?delivery=<id>` to a cart route to get the fee and total for that method, default `standard`):

| Id | Label | Fee |
| --- | --- | --- |
| `standard` | Standard delivery (3-5 business days) | 299.00, free from 4,999.00 |
| `express` | Express delivery (1-2 business days) | 599.00 flat |
| `pickup` | Store pickup (ready today) | Free |

The cart response has `delivery_method`, `delivery_label`, `delivery_options` (each with `id`, `label`, `note`, `fee`) and `shipping` and `total` for the selected method. The fees are constants in `src/server.js`.

### Orders

| Method | Path | Header | Body | Description |
| --- | --- | --- | --- | --- |
| POST | `/api/orders` | optional `Authorization: Bearer <token>` | `{ "cart_id": "...", "delivery_method": "standard", "payment_method": "cod", "customer": { "name": "...", "email": "...", "phone": "...", "address": "...", "city": "...", "postal_code": "...", "country": "..." } }` | Place the order |
| GET | `/api/orders` | `Authorization: Bearer <token>` | - | List the logged-in user's orders, newest first (up to 50) |
| GET | `/api/orders/:orderNumber` | optional `Authorization: Bearer <token>` | - | Read one order (for the confirmation page) |
| POST | `/api/orders/:orderNumber/cancel` | optional `Authorization: Bearer <token>` | `{ "email": "..." }` for guest orders | Cancel one order. Puts the items back in stock |
| GET | `/api/staff/orders` | `Authorization: Bearer <staff token>` | - | Staff: list all orders, newest first (up to 100). Optional `?status=pending` |
| PATCH | `/api/orders/:orderNumber/status` | `Authorization: Bearer <staff token>` or `X-Admin-Key: <ADMIN_KEY>` | `{ "status": "shipped" }` | Staff status change |

How accounts and orders work:
- With a valid login token, `POST /api/orders` saves the order with `user_id` set to that account. The order then shows in `GET /api/orders`.
- When logged in, `customer.name` and `customer.email` are optional. They default to the account name and email. `address` and `city` are still required.
- Without a token, checkout still works as a guest order. `user_id` is `null`.
- `GET /api/orders/:orderNumber` works for guest orders. For an order linked to an account, the request needs that account's token (`401` without a token, `403` for another user).

`POST /api/orders` runs in one database transaction. It checks stock again, takes stock out of the product and the variant, saves the order and its items, and empties the cart. The order gets a number like `HH-261216-4821` and starts with status `pending`.

Delivery and payment:
- `delivery_method` is `standard` (default), `express` or `pickup`. The server computes the shipping fee from the method. `shipping_cents` and `total_cents` are stored on the order.
- `payment_method` is `cod` (default, cash on delivery), `card` (credit or debit card) or `gcash`. Card and GCash are demo payments only. No real charge is made.
- The order response has `delivery_method`, `delivery_method_label`, `payment_method` and `payment_method_label`. An unknown method returns `422` with a field message in `error.details`.
- The storefront checkout page has radio choices for delivery and payment. The summary updates when the delivery choice changes.
- The order page has a **Print receipt** button. It prints a receipt with the store name, order number, date, status, delivery method, payment method, address, line items with unit prices, subtotal, shipping and total.
- Old orders get `standard` and `cod` by a database migration.
- Saved shipping details: each account has one record in `saved_shipping` (one row per user, linked by `user_id`). The checkout page fills the form from it when the user is logged in, and shows a "Clear saved details" link. A checked "Save these shipping details for next time" box sends `save_shipping: true`; send `save_shipping: false` to leave the saved details unchanged. The server stores the shipping details in the same transaction as the order.
- The storefront shows a loading state (spinner and "Loading...") while a page loads, and disabled buttons with busy text while a form submits.

Order statuses and moves:

| Status | Meaning | Next status |
| --- | --- | --- |
| `pending` | Order received, waiting for the shop | `confirmed`, `cancelled` |
| `confirmed` | The shop accepted the order | `shipped`, `cancelled` |
| `shipped` | The order is on the way | `delivered` |
| `delivered` | The customer has the order | - |
| `cancelled` | The order is cancelled | - |

- `POST /api/orders/:orderNumber/cancel` cancels an order while it is `pending` or `confirmed`. It sets the status to `cancelled` and puts the items back in stock on the product and the variant. This runs in one transaction. `can_cancel` in the order response is `true` only for these two statuses.
- A linked order can be cancelled only with the owner token (`401` without a token, `403` for another user).
- A guest order needs the email address used for the order in the body: `{ "email": "maria@example.com" }`. The match ignores upper and lower case. A missing email returns `400`. A wrong email returns `403`. A guest can still read the order by number, the same rule as before.
- A `shipped`, `delivered` or `cancelled` order cannot be cancelled (`409`).
- `PATCH /api/orders/:orderNumber/status` moves an order along the paths in the table. Send a staff login token, or the `ADMIN_KEY` value in the `X-Admin-Key` header. No login and no key returns `401`. A customer account without a key returns `403`. A move that is not in the table returns `409`. Cancelling this way also puts the items back in stock. The response includes the order with its new status and `can_cancel`.
- `GET /api/staff/orders` lists the orders of all customers. It needs a staff login (`401` without a login, `403` for a customer account). `?status=` filters by one status. An unknown status returns `422`.
- Staff still use `GET /api/orders` for their own orders. The staff page at `#/staff` shows one row per order with Confirm, Ship, Deliver and Cancel buttons. It shows only the moves that are allowed from the current status.

Example flow with an account:

```bash
# 1. Register (get a token)
curl -X POST http://127.0.0.1:3000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Juan Cruz","email":"juan@example.com","password":"secret123"}'
# 2. Create a cart
curl -X POST http://127.0.0.1:3000/api/carts
# 3. Add a product (variant_id from GET /api/products/:slug)
curl -X POST http://127.0.0.1:3000/api/carts/<cart_id>/items \
  -H "Content-Type: application/json" \
  -d '{"product_id":1,"variant_id":1,"quantity":1}'
# 4. Place the order with the token. Name and email come from the account.
curl -X POST http://127.0.0.1:3000/api/orders \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <token>" \
  -d '{"cart_id":"<cart_id>","customer":{"address":"12 Mabini St","city":"Manila"}}'
# 5. List my orders
curl http://127.0.0.1:3000/api/orders -H "Authorization: Bearer <token>"
```

## IKEA-style layout mapping

| Storefront part | API data |
| --- | --- |
| Top bar + category menu | `GET /api/categories` |
| Collection menu | `GET /api/collections` |
| Hero banner | `home.hero` (`title`, `subtitle`, `cta_label`, `cta_link`, `image_url`) |
| Category tiles | `home.categories` (`image_url`, `name`, `slug`) |
| Product shelves (favourites, new, bestsellers, seasonal, common decor, trends, Filipino traditional) | `home.sections[]` with `title`, `link`, `products[]` |
| Collection tiles and collection page | `home.collections`, `GET /api/collections/:slug`; `#/collection/<slug>` in the demo storefront |
| Category page with filters | `GET /api/categories/:slug` → `items`, `filters`, `total_pages` |
| Product page with options | `GET /api/products/:slug` → `variants` (`color`, `color_hex`, `size`, `price`, `stock`), `collections`, `related` |
| Login and register | `POST /api/auth/login`, `POST /api/auth/register` |
| Cart page | `GET /api/carts/:id` → `items`, `item_count`, `subtotal`, `shipping`, `total` |
| Checkout and confirmation | `POST /api/orders` → `order.order_number`; `GET /api/orders/:orderNumber` |
| Log in / Create account pages | `#/login`, `#/register` in the demo storefront; `POST /api/auth/login`, `POST /api/auth/register` |
| My orders | `GET /api/orders`; `#/orders` in the demo storefront |

## Project structure

```
src/
  server.js            all backend code: database, helpers, auth, SVG images, routes, app, start
  seed.js              "npm run seed" script
  seed-data.js         store info, hero, 10 categories, 79 products, 5 collections
public/
  index.html           demo storefront (hash routing, calls the API)
  img/products/        79 product photos and CREDITS.md
tests/
  api.test.mjs         "npm test" API checks (uses a temporary database)
data/                  SQLite database file (created at runtime)
```

## Notes and limits

- Accounts are simple: register, login, logout, and "my orders". There is no email check and no password reset. There is a login limit (5 wrong passwords per email, 15 minutes) and a register limit (20 accounts per hour per address). Both limits are kept in memory and reset on server restart.
- The demo storefront page has simple Log in and Create account forms, a "My orders" page, and a checkout that links orders to the logged-in user. Guests can still check out. The token is kept in the browser localStorage (key `hh_token`). For a public site, a cookie-based session is safer.
- There is no payment step. New orders start as `pending`. Use the staff status route (or the cancel button on the order page) to move them.
- All 79 products use real photos in `public/img/products/`. The 30 products from the Ecomerce Word files use those photos. The other 49 products use free photos from Pexels; see `public/img/products/CREDITS.md` for the title, photographer and source of each photo. To change a photo, put the file in `public/img/products/` and set `image: '<file>'` on the product in `src/seed-data.js`, then run `npm run seed`.
- Price band labels (for example `Under ₱5,000`) are fixed text in `src/seed-data.js`. If you change `CURRENCY`, also change these labels.
- The database is one SQLite file. Good for a demo and for local development.
