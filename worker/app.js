// CasaLuxe live demo Worker. This file is the Cloudflare Workers version of src/server.js.
// It serves the same storefront from public/ and the same /api routes, with a D1 database.
// The seed data (store, hero, categories, products, collections) is added above by worker/build.mjs.

const CURRENCY = 'PHP';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SESSION_DAYS = 30;
const SHIPPING_FLAT_CENTS = 29900;
const FREE_SHIPPING_OVER_CENTS = 499900;
const EXPRESS_FEE_CENTS = 59900;
const DELIVERY_METHODS = {
  standard: { label: 'Standard delivery', note: '3-5 business days' },
  express: { label: 'Express delivery', note: '1-2 business days' },
  pickup: { label: 'Store pickup', note: 'Pick up at the store, ready today' },
};
const PAYMENT_METHODS = {
  cod: { label: 'Cash on delivery', note: 'Pay in cash when the order arrives' },
  card: { label: 'Credit or debit card', note: 'Demo payment. No real card is charged' },
  gcash: { label: 'GCash', note: 'Demo payment. No real money is sent' },
};
const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'];
const NEXT_STATUSES = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};
const PBKDF2_ITERATIONS = 50000;

const DEMO_STAFF = { name: 'Mia Santos', email: 'staff@casaluxe.test', password: 'staff1234', role: 'staff' };
const DEMO_CUSTOMER = { name: 'Ana Cruz', email: 'ana@casaluxe.test', password: 'ana12345', role: 'customer' };
const DEMO_ORDERS = [
  { daysAgo: 4, status: 'delivered', items: [['alvar-extendable-dining-table', 0, 1]] },
  { daysAgo: 3, status: 'cancelled', items: [['bjorn-recliner', 0, 1]] },
  { daysAgo: 2, status: 'shipped', items: [['dreama-memory-foam-mattress', 0, 1]] },
  { daysAgo: 1, status: 'confirmed', items: [['lunden-armchair', 1, 2], ['linn-nightstand', 0, 1]] },
  { daysAgo: 0, status: 'pending', items: [['nordvik-3-seat-sofa', 0, 1]] },
];

const DAY_MS = 86400 * 1000;
const pad2 = (n) => String(n).padStart(2, '0');
function dateCode(daysAgo) {
  const d = new Date(Date.now() - daysAgo * DAY_MS);
  return `${String(d.getUTCFullYear()).slice(-2)}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`;
}

/* ---------------- small helpers ---------------- */
function toMoney(cents) { return Number((cents / 100).toFixed(2)); }
function isoDate(sqliteDate) { return sqliteDate ? `${sqliteDate.replace(' ', 'T')}Z` : null; }
function httpError(status, message, details) {
  const err = new Error(message);
  err.status = status;
  if (details) err.details = details;
  return err;
}
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });
}
async function readJson(request) {
  const text = await request.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, 'Request body must be valid JSON');
  }
}
function shippingFor(subtotalCents, method = 'standard') {
  if (subtotalCents <= 0) return 0;
  if (method === 'pickup') return 0;
  if (method === 'express') return EXPRESS_FEE_CENTS;
  return subtotalCents >= FREE_SHIPPING_OVER_CENTS ? 0 : SHIPPING_FLAT_CENTS;
}
function deliveryMethodOf(value) {
  if (value === undefined || value === null || value === '') return 'standard';
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!DELIVERY_METHODS[key]) {
    throw httpError(422, 'Some order details are missing or invalid', {
      delivery_method: `delivery_method must be one of: ${Object.keys(DELIVERY_METHODS).join(', ')}`,
    });
  }
  return key;
}
function paymentMethodOf(value) {
  if (value === undefined || value === null || value === '') return 'cod';
  const key = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!PAYMENT_METHODS[key]) {
    throw httpError(422, 'Some order details are missing or invalid', {
      payment_method: `payment_method must be one of: ${Object.keys(PAYMENT_METHODS).join(', ')}`,
    });
  }
  return key;
}
function deliveryOptions(subtotalCents) {
  return Object.entries(DELIVERY_METHODS).map(([id, m]) => ({
    id, label: m.label, note: m.note, fee: toMoney(shippingFor(subtotalCents, id)),
  }));
}
function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ---------------- database helpers ---------------- */
async function dbAll(env, sql, ...args) {
  const res = await env.DB.prepare(sql).bind(...args).all();
  return res.results || [];
}
async function dbOne(env, sql, ...args) {
  const row = await env.DB.prepare(sql).bind(...args).first();
  return row || null;
}
async function dbRun(env, sql, ...args) {
  return env.DB.prepare(sql).bind(...args).run();
}
async function runStatements(env, list) {
  for (let i = 0; i < list.length; i += 25) {
    const chunk = list.slice(i, i + 25).map(([sql, args]) => env.DB.prepare(sql).bind(...(args || [])));
    await env.DB.batch(chunk);
  }
}

/* ---------------- schema and seed ---------------- */
const SCHEMA_STATEMENTS = `
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  short_description TEXT NOT NULL,
  description TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  color_name TEXT,
  color_hex TEXT,
  material TEXT,
  width_cm REAL,
  depth_cm REAL,
  height_cm REAL,
  weight_kg REAL,
  stock INTEGER NOT NULL DEFAULT 0,
  rating REAL NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0,
  is_featured INTEGER NOT NULL DEFAULT 0,
  is_new INTEGER NOT NULL DEFAULT 0,
  is_bestseller INTEGER NOT NULL DEFAULT 0,
  image_file TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL DEFAULT 'tag',
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS product_collections (
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  PRIMARY KEY (collection_id, product_id)
);
CREATE TABLE IF NOT EXISTS product_variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  color TEXT,
  color_hex TEXT,
  size TEXT,
  price_cents INTEGER NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS carts (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS cart_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  variant_id INTEGER NOT NULL REFERENCES product_variants(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_shipping (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT NOT NULL,
  city TEXT NOT NULL,
  postal_code TEXT,
  country TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  user_id INTEGER REFERENCES users(id),
  customer_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  address TEXT NOT NULL,
  city TEXT NOT NULL,
  postal_code TEXT,
  country TEXT,
  delivery_method TEXT NOT NULL DEFAULT 'standard',
  payment_method TEXT NOT NULL DEFAULT 'cod',
  subtotal_cents INTEGER NOT NULL,
  shipping_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL,
  variant_id INTEGER,
  product_slug TEXT NOT NULL,
  product_name TEXT NOT NULL,
  variant_label TEXT,
  unit_price_cents INTEGER NOT NULL,
  quantity INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_cart ON cart_items(cart_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
`.split(';').map((s) => s.trim()).filter(Boolean);

function variantRows(product) {
  const base = Math.round(product.price * 100);
  const colors = product.colors || [];
  const sizes = product.sizes || [];
  const rows = [];
  if (colors.length && sizes.length) {
    for (const [color, hex] of colors) {
      for (const [size, delta] of sizes) {
        rows.push({ label: `${color} / ${size}`, color, color_hex: hex, size, price_cents: base + Math.round(delta * 100), stock: product.stock });
      }
    }
  } else if (colors.length) {
    for (const [color, hex] of colors) {
      rows.push({ label: color, color, color_hex: hex, size: null, price_cents: base, stock: product.stock });
    }
  } else if (sizes.length) {
    for (const [size, delta] of sizes) {
      rows.push({ label: size, color: product.color || null, color_hex: product.hex || null, size, price_cents: base + Math.round(delta * 100), stock: product.stock });
    }
  } else {
    rows.push({ label: product.color || 'Standard', color: product.color || null, color_hex: product.hex || null, size: null, price_cents: base, stock: product.stock });
  }
  return rows;
}

async function seedDatabase(env) {
  const stmts = [];
  const add = (sql, args) => stmts.push([sql, args || []]);

  const catIds = new Map();
  categories.forEach((c, i) => {
    catIds.set(c.slug, i + 1);
    add('INSERT INTO categories (id, slug, name, description, sort_order) VALUES (?, ?, ?, ?, ?)', [i + 1, c.slug, c.name, c.description, i + 1]);
  });

  const productsBySlug = new Map();
  const allProducts = [];
  let variantId = 1;
  products.forEach((p, i) => {
    const rows = variantRows(p).map((v) => ({ ...v, id: variantId++ }));
    const info = { id: i + 1, slug: p.slug, name: p.name, categoryId: catIds.get(p.category), p, variants: rows };
    productsBySlug.set(p.slug, info);
    allProducts.push(info);
  });

  // Demo orders take stock out of the products that are not cancelled.
  const decrements = new Map();
  for (const spec of DEMO_ORDERS) {
    if (spec.status === 'cancelled') continue;
    for (const [slug, vi, qty] of spec.items) {
      const v = productsBySlug.get(slug).variants[vi];
      decrements.set(v.id, (decrements.get(v.id) || 0) + qty);
    }
  }

  for (const info of allProducts) {
    const p = info.p;
    const tags = p.tags || [];
    const [w, d, h] = p.dims || [null, null, null];
    const finalStock = (v) => Math.max(0, v.stock - (decrements.get(v.id) || 0));
    const totalStock = info.variants.reduce((sum, v) => sum + finalStock(v), 0);
    add(`INSERT INTO products (id, slug, name, category_id, short_description, description, price_cents, color_name, color_hex,
      material, width_cm, depth_cm, height_cm, weight_kg, stock, rating, review_count, is_featured, is_new, is_bestseller, image_file)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      info.id, p.slug, p.name, info.categoryId, p.short, p.desc, Math.round(p.price * 100),
      p.color || null, p.hex || null, p.material || null, w, d, h, p.weight ?? null,
      totalStock, p.rating ?? 0, p.reviews ?? 0,
      tags.includes('featured') ? 1 : 0, tags.includes('new') ? 1 : 0, tags.includes('bestseller') ? 1 : 0,
      p.image || null,
    ]);
    for (const v of info.variants) {
      add('INSERT INTO product_variants (id, product_id, label, color, color_hex, size, price_cents, stock) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        v.id, info.id, v.label, v.color, v.color_hex, v.size, v.price_cents, finalStock(v),
      ]);
    }
  }

  collections.forEach((col, i) => {
    add('INSERT INTO collections (id, slug, name, description, kind, sort_order) VALUES (?, ?, ?, ?, ?, ?)', [
      i + 1, col.slug, col.name, col.description, col.kind || 'tag', i + 1,
    ]);
    for (const slug of col.products || []) {
      add('INSERT INTO product_collections (collection_id, product_id) VALUES (?, ?)', [i + 1, productsBySlug.get(slug).id]);
    }
  });

  const staffHash = await hashPassword(DEMO_STAFF.password);
  const customerHash = await hashPassword(DEMO_CUSTOMER.password);
  add('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)', [1, DEMO_STAFF.name, DEMO_STAFF.email, staffHash, 'staff']);
  add('INSERT INTO users (id, name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)', [2, DEMO_CUSTOMER.name, DEMO_CUSTOMER.email, customerHash, 'customer']);
  add('INSERT INTO saved_shipping (user_id, name, phone, address, city, postal_code, country) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    2, DEMO_CUSTOMER.name, '09171234567', '12 Mabini St', 'Manila', '1000', 'Philippines',
  ]);

  let seq = 1001;
  let orderId = 1;
  for (const spec of DEMO_ORDERS) {
    const lines = spec.items.map(([slug, vi, qty]) => {
      const info = productsBySlug.get(slug);
      return { info, variant: info.variants[vi], qty };
    });
    const subtotal = lines.reduce((sum, l) => sum + l.variant.price_cents * l.qty, 0);
    const shipping = shippingFor(subtotal);
    const orderNumber = `HH-${dateCode(spec.daysAgo)}-${seq++}`;
    add(`INSERT INTO orders (id, order_number, user_id, customer_name, email, phone, address, city, postal_code, country,
      subtotal_cents, shipping_cents, total_cents, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))`, [
      orderId, orderNumber, 2, DEMO_CUSTOMER.name, DEMO_CUSTOMER.email, '09171234567', '12 Mabini St', 'Manila',
      '1000', 'Philippines', subtotal, shipping, subtotal + shipping, spec.status, `-${spec.daysAgo} days`,
    ]);
    for (const l of lines) {
      add('INSERT INTO order_items (order_id, product_id, variant_id, product_slug, product_name, variant_label, unit_price_cents, quantity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        orderId, l.info.id, l.variant.id, l.info.slug, l.info.name, l.variant.label, l.variant.price_cents, l.qty,
      ]);
    }
    orderId++;
  }

  await runStatements(env, stmts);
}

let readyPromise = null;
function ensureReady(env) {
  if (!readyPromise) {
    readyPromise = initDatabase(env).catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

async function initDatabase(env) {
  await runStatements(env, SCHEMA_STATEMENTS.map((sql) => [sql, []]));
  // Add columns that older databases do not have yet.
  const orderCols = await dbAll(env, 'PRAGMA table_info(orders)');
  if (!orderCols.some((c) => c.name === 'delivery_method')) {
    await dbRun(env, "ALTER TABLE orders ADD COLUMN delivery_method TEXT NOT NULL DEFAULT 'standard'");
  }
  if (!orderCols.some((c) => c.name === 'payment_method')) {
    await dbRun(env, "ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'cod'");
  }
  const marker = await dbOne(env, "SELECT value FROM app_meta WHERE key = 'seeded'");
  if (marker) return;
  const claimed = await dbRun(env, "INSERT OR IGNORE INTO app_meta (key, value) VALUES ('seeded', '1')");
  if (claimed.meta && claimed.meta.changes >= 1) {
    await seedDatabase(env);
    return;
  }
  // Another instance is seeding. Wait a short time for it to finish.
  for (let i = 0; i < 40; i++) {
    const row = await dbOne(env, 'SELECT COUNT(*) AS n FROM categories');
    if (row && row.n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/* ---------------- passwords and sessions ---------------- */
const textEncoder = new TextEncoder();
function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}
async function pbkdf2Hex(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: hexToBytes(saltHex), iterations, hash: 'SHA-256' }, key, 256);
  return bytesToHex(new Uint8Array(bits));
}
async function hashPassword(password) {
  const salt = randomHex(16);
  const hash = await pbkdf2Hex(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt}$${hash}`;
}
async function verifyPassword(password, stored) {
  const parts = String(stored).split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000) return false;
  const actual = await pbkdf2Hex(password, parts[2], iterations);
  const expected = parts[3];
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(token));
  return bytesToHex(new Uint8Array(digest));
}
function publicUser(row) {
  return { id: row.id, name: row.name, email: row.email, role: row.role || 'customer', created_at: isoDate(row.created_at) };
}
function bearerToken(request) {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') || '');
  return match ? match[1] : null;
}
async function attachUser(request, env) {
  const token = bearerToken(request);
  if (!token) return { user: null, token: null };
  const row = await dbOne(env,
    'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > datetime(\'now\')',
    await hashToken(token));
  return { user: row || null, token: token || null };
}
async function createSession(env, userId) {
  const token = randomHex(32);
  const expires = new Date(Date.now() + SESSION_DAYS * DAY_MS).toISOString().replace('T', ' ').slice(0, 19);
  await dbRun(env, 'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', await hashToken(token), userId, expires);
  return token;
}

// Login limit: 5 wrong passwords per email, then a 15 minute wait. Kept in memory per instance.
const loginFailures = new Map();
const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
function loginWaitSeconds(email) {
  const entry = loginFailures.get(email);
  if (!entry) return 0;
  const now = Date.now();
  if (entry.resetAt <= now) {
    loginFailures.delete(email);
    return 0;
  }
  return entry.count >= LOGIN_MAX_FAILURES ? Math.ceil((entry.resetAt - now) / 1000) : 0;
}
function noteLoginFailure(email) {
  const now = Date.now();
  const entry = loginFailures.get(email);
  if (!entry || entry.resetAt <= now) {
    loginFailures.set(email, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
  if (loginFailures.size > 5000) {
    for (const [key, value] of loginFailures) if (value.resetAt <= now) loginFailures.delete(key);
  }
}

/* ---------------- SVG placeholders ---------------- */
const PALETTES = {
  'sofas-armchairs': ['#F2E8DB', '#C9A87C'],
  'beds-mattresses': ['#E8EEF4', '#7E99AE'],
  'tables-desks': ['#F3EBDD', '#B79A5E'],
  chairs: ['#EDEFE9', '#8FA98F'],
  'storage-wardrobes': ['#F4F1EC', '#A8A29B'],
  lighting: ['#FBF1D9', '#D9A93F'],
  'home-decor-rugs': ['#F5E9E3', '#C47A5A'],
  'kitchen-dining': ['#EAF1F0', '#5C8A86'],
  bathroom: ['#EAF0F4', '#7E99AE'],
  outdoor: ['#EAF1E3', '#6F8F5A'],
};
function glyph(category, a) {
  switch (category) {
    case 'sofas-armchairs':
      return `<g fill="${a}"><rect x="105" y="150" width="190" height="95" rx="22" opacity=".55"/><rect x="95" y="200" width="210" height="90" rx="16"/><rect x="78" y="205" width="34" height="90" rx="14"/><rect x="288" y="205" width="34" height="90" rx="14"/><rect x="120" y="292" width="12" height="22" rx="4" opacity=".8"/><rect x="268" y="292" width="12" height="22" rx="4" opacity=".8"/></g>`;
    case 'beds-mattresses':
      return `<g fill="${a}"><rect x="82" y="125" width="38" height="175" rx="10" opacity=".75"/><rect x="285" y="160" width="32" height="140" rx="10" opacity=".75"/><rect x="112" y="225" width="205" height="75" rx="12"/><rect x="120" y="175" width="98" height="46" rx="14" opacity=".55"/><rect x="228" y="175" width="98" height="46" rx="14" opacity=".55"/></g>`;
    case 'tables-desks':
      return `<g fill="${a}"><rect x="78" y="150" width="244" height="20" rx="8"/><rect x="100" y="170" width="14" height="112" rx="5" opacity=".85"/><rect x="286" y="170" width="14" height="112" rx="5" opacity=".85"/><rect x="114" y="238" width="172" height="10" rx="4" opacity=".45"/></g>`;
    case 'chairs':
      return `<g fill="${a}"><rect x="130" y="105" width="140" height="125" rx="28" opacity=".6"/><rect x="112" y="200" width="176" height="36" rx="14"/><rect x="128" y="236" width="14" height="98" rx="5" opacity=".85"/><rect x="258" y="236" width="14" height="98" rx="5" opacity=".85"/></g>`;
    case 'storage-wardrobes':
      return `<g fill="${a}"><rect x="108" y="82" width="184" height="228" rx="10"/><rect x="197" y="82" width="6" height="228" fill="#fff" opacity=".65"/><circle cx="180" cy="200" r="6" fill="#fff" opacity=".85"/><circle cx="220" cy="200" r="6" fill="#fff" opacity=".85"/><rect x="122" y="310" width="12" height="16" rx="4" opacity=".8"/><rect x="266" y="310" width="12" height="16" rx="4" opacity=".8"/></g>`;
    case 'lighting':
      return `<g fill="${a}"><rect x="197" y="55" width="6" height="78" opacity=".65"/><path d="M158 130 L242 130 L272 200 L128 200 Z" opacity=".9"/><rect x="194" y="200" width="12" height="110" opacity=".55"/><rect x="148" y="308" width="104" height="14" rx="7"/></g>`;
    case 'home-decor-rugs':
      return `<g fill="${a}"><path d="M180 105 L220 105 L214 150 C252 180 258 252 232 292 C222 308 178 308 168 292 C142 252 148 180 186 150 Z"/><path d="M186 62 C176 88 170 96 176 108 M214 62 C224 88 230 96 224 108" fill="none" stroke="${a}" stroke-width="7" stroke-linecap="round" opacity=".55"/></g>`;
    case 'kitchen-dining':
      return `<g fill="${a}"><path d="M118 172 L258 172 L248 290 C244 312 228 320 208 320 L168 320 C148 320 132 312 128 290 Z"/><path d="M258 192 C302 192 302 252 252 252" fill="none" stroke="${a}" stroke-width="16" stroke-linecap="round" opacity=".75"/><path d="M168 122 C158 142 178 148 168 164 M204 110 C194 130 214 136 204 152" fill="none" stroke="${a}" stroke-width="8" stroke-linecap="round" opacity=".45"/></g>`;
    case 'bathroom':
      return `<g fill="${a}"><circle cx="200" cy="168" r="86"/><circle cx="200" cy="168" r="66" fill="#fff" opacity=".55"/><rect x="150" y="282" width="100" height="10" rx="5" opacity=".7"/></g>`;
    case 'outdoor':
      return `<g fill="${a}"><path d="M150 250 L250 250 L238 322 L162 322 Z"/><ellipse cx="200" cy="182" rx="26" ry="72"/><ellipse cx="152" cy="214" rx="22" ry="58" transform="rotate(-28 152 214)" opacity=".8"/><ellipse cx="248" cy="214" rx="22" ry="58" transform="rotate(28 248 214)" opacity=".8"/></g>`;
    default:
      return `<circle cx="200" cy="200" r="90" fill="${a}" opacity=".8"/>`;
  }
}
function productSvg(category, name) {
  const [bg, accent] = PALETTES[category] || ['#EFEDE8', '#A8A29B'];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" role="img" aria-label="${escapeXml(name)}"><rect width="800" height="800" fill="${bg}"/><circle cx="400" cy="380" r="290" fill="#ffffff" opacity=".45"/><ellipse cx="400" cy="655" rx="210" ry="24" fill="${accent}" opacity=".18"/><g transform="translate(155 130) scale(1.25)">${glyph(category, accent)}</g></svg>`;
}
function categorySvg(category, name) {
  const [bg, accent] = PALETTES[category] || ['#EFEDE8', '#A8A29B'];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 420" role="img" aria-label="${escapeXml(name)}"><rect width="600" height="420" fill="${bg}"/><circle cx="300" cy="210" r="170" fill="#ffffff" opacity=".5"/><g transform="translate(110 20) scale(0.95)">${glyph(category, accent)}</g></svg>`;
}
function heroSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600" role="img" aria-label="Living room scene"><rect width="1200" height="600" fill="#EFE6D8"/><circle cx="960" cy="140" r="230" fill="#E3D5C0" opacity=".7"/><rect x="90" y="470" width="1020" height="18" rx="9" fill="#D8C9B4"/><g transform="translate(120 90) scale(1.35)"><ellipse cx="200" cy="330" rx="200" ry="20" fill="#C9A87C" opacity=".22"/><g transform="translate(40 10)">${glyph('sofas-armchairs', '#B9805A')}</g></g><g transform="translate(640 40) scale(0.95)">${glyph('lighting', '#D9A93F')}</g><g transform="translate(830 110) scale(0.85)">${glyph('outdoor', '#6F8F5A')}</g><g transform="translate(500 250) scale(0.55)">${glyph('tables-desks', '#B79A5E')}</g></svg>`;
}
async function renderImage(env, name) {
  if (name === 'hero') return heroSvg();
  if (name.startsWith('cat-')) {
    const row = await dbOne(env, 'SELECT slug, name FROM categories WHERE slug = ?', name.slice(4));
    return row ? categorySvg(row.slug, row.name) : null;
  }
  const row = await dbOne(env, 'SELECT p.slug, p.name, c.slug AS category FROM products p JOIN categories c ON c.id = p.category_id WHERE p.slug = ?', name);
  return row ? productSvg(row.category, row.name) : null;
}

/* ---------------- catalog ---------------- */
const PRODUCT_SELECT = 'SELECT p.*, c.slug AS category_slug, c.name AS category_name FROM products p JOIN categories c ON c.id = p.category_id';
const SORTS = {
  popular: 'p.review_count DESC, p.rating DESC',
  newest: 'p.is_new DESC, p.id DESC',
  price_asc: 'p.price_cents ASC, p.name ASC',
  price_desc: 'p.price_cents DESC, p.name ASC',
  rating: 'p.rating DESC, p.review_count DESC',
  name: 'p.name ASC',
};
const FLAGS = { featured: 'p.is_featured = 1', new: 'p.is_new = 1', bestseller: 'p.is_bestseller = 1' };

function summary(row) {
  const badges = [];
  if (row.is_new) badges.push('new');
  if (row.is_bestseller) badges.push('bestseller');
  if (row.is_featured) badges.push('featured');
  return {
    id: row.id, slug: row.slug, name: row.name, short_description: row.short_description,
    price: toMoney(row.price_cents), currency: CURRENCY, color_name: row.color_name, color_hex: row.color_hex,
    rating: row.rating, review_count: row.review_count, stock: row.stock, in_stock: row.stock > 0,
    badges, category: { slug: row.category_slug, name: row.category_name },
    image_url: row.image_file ? `/img/products/${row.image_file}` : `/img/${row.slug}.svg`,
  };
}
function parseNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function toInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}
function searchTerms(q) {
  return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
}
function buildWhere(query, { ignorePrice = false } = {}) {
  const where = [];
  const params = [];
  if (query.category) { where.push('c.slug = ?'); params.push(String(query.category)); }
  for (const term of searchTerms(query.q)) {
    const like = `%${term}%`;
    where.push(`(p.name LIKE ? OR p.short_description LIKE ? OR p.description LIKE ? OR p.material LIKE ? OR p.color_name LIKE ? OR c.name LIKE ?
      OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND (v.color LIKE ? OR v.size LIKE ? OR v.label LIKE ?))
      OR EXISTS (SELECT 1 FROM product_collections pc JOIN collections co ON co.id = pc.collection_id WHERE pc.product_id = p.id AND co.name LIKE ?))`);
    params.push(like, like, like, like, like, like, like, like, like, like);
  }
  if (query.color) {
    where.push('EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.color = ?)');
    params.push(String(query.color));
  }
  if (query.collection) {
    where.push('EXISTS (SELECT 1 FROM product_collections pc JOIN collections co ON co.id = pc.collection_id WHERE pc.product_id = p.id AND co.slug = ?)');
    params.push(String(query.collection));
  }
  if (query.flag && FLAGS[query.flag]) where.push(FLAGS[query.flag]);
  if (!ignorePrice) {
    const min = parseNumber(query.min_price);
    const max = parseNumber(query.max_price);
    if (min !== null) { where.push('p.price_cents >= ?'); params.push(Math.round(min * 100)); }
    if (max !== null) { where.push('p.price_cents <= ?'); params.push(Math.round(max * 100)); }
  }
  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

async function listProducts(env, query, overrides = {}, { lite = false } = {}) {
  const merged = { ...query, ...overrides };
  const page = toInt(merged.page, 1, 1, 100000);
  const limit = toInt(merged.limit, 12, 1, 48);
  const terms = searchTerms(merged.q);
  let sortKey = SORTS[merged.sort] ? merged.sort : 'popular';
  let orderBy = SORTS[sortKey];
  let orderParams = [];
  if (terms.length && (!merged.sort || merged.sort === 'relevance')) {
    sortKey = 'relevance';
    const phrase = `%${terms.join(' ')}%`;
    orderBy = `(CASE WHEN p.name LIKE ? THEN 100 ELSE 0 END + CASE WHEN c.name LIKE ? THEN 30 ELSE 0 END + CASE WHEN p.short_description LIKE ? THEN 20 ELSE 0 END + CASE WHEN p.description LIKE ? THEN 10 ELSE 0 END) DESC, ${SORTS.popular}`;
    orderParams = [phrase, phrase, phrase, phrase];
  }
  const { clause, params } = buildWhere(merged);
  const total = (await dbOne(env, `SELECT COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id ${clause}`, ...params)).n;
  const rows = await dbAll(env, `${PRODUCT_SELECT} ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`, ...params, ...orderParams, limit, (page - 1) * limit);
  let filters = { colors: [], price_range: { min: null, max: null } };
  if (!lite) {
    const scope = buildWhere(merged, { ignorePrice: true });
    const colorWhere = buildWhere({ ...merged, color: undefined }, { ignorePrice: true });
    const colorRows = await dbAll(env, `SELECT DISTINCT v.color, v.color_hex FROM product_variants v JOIN products p ON p.id = v.product_id JOIN categories c ON c.id = p.category_id ${colorWhere.clause ? `${colorWhere.clause} AND v.color IS NOT NULL` : 'WHERE v.color IS NOT NULL'} ORDER BY v.color`, ...colorWhere.params);
    const priceRow = await dbOne(env, `SELECT MIN(p.price_cents) AS min_cents, MAX(p.price_cents) AS max_cents FROM products p JOIN categories c ON c.id = p.category_id ${scope.clause}`, ...scope.params);
    filters = {
      colors: colorRows.map((r) => ({ color: r.color, color_hex: r.color_hex })),
      price_range: {
        min: priceRow.min_cents === null ? null : toMoney(priceRow.min_cents),
        max: priceRow.max_cents === null ? null : toMoney(priceRow.max_cents),
      },
    };
  }
  return { items: rows.map(summary), page, limit, total, total_pages: Math.max(1, Math.ceil(total / limit)), sort: sortKey, filters };
}

function categoryPayload(row) {
  return { id: row.id, slug: row.slug, name: row.name, description: row.description, product_count: row.product_count ?? undefined, image_url: `/img/cat-${row.slug}.svg` };
}
const CATEGORY_SELECT = 'SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count FROM categories c';
function collectionDef(slug) { return collections.find((c) => c.slug === slug); }

async function collectionPayload(env, row) {
  const def = collectionDef(row.slug);
  let product_count = 0;
  if (row.kind === 'price') {
    const cats = def?.categories || [];
    if (cats.length) {
      const marks = cats.map(() => '?').join(',');
      product_count = (await dbOne(env, `SELECT COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id WHERE c.slug IN (${marks})`, ...cats)).n;
    }
  } else {
    product_count = (await dbOne(env, 'SELECT COUNT(*) AS n FROM product_collections WHERE collection_id = ?', row.id)).n;
  }
  return { id: row.id, slug: row.slug, name: row.name, description: row.description, kind: row.kind, product_count, image_url: def?.image || '/img/hero.svg' };
}

async function priceBands(env, def) {
  const cats = def?.categories || [];
  const bands = def?.bands || [];
  if (!cats.length) return [];
  const marks = cats.map(() => '?').join(',');
  const out = [];
  for (const band of bands) {
    const where = [`c.slug IN (${marks})`, 'p.price_cents >= ?'];
    const params = [...cats, Math.round(band.min * 100)];
    if (band.max !== null && band.max !== undefined) {
      where.push('p.price_cents <= ?');
      params.push(Math.round((band.max + 1) * 100) - 1);
    }
    const rows = await dbAll(env, `${PRODUCT_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.price_cents ASC, p.name ASC`, ...params);
    const items = rows.map(summary);
    out.push({ key: band.key, label: band.label, min_price: band.min, max_price: band.max, total: items.length, products: items });
  }
  return out;
}

function queryObject(url) {
  const out = {};
  for (const [key, value] of url.searchParams) out[key] = value;
  return out;
}

async function homePayload(env) {
  const categoryRows = await dbAll(env, `${CATEGORY_SELECT} ORDER BY c.sort_order`);
  const collectionRows = await dbAll(env, 'SELECT * FROM collections ORDER BY sort_order');
  const collectionList = [];
  for (const row of collectionRows) collectionList.push(await collectionPayload(env, row));
  const section = async (key, title, query, limit) => ({
    key, title, link: `/api/products?${new URLSearchParams(query)}`,
    products: (await listProducts(env, { ...query, limit, page: 1 }, {}, { lite: true })).items,
  });
  const sections = [
    await section('featured', 'Our favourites', { flag: 'featured', sort: 'popular' }, 8),
    await section('new', 'New arrivals', { flag: 'new', sort: 'newest' }, 4),
    await section('bestsellers', 'Best sellers', { flag: 'bestseller', sort: 'popular' }, 8),
  ];
  for (const row of collectionRows.filter((c) => c.kind === 'tag')) {
    sections.push(await section(row.slug, row.name, { collection: row.slug, sort: 'popular' }, 8));
  }
  return {
    store: { name: store.name, tagline: store.tagline, currency: CURRENCY },
    hero: { ...hero, image_url: '/img/hero.svg' },
    categories: categoryRows.map(categoryPayload),
    collections: collectionList,
    sections,
  };
}

/* ---------------- cart ---------------- */
async function buildCart(env, cartId, deliveryMethod = 'standard') {
  const cart = await dbOne(env, 'SELECT * FROM carts WHERE id = ?', cartId);
  if (!cart) throw httpError(404, 'Cart not found');
  const rows = await dbAll(env, `SELECT ci.id, ci.product_id, ci.variant_id, ci.quantity,
    p.slug, p.name, p.price_cents AS product_price_cents,
    v.label AS variant_label, v.color, v.color_hex, v.size,
    v.price_cents AS unit_price_cents, v.stock AS variant_stock
    FROM cart_items ci JOIN products p ON p.id = ci.product_id JOIN product_variants v ON v.id = ci.variant_id
    WHERE ci.cart_id = ? ORDER BY ci.id`, cartId);
  const items = rows.map((r) => ({
    id: r.id, product_id: r.product_id, slug: r.slug, name: r.name,
    image_url: `/img/${r.slug}.svg`,
    variant: { id: r.variant_id, label: r.variant_label, color: r.color, color_hex: r.color_hex, size: r.size },
    unit_price: toMoney(r.unit_price_cents), quantity: r.quantity,
    line_total: toMoney(r.unit_price_cents * r.quantity),
    available_stock: r.variant_stock, in_stock: r.variant_stock >= r.quantity,
  }));
  const subtotalCents = rows.reduce((sum, r) => sum + r.unit_price_cents * r.quantity, 0);
  const method = deliveryMethod || 'standard';
  if (!DELIVERY_METHODS[method]) throw httpError(400, `delivery must be one of: ${Object.keys(DELIVERY_METHODS).join(', ')}`);
  const shippingCents = shippingFor(subtotalCents, method);
  return {
    id: cart.id, items,
    item_count: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal: toMoney(subtotalCents), shipping: toMoney(shippingCents),
    total: toMoney(subtotalCents + shippingCents), currency: CURRENCY,
    free_shipping_threshold: toMoney(FREE_SHIPPING_OVER_CENTS),
    delivery_method: method, delivery_label: DELIVERY_METHODS[method].label,
    delivery_options: deliveryOptions(subtotalCents),
  };
}

/* ---------------- orders ---------------- */
function orderPayload(env, order) {
  return orderItems(env, order).then((items) => ({
    order_number: order.order_number, user_id: order.user_id ?? null, status: order.status,
    can_cancel: order.status === 'pending' || order.status === 'confirmed',
    created_at: isoDate(order.created_at),
    customer: { name: order.customer_name, email: order.email, phone: order.phone, address: order.address, city: order.city, postal_code: order.postal_code, country: order.country },
    delivery_method: order.delivery_method || 'standard',
    delivery_method_label: (DELIVERY_METHODS[order.delivery_method] || DELIVERY_METHODS.standard).label,
    payment_method: order.payment_method || 'cod',
    payment_method_label: (PAYMENT_METHODS[order.payment_method] || PAYMENT_METHODS.cod).label,
    items, subtotal: toMoney(order.subtotal_cents), shipping: toMoney(order.shipping_cents),
    total: toMoney(order.total_cents), currency: CURRENCY,
  }));
}
async function orderItems(env, order) {
  const rows = await dbAll(env, 'SELECT * FROM order_items WHERE order_id = ? ORDER BY id', order.id);
  return rows.map((i) => ({
    product_id: i.product_id, slug: i.product_slug, name: i.product_name, variant_label: i.variant_label,
    unit_price: toMoney(i.unit_price_cents), quantity: i.quantity,
    line_total: toMoney(i.unit_price_cents * i.quantity), image_url: `/img/${i.product_slug}.svg`,
  }));
}
function shippingPayload(row) {
  if (!row) return null;
  return { name: row.name, phone: row.phone, address: row.address, city: row.city, postal_code: row.postal_code, country: row.country };
}
function validateShipping(input, fallbackName) {
  const c = input || {};
  const errors = {};
  const name = (typeof c.name === 'string' && c.name.trim()) || fallbackName || '';
  const address = typeof c.address === 'string' ? c.address.trim() : '';
  const city = typeof c.city === 'string' ? c.city.trim() : '';
  const clean = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  const phone = clean(c.phone);
  if (name.length < 2) errors.name = 'Full name is required';
  if (address.length < 5) errors.address = 'Street address is required';
  if (city.length < 2) errors.city = 'City is required';
  if (phone && !/^[0-9+()\-\s.]{7,20}$/.test(phone)) errors.phone = 'Enter a valid phone number';
  if (Object.keys(errors).length) throw httpError(422, 'Some shipping details are missing or invalid', errors);
  return { name, phone, address, city, postal_code: clean(c.postal_code), country: clean(c.country) || 'Philippines' };
}
async function saveShipping(env, userId, s) {
  await dbRun(env, `INSERT INTO saved_shipping (user_id, name, phone, address, city, postal_code, country, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, phone = excluded.phone, address = excluded.address,
      city = excluded.city, postal_code = excluded.postal_code, country = excluded.country, updated_at = datetime('now')`,
  userId, s.name, s.phone, s.address, s.city, s.postal_code, s.country);
}
function validateCustomer(input) {
  const c = input || {};
  const errors = {};
  const name = typeof c.name === 'string' ? c.name.trim() : '';
  const email = typeof c.email === 'string' ? c.email.trim() : '';
  const address = typeof c.address === 'string' ? c.address.trim() : '';
  const city = typeof c.city === 'string' ? c.city.trim() : '';
  if (name.length < 2) errors.name = 'Full name is required';
  if (!EMAIL_RE.test(email)) errors.email = 'A valid email is required';
  if (address.length < 5) errors.address = 'Street address is required';
  if (city.length < 2) errors.city = 'City is required';
  if (Object.keys(errors).length) throw httpError(422, 'Some customer details are missing or invalid', errors);
  const clean = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  return { name, email, phone: clean(c.phone), address, city, postal_code: clean(c.postal_code), country: clean(c.country) || 'Philippines' };
}
async function newOrderNumber(env) {
  for (let i = 0; i < 20; i++) {
    const num = `HH-${dateCode(0)}-${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    const exists = await dbOne(env, 'SELECT 1 AS x FROM orders WHERE order_number = ?', num);
    if (!exists) return num;
  }
  throw new Error('Could not create a unique order number');
}

async function ownedOrder(env, orderNumber, user, action, body) {
  const order = await dbOne(env, 'SELECT * FROM orders WHERE order_number = ?', orderNumber);
  if (!order) throw httpError(404, 'Order not found');
  if (order.user_id) {
    if (!user) throw httpError(401, `Please log in to ${action} this order`);
    if (user.id !== order.user_id) throw httpError(403, `You cannot ${action} this order`);
  } else if (action === 'cancel') {
    const email = body && typeof body.email === 'string' ? body.email.trim() : '';
    if (!email) throw httpError(400, 'Enter the email address used for this order to cancel it');
    if (email.toLowerCase() !== String(order.email || '').trim().toLowerCase()) throw httpError(403, 'This email does not match the order');
  }
  return order;
}

async function setOrderStatus(env, order, status) {
  if (order.status === status) throw httpError(409, `This order is already ${status}`);
  if (!(NEXT_STATUSES[order.status] || []).includes(status)) {
    throw httpError(409, `An order cannot go from ${order.status} to ${status}`);
  }
  const statements = [];
  statements.push(env.DB.prepare('UPDATE orders SET status = ? WHERE id = ? AND status = ?').bind(status, order.id, order.status));
  if (status === 'cancelled') {
    const items = await dbAll(env, 'SELECT product_id, variant_id, quantity FROM order_items WHERE order_id = ?', order.id);
    for (const item of items) {
      if (item.variant_id) statements.push(env.DB.prepare('UPDATE product_variants SET stock = stock + ? WHERE id = ?').bind(item.quantity, item.variant_id));
      statements.push(env.DB.prepare('UPDATE products SET stock = stock + ? WHERE id = ?').bind(item.quantity, item.product_id));
    }
  }
  const results = await env.DB.batch(statements);
  if (!results[0].meta || results[0].meta.changes !== 1) throw httpError(409, 'The order status changed. Please try again.');
  return dbOne(env, 'SELECT * FROM orders WHERE id = ?', order.id);
}

/* ---------------- API router ---------------- */
async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const query = queryObject(url);
  const { user, token } = await attachUser(request, env);

  const requireUser = () => {
    if (!user) throw httpError(401, 'Please log in first');
  };
  const requireStaff = () => {
    if (!user) throw httpError(401, 'Please log in with a staff account');
    if (user.role !== 'staff') throw httpError(403, 'This area is for staff only');
  };

  let match;

  if (method === 'GET' && path === '/api/health') {
    return json({ status: 'ok', service: 'casaluxe-api', currency: CURRENCY });
  }

  /* ---------- auth ---------- */
  if (method === 'POST' && path === '/api/auth/register') {
    const body = await readJson(request);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const errors = {};
    if (name.length < 2 || name.length > 80) errors.name = 'Full name is required (2 to 80 characters)';
    if (!EMAIL_RE.test(email) || email.length > 254) errors.email = 'A valid email is required';
    if (password.length < 8 || password.length > 200) errors.password = 'Password must be 8 to 200 characters';
    if (Object.keys(errors).length) throw httpError(422, 'Some account details are missing or invalid', errors);
    const existing = await dbOne(env, 'SELECT id FROM users WHERE email = ?', email);
    if (existing) throw httpError(409, 'This email is already registered', { email: 'This email is already registered' });
    const passwordHash = await hashPassword(password);
    const res = await dbRun(env, 'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)', name, email, passwordHash, 'customer');
    const newUser = await dbOne(env, 'SELECT * FROM users WHERE id = ?', Number(res.meta.last_row_id));
    const newToken = await createSession(env, newUser.id);
    return json({ user: publicUser(newUser), token: newToken, token_type: 'Bearer', expires_in_days: SESSION_DAYS }, 201);
  }
  if (method === 'POST' && path === '/api/auth/login') {
    const body = await readJson(request);
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const errors = {};
    if (!email) errors.email = 'Email is required';
    if (!password) errors.password = 'Password is required';
    if (Object.keys(errors).length) throw httpError(422, 'Email and password are required', errors);
    const wait = loginWaitSeconds(email);
    if (wait) {
      return json({ error: { message: 'Too many wrong password attempts. Please try again later.', details: { retry_after_seconds: wait } } }, 429, { 'Retry-After': String(wait) });
    }
    const row = await dbOne(env, 'SELECT * FROM users WHERE email = ?', email);
    if (!row || !(await verifyPassword(password, row.password_hash))) {
      noteLoginFailure(email);
      throw httpError(401, 'Email or password is wrong');
    }
    loginFailures.delete(email);
    const newToken = await createSession(env, row.id);
    return json({ user: publicUser(row), token: newToken, token_type: 'Bearer', expires_in_days: SESSION_DAYS });
  }
  if (method === 'POST' && path === '/api/auth/logout') {
    requireUser();
    await dbRun(env, 'DELETE FROM sessions WHERE token_hash = ?', await hashToken(token));
    return new Response(null, { status: 204 });
  }
  if (method === 'GET' && path === '/api/auth/me') {
    requireUser();
    return json({ user: publicUser(user) });
  }
  if (method === 'GET' && path === '/api/auth/shipping') {
    requireUser();
    const row = await dbOne(env, 'SELECT * FROM saved_shipping WHERE user_id = ?', user.id);
    return json({ shipping: shippingPayload(row) });
  }
  if (method === 'PUT' && path === '/api/auth/shipping') {
    requireUser();
    const shipping = validateShipping(await readJson(request), user.name);
    await saveShipping(env, user.id, shipping);
    return json({ shipping });
  }
  if (method === 'DELETE' && path === '/api/auth/shipping') {
    requireUser();
    await dbRun(env, 'DELETE FROM saved_shipping WHERE user_id = ?', user.id);
    return new Response(null, { status: 204 });
  }

  /* ---------- catalog ---------- */
  if (method === 'GET' && path === '/api/home') {
    return json(await homePayload(env));
  }
  if (method === 'GET' && path === '/api/categories') {
    const rows = await dbAll(env, `${CATEGORY_SELECT} ORDER BY c.sort_order`);
    return json({ categories: rows.map(categoryPayload) });
  }
  if (method === 'GET' && path === '/api/collections') {
    const rows = await dbAll(env, 'SELECT * FROM collections ORDER BY sort_order');
    const list = [];
    for (const row of rows) list.push(await collectionPayload(env, row));
    return json({ collections: list });
  }
  match = /^\/api\/collections\/([^/]+)$/.exec(path);
  if (method === 'GET' && match) {
    const slug = decodeURIComponent(match[1]);
    const row = await dbOne(env, 'SELECT * FROM collections WHERE slug = ?', slug);
    if (!row) throw httpError(404, 'Collection not found');
    const collection = await collectionPayload(env, row);
    if (row.kind === 'price') {
      const bands = await priceBands(env, collectionDef(row.slug));
      return json({ collection, bands, total: bands.reduce((sum, b) => sum + b.total, 0) });
    }
    return json({ collection, ...(await listProducts(env, query, { collection: row.slug })) });
  }
  match = /^\/api\/categories\/([^/]+)$/.exec(path);
  if (method === 'GET' && match) {
    const slug = decodeURIComponent(match[1]);
    const row = await dbOne(env, `${CATEGORY_SELECT} WHERE c.slug = ?`, slug);
    if (!row) throw httpError(404, 'Category not found');
    const list = await listProducts(env, query, { category: row.slug });
    return json({ category: categoryPayload(row), ...list });
  }
  if (method === 'GET' && path === '/api/products') {
    return json(await listProducts(env, query));
  }
  if (method === 'GET' && path === '/api/search/suggestions') {
    const terms = searchTerms(query.q);
    if (!terms.length) return json({ query: '', products: [], categories: [], collections: [] });
    const phrase = `%${terms.join(' ')}%`;
    const rows = await dbAll(env, `${PRODUCT_SELECT}
      WHERE p.name LIKE ? OR p.short_description LIKE ? OR p.material LIKE ? OR c.name LIKE ?
        OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND (v.color LIKE ? OR v.label LIKE ?))
      ORDER BY CASE WHEN p.name LIKE ? THEN 0 ELSE 1 END, p.review_count DESC LIMIT 6`,
      phrase, phrase, phrase, phrase, phrase, phrase, phrase);
    const cats = await dbAll(env, 'SELECT slug, name FROM categories WHERE name LIKE ? ORDER BY sort_order LIMIT 4', phrase);
    const cols = await dbAll(env, 'SELECT slug, name, kind FROM collections WHERE name LIKE ? ORDER BY sort_order LIMIT 4', phrase);
    return json({
      query: terms.join(' '),
      products: rows.map((row) => ({
        slug: row.slug, name: row.name, category: row.category_name,
        image_url: row.image_file ? `/img/products/${row.image_file}` : `/img/${row.slug}.svg`,
      })),
      categories: cats, collections: cols,
    });
  }
  match = /^\/api\/products\/([^/]+)$/.exec(path);
  if (method === 'GET' && match) {
    const slug = decodeURIComponent(match[1]);
    const row = await dbOne(env, `${PRODUCT_SELECT} WHERE p.slug = ?`, slug);
    if (!row) throw httpError(404, 'Product not found');
    const variantRowsDb = await dbAll(env, 'SELECT * FROM product_variants WHERE product_id = ? ORDER BY id', row.id);
    const relatedRows = await dbAll(env, `${PRODUCT_SELECT} WHERE p.category_id = ? AND p.id != ? ORDER BY p.review_count DESC LIMIT 4`, row.category_id, row.id);
    const collectionRows = await dbAll(env, 'SELECT co.slug, co.name FROM collections co JOIN product_collections pc ON pc.collection_id = co.id WHERE pc.product_id = ? ORDER BY co.sort_order', row.id);
    return json({
      ...summary(row), description: row.description, material: row.material,
      dimensions: { width_cm: row.width_cm, depth_cm: row.depth_cm, height_cm: row.height_cm },
      weight_kg: row.weight_kg,
      variants: variantRowsDb.map((v) => ({
        id: v.id, label: v.label, color: v.color, color_hex: v.color_hex, size: v.size,
        price: toMoney(v.price_cents), stock: v.stock, in_stock: v.stock > 0,
      })),
      collections: collectionRows, related: relatedRows.map(summary),
    });
  }

  /* ---------- carts ---------- */
  if (method === 'POST' && path === '/api/carts') {
    const id = crypto.randomUUID();
    await dbRun(env, 'INSERT INTO carts (id) VALUES (?)', id);
    return json(await buildCart(env, id), 201);
  }
  match = /^\/api\/carts\/([^/]+)$/.exec(path);
  if (method === 'GET' && match) {
    const delivery = query.delivery ? String(query.delivery).trim().toLowerCase() : 'standard';
    if (!DELIVERY_METHODS[delivery]) throw httpError(400, `delivery must be one of: ${Object.keys(DELIVERY_METHODS).join(', ')}`);
    return json(await buildCart(env, decodeURIComponent(match[1]), delivery));
  }
  match = /^\/api\/carts\/([^/]+)\/items$/.exec(path);
  if (method === 'POST' && match) {
    const cartId = decodeURIComponent(match[1]);
    const cart = await dbOne(env, 'SELECT * FROM carts WHERE id = ?', cartId);
    if (!cart) throw httpError(404, 'Cart not found');
    const body = await readJson(request);
    const productId = Number(body.product_id);
    if (!Number.isInteger(productId)) throw httpError(400, 'product_id is required');
    const variantId = body.variant_id === undefined || body.variant_id === null ? null : Number(body.variant_id);
    if (variantId !== null && !Number.isInteger(variantId)) throw httpError(400, 'variant_id must be an integer');
    const quantity = body.quantity === undefined ? 1 : Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) throw httpError(400, 'quantity must be a whole number from 1 to 99');
    const product = await dbOne(env, 'SELECT * FROM products WHERE id = ?', productId);
    if (!product) throw httpError(404, 'Product not found');
    let variant;
    if (variantId !== null) {
      variant = await dbOne(env, 'SELECT * FROM product_variants WHERE id = ? AND product_id = ?', variantId, product.id);
      if (!variant) throw httpError(400, 'Variant does not belong to this product');
    } else {
      variant = await dbOne(env, 'SELECT * FROM product_variants WHERE product_id = ? ORDER BY id LIMIT 1', product.id);
      if (!variant) throw httpError(400, 'Product has no options to buy');
    }
    const existing = await dbOne(env, 'SELECT * FROM cart_items WHERE cart_id = ? AND product_id = ? AND variant_id = ?', cart.id, product.id, variant.id);
    const newQuantity = (existing ? existing.quantity : 0) + quantity;
    if (newQuantity > variant.stock) {
      if (variant.stock === 0) throw httpError(409, `"${product.name}" is out of stock`);
      throw httpError(409, `Only ${variant.stock} of "${product.name}" (${variant.label}) left in stock`);
    }
    if (existing) {
      await dbRun(env, 'UPDATE cart_items SET quantity = ? WHERE id = ?', newQuantity, existing.id);
    } else {
      await dbRun(env, 'INSERT INTO cart_items (cart_id, product_id, variant_id, quantity) VALUES (?, ?, ?, ?)', cart.id, product.id, variant.id, quantity);
    }
    await dbRun(env, "UPDATE carts SET updated_at = datetime('now') WHERE id = ?", cart.id);
    const postDelivery = String(query.delivery || 'standard').trim().toLowerCase();
    return json(await buildCart(env, cart.id, DELIVERY_METHODS[postDelivery] ? postDelivery : 'standard'), 201);
  }
  match = /^\/api\/carts\/([^/]+)\/items\/([^/]+)$/.exec(path);
  if (match && (method === 'PATCH' || method === 'DELETE')) {
    const cartId = decodeURIComponent(match[1]);
    const itemId = Number(decodeURIComponent(match[2]));
    const cart = await dbOne(env, 'SELECT * FROM carts WHERE id = ?', cartId);
    if (!cart) throw httpError(404, 'Cart not found');
    const item = await dbOne(env, 'SELECT * FROM cart_items WHERE id = ? AND cart_id = ?', itemId, cart.id);
    if (!item) throw httpError(404, 'Cart item not found');
    if (method === 'DELETE') {
      await dbRun(env, 'DELETE FROM cart_items WHERE id = ?', item.id);
    } else {
      const body = await readJson(request);
      const quantity = Number(body.quantity);
      if (!Number.isInteger(quantity) || quantity < 0 || quantity > 99) throw httpError(400, 'quantity must be a whole number from 0 to 99');
      if (quantity === 0) {
        await dbRun(env, 'DELETE FROM cart_items WHERE id = ?', item.id);
      } else {
        const variant = await dbOne(env, 'SELECT * FROM product_variants WHERE id = ?', item.variant_id);
        if (quantity > variant.stock) throw httpError(409, `Only ${variant.stock} left in stock for this option`);
        await dbRun(env, 'UPDATE cart_items SET quantity = ? WHERE id = ?', quantity, item.id);
      }
    }
    await dbRun(env, "UPDATE carts SET updated_at = datetime('now') WHERE id = ?", cart.id);
    const itemDelivery = String(query.delivery || 'standard').trim().toLowerCase();
    return json(await buildCart(env, cart.id, DELIVERY_METHODS[itemDelivery] ? itemDelivery : 'standard'));
  }
  match = /^\/api\/carts\/([^/]+)\/items$/.exec(path);
  if (method === 'DELETE' && match) {
    const cartId = decodeURIComponent(match[1]);
    const cart = await dbOne(env, 'SELECT * FROM carts WHERE id = ?', cartId);
    if (!cart) throw httpError(404, 'Cart not found');
    await dbRun(env, 'DELETE FROM cart_items WHERE cart_id = ?', cart.id);
    await dbRun(env, "UPDATE carts SET updated_at = datetime('now') WHERE id = ?", cart.id);
    const clearDelivery = String(query.delivery || 'standard').trim().toLowerCase();
    return json(await buildCart(env, cart.id, DELIVERY_METHODS[clearDelivery] ? clearDelivery : 'standard'));
  }

  /* ---------- orders ---------- */
  if (method === 'POST' && path === '/api/orders') {
    const body = await readJson(request);
    if (!body.cart_id || typeof body.cart_id !== 'string') throw httpError(400, 'cart_id is required');
    const input = { ...(body.customer || {}) };
    if (user) {
      if (!input.name) input.name = user.name;
      if (!input.email) input.email = user.email;
    }
    const customer = validateCustomer(input);
    const deliveryMethod = deliveryMethodOf(body.delivery_method);
    const paymentMethod = paymentMethodOf(body.payment_method);
    const cart = await buildCart(env, body.cart_id, deliveryMethod);
    if (cart.items.length === 0) throw httpError(400, 'Your cart is empty');

    const lines = [];
    for (const item of cart.items) {
      const v = await dbOne(env, 'SELECT stock, label, price_cents FROM product_variants WHERE id = ?', item.variant.id);
      const p = await dbOne(env, 'SELECT stock, name FROM products WHERE id = ?', item.product_id);
      if (!v || !p) throw httpError(409, 'A product in your cart is no longer available');
      if (v.stock < item.quantity || p.stock < item.quantity) {
        if (v.stock <= 0 || p.stock <= 0) throw httpError(409, `"${p.name}" is out of stock`);
        throw httpError(409, `Only ${Math.min(v.stock, p.stock)} of "${p.name}" (${v.label}) left in stock`);
      }
      lines.push({ item, priceCents: v.price_cents });
    }
    const subtotalCents = lines.reduce((sum, l) => sum + l.priceCents * l.item.quantity, 0);
    const shippingCents = shippingFor(subtotalCents, deliveryMethod);
    const orderNumber = await newOrderNumber(env);

    const statements = [];
    statements.push(env.DB.prepare(`INSERT INTO orders
      (order_number, user_id, customer_name, email, phone, address, city, postal_code, country,
       delivery_method, payment_method, subtotal_cents, shipping_cents, total_cents, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      orderNumber, user ? user.id : null, customer.name, customer.email, customer.phone,
      customer.address, customer.city, customer.postal_code, customer.country,
      deliveryMethod, paymentMethod, subtotalCents, shippingCents, subtotalCents + shippingCents, 'pending'));
    for (const { item, priceCents } of lines) {
      statements.push(env.DB.prepare(`INSERT INTO order_items
        (order_id, product_id, variant_id, product_slug, product_name, variant_label, unit_price_cents, quantity)
        VALUES ((SELECT id FROM orders WHERE order_number = ?), ?, ?, ?, ?, ?, ?, ?)`).bind(
        orderNumber, item.product_id, item.variant.id, item.slug, item.name, item.variant.label, priceCents, item.quantity));
      statements.push(env.DB.prepare('UPDATE product_variants SET stock = stock - ? WHERE id = ? AND stock >= ?').bind(item.quantity, item.variant.id, item.quantity));
      statements.push(env.DB.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?').bind(item.quantity, item.product_id, item.quantity));
    }
    statements.push(env.DB.prepare('DELETE FROM cart_items WHERE cart_id = ?').bind(body.cart_id));
    if (user && body.save_shipping !== false) {
      const s = validateShipping(customer, user.name);
      statements.push(env.DB.prepare(`INSERT INTO saved_shipping (user_id, name, phone, address, city, postal_code, country, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, phone = excluded.phone, address = excluded.address,
          city = excluded.city, postal_code = excluded.postal_code, country = excluded.country, updated_at = datetime('now')`)
        .bind(user.id, s.name, s.phone, s.address, s.city, s.postal_code, s.country));
    }
    await env.DB.batch(statements);

    const order = await dbOne(env, 'SELECT * FROM orders WHERE order_number = ?', orderNumber);
    return json({ order: await orderPayload(env, order) }, 201);
  }
  if (method === 'GET' && path === '/api/orders') {
    requireUser();
    const rows = await dbAll(env, 'SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 50', user.id);
    const orders = [];
    for (const row of rows) orders.push(await orderPayload(env, row));
    return json({ orders });
  }
  if (method === 'GET' && path === '/api/staff/orders') {
    requireStaff();
    const status = typeof query.status === 'string' ? query.status.trim().toLowerCase() : '';
    if (status && !ORDER_STATUSES.includes(status)) throw httpError(422, `status must be one of: ${ORDER_STATUSES.join(', ')}`);
    const rows = status
      ? await dbAll(env, 'SELECT * FROM orders WHERE status = ? ORDER BY id DESC LIMIT 100', status)
      : await dbAll(env, 'SELECT * FROM orders ORDER BY id DESC LIMIT 100');
    const orders = [];
    for (const row of rows) orders.push(await orderPayload(env, row));
    return json({ orders });
  }
  match = /^\/api\/orders\/([^/]+)\/cancel$/.exec(path);
  if (method === 'POST' && match) {
    const orderNumber = decodeURIComponent(match[1]);
    const body = await readJson(request);
    const order = await ownedOrder(env, orderNumber, user, 'cancel', body);
    const updated = await setOrderStatus(env, order, 'cancelled');
    return json({ order: await orderPayload(env, updated) });
  }
  match = /^\/api\/orders\/([^/]+)\/status$/.exec(path);
  if (method === 'PATCH' && match) {
    requireStaff();
    const orderNumber = decodeURIComponent(match[1]);
    const body = await readJson(request);
    const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
    if (!ORDER_STATUSES.includes(status)) throw httpError(422, `status must be one of: ${ORDER_STATUSES.join(', ')}`);
    const order = await dbOne(env, 'SELECT * FROM orders WHERE order_number = ?', orderNumber);
    if (!order) throw httpError(404, 'Order not found');
    const updated = await setOrderStatus(env, order, status);
    return json({ order: await orderPayload(env, updated) });
  }
  match = /^\/api\/orders\/([^/]+)$/.exec(path);
  if (method === 'GET' && match) {
    const orderNumber = decodeURIComponent(match[1]);
    const order = await ownedOrder(env, orderNumber, user, 'view', null);
    return json({ order: await orderPayload(env, order) });
  }

  return json({ error: { message: 'API route not found' } }, 404);
}

/* ---------------- fetch entrypoint ---------------- */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        await ensureReady(env);
        return await handleApi(request, env);
      }
      if (url.pathname.startsWith('/img/') && url.pathname.endsWith('.svg')) {
        await ensureReady(env);
        const name = url.pathname.slice('/img/'.length, -4);
        const svg = await renderImage(env, name);
        if (!svg) return json({ error: { message: 'Image not found' } }, 404);
        return new Response(svg, { headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' } });
      }
      return env.ASSETS.fetch(request);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error(err && err.stack ? err.stack : err);
      // D1 errors and other server errors must not show their message.
      const isServer = status >= 500 || (err && /D1|SQLITE|no such table|constraint/i.test(String(err.message || '')));
      if (isServer && status < 500) console.error(err && err.stack ? err.stack : err);
      const finalStatus = isServer && status < 500 ? 500 : status;
      return json({ error: { message: finalStatus >= 500 ? 'Internal server error' : err.message, ...(err.details ? { details: err.details } : {}) } }, finalStatus);
    }
  },
};
