// CasaLuxe API. One file so the whole backend can be read and explained in one place.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { categories as seedCategories, products as seedProducts, collections as seedCollections, store, hero } from './seed-data.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'shop.db');

// =========================================================================
// Database
// =========================================================================
if (DB_PATH !== ':memory:') mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

const SCHEMA = `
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
`;
db.exec(SCHEMA);

// Migrations for older databases.
const orderColumns = db.prepare('PRAGMA table_info(orders)').all();
if (!orderColumns.some((c) => c.name === 'user_id')) {
  db.exec('ALTER TABLE orders ADD COLUMN user_id INTEGER REFERENCES users(id)');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id)');
const productColumns = db.prepare('PRAGMA table_info(products)').all();
if (!productColumns.some((c) => c.name === 'image_file')) {
  db.exec('ALTER TABLE products ADD COLUMN image_file TEXT');
}
const orderItemColumns = db.prepare('PRAGMA table_info(order_items)').all();
if (!orderItemColumns.some((c) => c.name === 'variant_id')) {
  db.exec('ALTER TABLE order_items ADD COLUMN variant_id INTEGER');
}
const userColumns = db.prepare('PRAGMA table_info(users)').all();
if (!userColumns.some((c) => c.name === 'role')) {
  db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'customer'");
}
if (!orderColumns.some((c) => c.name === 'delivery_method')) {
  db.exec("ALTER TABLE orders ADD COLUMN delivery_method TEXT NOT NULL DEFAULT 'standard'");
}
if (!orderColumns.some((c) => c.name === 'payment_method')) {
  db.exec("ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'cod'");
}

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

function seed() {
  const catStmt = db.prepare('INSERT INTO categories (slug, name, description, sort_order) VALUES (?, ?, ?, ?)');
  const prodStmt = db.prepare(`INSERT INTO products
    (slug, name, category_id, short_description, description, price_cents, color_name, color_hex,
     material, width_cm, depth_cm, height_cm, weight_kg, stock, rating, review_count,
     is_featured, is_new, is_bestseller, image_file)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const varStmt = db.prepare('INSERT INTO product_variants (product_id, label, color, color_hex, size, price_cents, stock) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const colStmt = db.prepare('INSERT INTO collections (slug, name, description, kind, sort_order) VALUES (?, ?, ?, ?, ?)');
  const colItemStmt = db.prepare('INSERT INTO product_collections (collection_id, product_id) VALUES (?, ?)');

  const catIds = new Map();
  const productIds = new Map();
  db.exec('BEGIN');
  try {
    seedCategories.forEach((c, i) => {
      const res = catStmt.run(c.slug, c.name, c.description, i + 1);
      catIds.set(c.slug, Number(res.lastInsertRowid));
    });
    for (const p of seedProducts) {
      if (productIds.has(p.slug)) throw new Error(`Duplicate product slug "${p.slug}"`);
      const categoryId = catIds.get(p.category);
      if (!categoryId) throw new Error(`Unknown category "${p.category}" for ${p.slug}`);
      const tags = p.tags || [];
      const [w, d, h] = p.dims || [null, null, null];
      const variants = variantRows(p);
      const totalStock = variants.reduce((sum, v) => sum + v.stock, 0);
      const res = prodStmt.run(
        p.slug, p.name, categoryId, p.short, p.desc, Math.round(p.price * 100),
        p.color || null, p.hex || null, p.material || null, w, d, h, p.weight ?? null,
        totalStock, p.rating ?? 0, p.reviews ?? 0,
        tags.includes('featured') ? 1 : 0, tags.includes('new') ? 1 : 0, tags.includes('bestseller') ? 1 : 0,
        p.image || null
      );
      const productId = Number(res.lastInsertRowid);
      productIds.set(p.slug, productId);
      for (const v of variants) varStmt.run(productId, v.label, v.color, v.color_hex, v.size, v.price_cents, v.stock);
    }
    seedCollections.forEach((col, i) => {
      const res = colStmt.run(col.slug, col.name, col.description, col.kind || 'tag', i + 1);
      const collectionId = Number(res.lastInsertRowid);
      for (const slug of col.products || []) {
        const productId = productIds.get(slug);
        if (!productId) throw new Error(`Unknown product "${slug}" in collection "${col.slug}"`);
        colItemStmt.run(collectionId, productId);
      }
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function resetAndSeed() {
  db.exec('BEGIN');
  try {
    db.exec(`DELETE FROM order_items; DELETE FROM orders; DELETE FROM sessions; DELETE FROM users;
      DELETE FROM cart_items; DELETE FROM carts; DELETE FROM product_collections; DELETE FROM collections;
      DELETE FROM product_variants; DELETE FROM products; DELETE FROM categories;
      DELETE FROM sqlite_sequence WHERE name IN ('categories','products','product_variants','collections','cart_items','orders','order_items','users');`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  seed();
}

const { n } = db.prepare('SELECT COUNT(*) AS n FROM categories').get();
if (n === 0) seed();

// =========================================================================
// Helpers
// =========================================================================
const CURRENCY = (process.env.CURRENCY || 'PHP').toUpperCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toMoney(cents) { return Number((cents / 100).toFixed(2)); }

function httpError(status, message, details) {
  const err = new Error(message);
  err.status = status;
  if (details) err.details = details;
  return err;
}

function asyncHandler(fn) {
  return (req, res, next) => { Promise.resolve(fn(req, res, next)).catch(next); };
}

// =========================================================================
// Auth
// =========================================================================
const SESSION_DAYS = 30;

// Login limit: after 5 wrong passwords, that email must wait 15 minutes.
// The counters are in memory, so a server restart clears them.
const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const loginFailures = new Map();

function loginWaitSeconds(email) {
  const entry = loginFailures.get(email);
  if (!entry) return 0;
  const left = entry.resetAt - Date.now();
  if (left <= 0) { loginFailures.delete(email); return 0; }
  return entry.count >= LOGIN_MAX_FAILURES ? Math.ceil(left / 1000) : 0;
}

function noteLoginFailure(email) {
  const now = Date.now();
  const entry = loginFailures.get(email);
  if (!entry || entry.resetAt <= now) loginFailures.set(email, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  else entry.count += 1;
  if (loginFailures.size > 5000) {
    for (const [key, value] of loginFailures) if (value.resetAt <= now) loginFailures.delete(key);
  }
}

// New account limit: 20 accounts per hour from one address.
// The counters are in memory, so a server restart clears them.
const REGISTER_MAX_PER_HOUR = 20;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
const registerHits = new Map();

function registerWaitSeconds(ip) {
  const entry = registerHits.get(ip);
  if (!entry) return 0;
  const left = entry.resetAt - Date.now();
  if (left <= 0) { registerHits.delete(ip); return 0; }
  return entry.count >= REGISTER_MAX_PER_HOUR ? Math.ceil(left / 1000) : 0;
}

function noteRegister(ip) {
  const now = Date.now();
  const entry = registerHits.get(ip);
  if (!entry || entry.resetAt <= now) registerHits.set(ip, { count: 1, resetAt: now + REGISTER_WINDOW_MS });
  else entry.count += 1;
  if (registerHits.size > 5000) {
    for (const [key, value] of registerHits) if (value.resetAt <= now) registerHits.delete(key);
  }
}

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  const actual = scryptSync(password, salt, 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function hashToken(token) { return createHash('sha256').update(token).digest('hex'); }

function createSession(userId) {
  const token = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400 * 1000).toISOString().replace('T', ' ').slice(0, 19);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(hashToken(token), userId, expires);
  return token;
}

function deleteSession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

function publicUser(row) {
  return { id: row.id, name: row.name, email: row.email, role: row.role || 'customer', created_at: row.created_at ? `${row.created_at.replace(' ', 'T')}Z` : null };
}

function bearerToken(req) {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  return match ? match[1] : null;
}

function attachUser(req, res, next) {
  req.user = null;
  req.authToken = null;
  const token = bearerToken(req);
  if (token) {
    const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > datetime('now')`).get(hashToken(token));
    if (row) { req.user = row; req.authToken = token; }
  }
  next();
}

function requireUser(req, res, next) {
  if (!req.user) { next(httpError(401, 'Please log in first')); return; }
  next();
}

// Staff use the same login as customers. Only accounts with role "staff" pass.
function requireStaff(req, res, next) {
  if (!req.user) { next(httpError(401, 'Please log in with a staff account')); return; }
  if (req.user.role !== 'staff') { next(httpError(403, 'This area is for staff only')); return; }
  next();
}

// =========================================================================
// SVG images
// =========================================================================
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
      return `\n        <g fill="${a}">\n          <rect x="105" y="150" width="190" height="95" rx="22" opacity=".55"/>\n          <rect x="95" y="200" width="210" height="90" rx="16"/>\n          <rect x="78" y="205" width="34" height="90" rx="14"/>\n          <rect x="288" y="205" width="34" height="90" rx="14"/>\n          <rect x="120" y="292" width="12" height="22" rx="4" opacity=".8"/>\n          <rect x="268" y="292" width="12" height="22" rx="4" opacity=".8"/>\n        </g>`;
    case 'beds-mattresses':
      return `\n        <g fill="${a}">\n          <rect x="82" y="125" width="38" height="175" rx="10" opacity=".75"/>\n          <rect x="285" y="160" width="32" height="140" rx="10" opacity=".75"/>\n          <rect x="112" y="225" width="205" height="75" rx="12"/>\n          <rect x="120" y="175" width="98" height="46" rx="14" opacity=".55"/>\n          <rect x="228" y="175" width="98" height="46" rx="14" opacity=".55"/>\n        </g>`;
    case 'tables-desks':
      return `\n        <g fill="${a}">\n          <rect x="78" y="150" width="244" height="20" rx="8"/>\n          <rect x="100" y="170" width="14" height="112" rx="5" opacity=".85"/>\n          <rect x="286" y="170" width="14" height="112" rx="5" opacity=".85"/>\n          <rect x="114" y="238" width="172" height="10" rx="4" opacity=".45"/>\n        </g>`;
    case 'chairs':
      return `\n        <g fill="${a}">\n          <rect x="130" y="105" width="140" height="125" rx="28" opacity=".6"/>\n          <rect x="112" y="200" width="176" height="36" rx="14"/>\n          <rect x="128" y="236" width="14" height="98" rx="5" opacity=".85"/>\n          <rect x="258" y="236" width="14" height="98" rx="5" opacity=".85"/>\n        </g>`;
    case 'storage-wardrobes':
      return `\n        <g fill="${a}">\n          <rect x="108" y="82" width="184" height="228" rx="10"/>\n          <rect x="197" y="82" width="6" height="228" fill="#fff" opacity=".65"/>\n          <circle cx="180" cy="200" r="6" fill="#fff" opacity=".85"/>\n          <circle cx="220" cy="200" r="6" fill="#fff" opacity=".85"/>\n          <rect x="122" y="310" width="12" height="16" rx="4" opacity=".8"/>\n          <rect x="266" y="310" width="12" height="16" rx="4" opacity=".8"/>\n        </g>`;
    case 'lighting':
      return `\n        <g fill="${a}">\n          <rect x="197" y="55" width="6" height="78" opacity=".65"/>\n          <path d="M158 130 L242 130 L272 200 L128 200 Z" opacity=".9"/>\n          <rect x="194" y="200" width="12" height="110" opacity=".55"/>\n          <rect x="148" y="308" width="104" height="14" rx="7"/>\n        </g>`;
    case 'home-decor-rugs':
      return `\n        <g fill="${a}">\n          <path d="M180 105 L220 105 L214 150 C252 180 258 252 232 292 C222 308 178 308 168 292 C142 252 148 180 186 150 Z"/>\n          <path d="M186 62 C176 88 170 96 176 108 M214 62 C224 88 230 96 224 108" fill="none" stroke="${a}" stroke-width="7" stroke-linecap="round" opacity=".55"/>\n        </g>`;
    case 'kitchen-dining':
      return `\n        <g fill="${a}">\n          <path d="M118 172 L258 172 L248 290 C244 312 228 320 208 320 L168 320 C148 320 132 312 128 290 Z"/>\n          <path d="M258 192 C302 192 302 252 252 252" fill="none" stroke="${a}" stroke-width="16" stroke-linecap="round" opacity=".75"/>\n          <path d="M168 122 C158 142 178 148 168 164 M204 110 C194 130 214 136 204 152" fill="none" stroke="${a}" stroke-width="8" stroke-linecap="round" opacity=".45"/>\n        </g>`;
    case 'bathroom':
      return `\n        <g fill="${a}">\n          <circle cx="200" cy="168" r="86"/>\n          <circle cx="200" cy="168" r="66" fill="#fff" opacity=".55"/>\n          <rect x="150" y="282" width="100" height="10" rx="5" opacity=".7"/>\n        </g>`;
    case 'outdoor':
      return `\n        <g fill="${a}">\n          <path d="M150 250 L250 250 L238 322 L162 322 Z"/>\n          <ellipse cx="200" cy="182" rx="26" ry="72"/>\n          <ellipse cx="152" cy="214" rx="22" ry="58" transform="rotate(-28 152 214)" opacity=".8"/>\n          <ellipse cx="248" cy="214" rx="22" ry="58" transform="rotate(28 248 214)" opacity=".8"/>\n        </g>`;
    default:
      return `<circle cx="200" cy="200" r="90" fill="${a}" opacity=".8"/>`;
  }
}

function productSvg(category, name) {
  const [bg, accent] = PALETTES[category] || ['#EFEDE8', '#A8A29B'];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" role="img" aria-label="${escapeXml(name)}">
  <rect width="800" height="800" fill="${bg}"/>
  <circle cx="400" cy="380" r="290" fill="#ffffff" opacity=".45"/>
  <ellipse cx="400" cy="655" rx="210" ry="24" fill="${accent}" opacity=".18"/>
  <g transform="translate(155 130) scale(1.25)">${glyph(category, accent)}</g>
</svg>`;
}

function categorySvg(category, name) {
  const [bg, accent] = PALETTES[category] || ['#EFEDE8', '#A8A29B'];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 420" role="img" aria-label="${escapeXml(name)}">
  <rect width="600" height="420" fill="${bg}"/>
  <circle cx="300" cy="210" r="170" fill="#ffffff" opacity=".5"/>
  <g transform="translate(110 20) scale(0.95)">${glyph(category, accent)}</g>
</svg>`;
}

function heroSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600" role="img" aria-label="Living room scene">
  <rect width="1200" height="600" fill="#EFE6D8"/>
  <circle cx="960" cy="140" r="230" fill="#E3D5C0" opacity=".7"/>
  <rect x="90" y="470" width="1020" height="18" rx="9" fill="#D8C9B4"/>
  <g transform="translate(120 90) scale(1.35)">
    <ellipse cx="200" cy="330" rx="200" ry="20" fill="#C9A87C" opacity=".22"/>
    <g transform="translate(40 10)">${glyph('sofas-armchairs', '#B9805A')}</g>
  </g>
  <g transform="translate(640 40) scale(0.95)">${glyph('lighting', '#D9A93F')}</g>
  <g transform="translate(830 110) scale(0.85)">${glyph('outdoor', '#6F8F5A')}</g>
  <g transform="translate(500 250) scale(0.55)">${glyph('tables-desks', '#B79A5E')}</g>
</svg>`;
}

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderImage(name) {
  if (name === 'hero') return heroSvg();
  if (name.startsWith('cat-')) {
    const slug = name.slice(4);
    const row = db.prepare('SELECT slug, name FROM categories WHERE slug = ?').get(slug);
    if (!row) return null;
    return categorySvg(row.slug, row.name);
  }
  const row = db.prepare(`SELECT p.slug, p.name, c.slug AS category FROM products p JOIN categories c ON c.id = p.category_id WHERE p.slug = ?`).get(name);
  if (!row) return null;
  return productSvg(row.category, row.name);
}

// =========================================================================
// Cart helper
// =========================================================================
const SHIPPING_FLAT_CENTS = 29900;
const FREE_SHIPPING_OVER_CENTS = 499900;
const EXPRESS_FEE_CENTS = 59900;

// Delivery methods. Standard is free over the threshold, express has a flat fee.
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

function shippingFor(subtotalCents, method = 'standard') {
  if (subtotalCents <= 0) return 0;
  if (method === 'pickup') return 0;
  if (method === 'express') return EXPRESS_FEE_CENTS;
  return subtotalCents >= FREE_SHIPPING_OVER_CENTS ? 0 : SHIPPING_FLAT_CENTS;
}

function deliveryOptions(subtotalCents) {
  return Object.entries(DELIVERY_METHODS).map(([id, m]) => ({
    id, label: m.label, note: m.note, fee: toMoney(shippingFor(subtotalCents, id)),
  }));
}

function buildCart(cartId, deliveryMethod = 'standard') {
  const cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(cartId);
  if (!cart) throw httpError(404, 'Cart not found');
  const rows = db.prepare(`SELECT ci.id, ci.product_id, ci.variant_id, ci.quantity,
    p.slug, p.name, p.price_cents AS product_price_cents,
    v.label AS variant_label, v.color, v.color_hex, v.size,
    v.price_cents AS unit_price_cents, v.stock AS variant_stock
    FROM cart_items ci JOIN products p ON p.id = ci.product_id JOIN product_variants v ON v.id = ci.variant_id
    WHERE ci.cart_id = ? ORDER BY ci.id`).all(cartId);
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

// =========================================================================
// Express app
// =========================================================================
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'casaluxe-api', currency: CURRENCY });
});

app.use('/api', attachUser);

// ---------- auth routes ----------
const authRouter = express.Router();
const readEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

function authResponse(user, token) {
  return { user: publicUser(user), token, token_type: 'Bearer', expires_in_days: SESSION_DAYS };
}

authRouter.post('/register', asyncHandler((req, res) => {
  const wait = registerWaitSeconds(req.ip);
  if (wait) {
    res.set('Retry-After', String(wait));
    throw httpError(429, 'Too many new accounts from this address. Please try again later.', { retry_after_seconds: wait });
  }
  const body = req.body || {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = readEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const errors = {};
  if (name.length < 2 || name.length > 80) errors.name = 'Full name is required (2 to 80 characters)';
  if (!EMAIL_RE.test(email) || email.length > 254) errors.email = 'A valid email is required';
  if (password.length < 8 || password.length > 200) errors.password = 'Password must be 8 to 200 characters';
  if (Object.keys(errors).length) throw httpError(422, 'Some account details are missing or invalid', errors);
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) throw httpError(409, 'This email is already registered', { email: 'This email is already registered' });
  const result = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)').run(name, email, hashPassword(password));
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(result.lastInsertRowid));
  const token = createSession(user.id);
  noteRegister(req.ip);
  res.status(201).json(authResponse(user, token));
}));

authRouter.post('/login', asyncHandler((req, res) => {
  const body = req.body || {};
  const email = readEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const errors = {};
  if (!email) errors.email = 'Email is required';
  if (!password) errors.password = 'Password is required';
  if (Object.keys(errors).length) throw httpError(422, 'Email and password are required', errors);
  const wait = loginWaitSeconds(email);
  if (wait) {
    res.set('Retry-After', String(wait));
    throw httpError(429, 'Too many wrong password attempts. Please try again later.', { retry_after_seconds: wait });
  }
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    noteLoginFailure(email);
    throw httpError(401, 'Email or password is wrong');
  }
  loginFailures.delete(email);
  const token = createSession(user.id);
  res.json(authResponse(user, token));
}));

authRouter.post('/logout', requireUser, asyncHandler((req, res) => {
  deleteSession(req.authToken);
  res.status(204).end();
}));

authRouter.get('/me', requireUser, asyncHandler((req, res) => {
  res.json({ user: publicUser(req.user) });
}));

// Saved shipping details for the logged-in account. One record per account.
authRouter.get('/shipping', requireUser, asyncHandler((req, res) => {
  const row = db.prepare('SELECT * FROM saved_shipping WHERE user_id = ?').get(req.user.id);
  res.json({ shipping: shippingPayload(row) });
}));
authRouter.put('/shipping', requireUser, asyncHandler((req, res) => {
  const shipping = validateShipping(req.body || {}, req.user.name);
  saveShipping(req.user.id, shipping);
  res.json({ shipping });
}));
authRouter.delete('/shipping', requireUser, asyncHandler((req, res) => {
  db.prepare('DELETE FROM saved_shipping WHERE user_id = ?').run(req.user.id);
  res.status(204).end();
}));


// ---------- catalog routes ----------
const catalogRouter = express.Router();

const PRODUCT_SELECT = `SELECT p.*, c.slug AS category_slug, c.name AS category_name FROM products p JOIN categories c ON c.id = p.category_id`;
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

// Split the search text into words so "floor lamp" and "lamp floor" both work.
function searchTerms(q) {
  return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
}

function buildWhere(query, { ignorePrice = false } = {}) {
  const where = [];
  const params = [];
  if (query.category) { where.push('c.slug = ?'); params.push(String(query.category)); }
  for (const term of searchTerms(query.q)) {
    const like = `%${term}%`;
    // A word can match the product, its category, its options or its collections.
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

function listProducts(query, overrides = {}) {
  const merged = { ...query, ...overrides };
  const page = toInt(merged.page, 1, 1, 100000);
  const limit = toInt(merged.limit, 12, 1, 48);
  const terms = searchTerms(merged.q);
  let sortKey = SORTS[merged.sort] ? merged.sort : 'popular';
  let orderBy = SORTS[sortKey];
  let orderParams = [];
  // Search results default to best match: name first, then category, then description.
  if (terms.length && (!merged.sort || merged.sort === 'relevance')) {
    sortKey = 'relevance';
    const phrase = `%${terms.join(' ')}%`;
    orderBy = `(CASE WHEN p.name LIKE ? THEN 100 ELSE 0 END + CASE WHEN c.name LIKE ? THEN 30 ELSE 0 END + CASE WHEN p.short_description LIKE ? THEN 20 ELSE 0 END + CASE WHEN p.description LIKE ? THEN 10 ELSE 0 END) DESC, ${SORTS.popular}`;
    orderParams = [phrase, phrase, phrase, phrase];
  }
  const { clause, params } = buildWhere(merged);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id ${clause}`).get(...params).n;
  const rows = db.prepare(`${PRODUCT_SELECT} ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...params, ...orderParams, limit, (page - 1) * limit);
  const scope = buildWhere(merged, { ignorePrice: true });
  const colorWhere = buildWhere({ ...merged, color: undefined }, { ignorePrice: true });
  const colors = db.prepare(`SELECT DISTINCT v.color, v.color_hex FROM product_variants v JOIN products p ON p.id = v.product_id JOIN categories c ON c.id = p.category_id ${colorWhere.clause ? `${colorWhere.clause} AND v.color IS NOT NULL` : 'WHERE v.color IS NOT NULL'} ORDER BY v.color`).all(...colorWhere.params).map((r) => ({ color: r.color, color_hex: r.color_hex }));
  const priceRow = db.prepare(`SELECT MIN(p.price_cents) AS min_cents, MAX(p.price_cents) AS max_cents FROM products p JOIN categories c ON c.id = p.category_id ${scope.clause}`).get(...scope.params);
  return {
    items: rows.map(summary), page, limit, total,
    total_pages: Math.max(1, Math.ceil(total / limit)), sort: sortKey,
    filters: { colors, price_range: { min: priceRow.min_cents === null ? null : toMoney(priceRow.min_cents), max: priceRow.max_cents === null ? null : toMoney(priceRow.max_cents) } },
  };
}

function categoryPayload(row) {
  return { id: row.id, slug: row.slug, name: row.name, description: row.description, product_count: row.product_count ?? undefined, image_url: `/img/cat-${row.slug}.svg` };
}

const CATEGORY_SELECT = `SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count FROM categories c`;

const collectionDefs = seedCollections;

function collectionDef(slug) { return collectionDefs.find((c) => c.slug === slug); }

function collectionPayload(row) {
  const def = collectionDef(row.slug);
  let product_count = 0;
  if (row.kind === 'price') {
    const cats = def?.categories || [];
    if (cats.length) {
      const marks = cats.map(() => '?').join(',');
      product_count = db.prepare(`SELECT COUNT(*) AS n FROM products p JOIN categories c ON c.id = p.category_id WHERE c.slug IN (${marks})`).get(...cats).n;
    }
  } else {
    product_count = db.prepare('SELECT COUNT(*) AS n FROM product_collections WHERE collection_id = ?').get(row.id).n;
  }
  return { id: row.id, slug: row.slug, name: row.name, description: row.description, kind: row.kind, product_count, image_url: def?.image || '/img/hero.svg' };
}

function priceBands(def) {
  const cats = def?.categories || [];
  const bands = def?.bands || [];
  if (!cats.length) return [];
  const marks = cats.map(() => '?').join(',');
  return bands.map((band) => {
    const where = [`c.slug IN (${marks})`, 'p.price_cents >= ?'];
    const params = [...cats, Math.round(band.min * 100)];
    if (band.max !== null && band.max !== undefined) {
      where.push('p.price_cents <= ?');
      params.push(Math.round((band.max + 1) * 100) - 1);
    }
    const products = db.prepare(`${PRODUCT_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.price_cents ASC, p.name ASC`).all(...params).map(summary);
    return { key: band.key, label: band.label, min_price: band.min, max_price: band.max, total: products.length, products };
  });
}

catalogRouter.get('/home', asyncHandler((req, res) => {
  const categories = db.prepare(`${CATEGORY_SELECT} ORDER BY c.sort_order`).all().map(categoryPayload);
  const collectionRows = db.prepare('SELECT * FROM collections ORDER BY sort_order').all();
  const collections = collectionRows.map(collectionPayload);
  const section = (key, title, query, limit) => ({
    key, title, link: `/api/products?${new URLSearchParams(query)}`,
    products: listProducts({ ...query, limit, page: 1 }).items,
  });
  res.json({
    store: { name: store.name, tagline: store.tagline, currency: CURRENCY },
    hero: { ...hero, image_url: '/img/hero.svg' },
    categories, collections,
    sections: [
      section('featured', 'Our favourites', { flag: 'featured', sort: 'popular' }, 8),
      section('new', 'New arrivals', { flag: 'new', sort: 'newest' }, 4),
      section('bestsellers', 'Best sellers', { flag: 'bestseller', sort: 'popular' }, 8),
      ...collectionRows.filter((c) => c.kind === 'tag').map((c) => section(c.slug, c.name, { collection: c.slug, sort: 'popular' }, 8)),
    ],
  });
}));

catalogRouter.get('/collections', asyncHandler((req, res) => {
  const collections = db.prepare('SELECT * FROM collections ORDER BY sort_order').all().map(collectionPayload);
  res.json({ collections });
}));

catalogRouter.get('/collections/:slug', asyncHandler((req, res) => {
  const row = db.prepare('SELECT * FROM collections WHERE slug = ?').get(req.params.slug);
  if (!row) throw httpError(404, 'Collection not found');
  const collection = collectionPayload(row);
  if (row.kind === 'price') {
    const bands = priceBands(collectionDef(row.slug));
    res.json({ collection, bands, total: bands.reduce((sum, b) => sum + b.total, 0) });
    return;
  }
  res.json({ collection, ...listProducts({ ...req.query, collection: row.slug }) });
}));

catalogRouter.get('/categories', asyncHandler((req, res) => {
  const categories = db.prepare(`${CATEGORY_SELECT} ORDER BY c.sort_order`).all().map(categoryPayload);
  res.json({ categories });
}));

catalogRouter.get('/categories/:slug', asyncHandler((req, res) => {
  const category = db.prepare(`${CATEGORY_SELECT} WHERE c.slug = ?`).get(req.params.slug);
  if (!category) throw httpError(404, 'Category not found');
  const list = listProducts(req.query, { category: category.slug });
  res.json({ category: categoryPayload(category), ...list });
}));

catalogRouter.get('/products', asyncHandler((req, res) => { res.json(listProducts(req.query)); }));

catalogRouter.get('/search/suggestions', asyncHandler((req, res) => {
  const terms = searchTerms(req.query.q);
  if (!terms.length) { res.json({ query: '', products: [], categories: [], collections: [] }); return; }
  const phrase = `%${terms.join(' ')}%`;
  const products = db.prepare(`${PRODUCT_SELECT}
    WHERE p.name LIKE ? OR p.short_description LIKE ? OR p.material LIKE ? OR c.name LIKE ?
      OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND (v.color LIKE ? OR v.label LIKE ?))
    ORDER BY CASE WHEN p.name LIKE ? THEN 0 ELSE 1 END, p.review_count DESC LIMIT 6`)
    .all(phrase, phrase, phrase, phrase, phrase, phrase, phrase)
    .map((row) => ({
      slug: row.slug, name: row.name, category: row.category_name,
      image_url: row.image_file ? `/img/products/${row.image_file}` : `/img/${row.slug}.svg`,
    }));
  const categories = db.prepare('SELECT slug, name FROM categories WHERE name LIKE ? ORDER BY sort_order LIMIT 4').all(phrase);
  const collections = db.prepare('SELECT slug, name, kind FROM collections WHERE name LIKE ? ORDER BY sort_order LIMIT 4').all(phrase);
  res.json({ query: terms.join(' '), products, categories, collections });
}));

catalogRouter.get('/products/:slug', asyncHandler((req, res) => {
  const row = db.prepare(`${PRODUCT_SELECT} WHERE p.slug = ?`).get(req.params.slug);
  if (!row) throw httpError(404, 'Product not found');
  const variants = db.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY id').all(row.id).map((v) => ({
    id: v.id, label: v.label, color: v.color, color_hex: v.color_hex, size: v.size,
    price: toMoney(v.price_cents), stock: v.stock, in_stock: v.stock > 0,
  }));
  const related = db.prepare(`${PRODUCT_SELECT} WHERE p.category_id = ? AND p.id != ? ORDER BY p.review_count DESC LIMIT 4`).all(row.category_id, row.id).map(summary);
  const collections = db.prepare(`SELECT co.slug, co.name FROM collections co JOIN product_collections pc ON pc.collection_id = co.id WHERE pc.product_id = ? ORDER BY co.sort_order`).all(row.id);
  res.json({ ...summary(row), description: row.description, material: row.material, dimensions: { width_cm: row.width_cm, depth_cm: row.depth_cm, height_cm: row.height_cm }, weight_kg: row.weight_kg, variants, collections, related });
}));


// ---------- cart routes ----------
const cartRouter = express.Router();

cartRouter.post('/', asyncHandler((req, res) => {
  const id = randomUUID();
  db.prepare('INSERT INTO carts (id) VALUES (?)').run(id);
  res.status(201).json(buildCart(id));
}));

cartRouter.get('/:id', asyncHandler((req, res) => {
  const delivery = req.query.delivery ? String(req.query.delivery).trim().toLowerCase() : 'standard';
  if (!DELIVERY_METHODS[delivery]) throw httpError(400, `delivery must be one of: ${Object.keys(DELIVERY_METHODS).join(', ')}`);
  res.json(buildCart(req.params.id, delivery));
}));

cartRouter.post('/:id/items', asyncHandler((req, res) => {
  const cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(req.params.id);
  if (!cart) throw httpError(404, 'Cart not found');
  const body = req.body || {};
  const productId = Number(body.product_id);
  if (!Number.isInteger(productId)) throw httpError(400, 'product_id is required');
  const variantId = body.variant_id === undefined || body.variant_id === null ? null : Number(body.variant_id);
  if (variantId !== null && !Number.isInteger(variantId)) throw httpError(400, 'variant_id must be an integer');
  const quantity = body.quantity === undefined ? 1 : Number(body.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) throw httpError(400, 'quantity must be a whole number from 1 to 99');

  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!product) throw httpError(404, 'Product not found');
  let variant;
  if (variantId !== null) {
    variant = db.prepare('SELECT * FROM product_variants WHERE id = ? AND product_id = ?').get(variantId, product.id);
    if (!variant) throw httpError(400, 'Variant does not belong to this product');
  } else {
    variant = db.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY id LIMIT 1').get(product.id);
    if (!variant) throw httpError(400, 'Product has no options to buy');
  }

  const existing = db.prepare('SELECT * FROM cart_items WHERE cart_id = ? AND product_id = ? AND variant_id = ?').get(cart.id, product.id, variant.id);
  const newQuantity = (existing ? existing.quantity : 0) + quantity;
  if (newQuantity > variant.stock) {
    if (variant.stock === 0) throw httpError(409, `"${product.name}" is out of stock`);
    throw httpError(409, `Only ${variant.stock} of "${product.name}" (${variant.label}) left in stock`);
  }
  if (existing) {
    db.prepare('UPDATE cart_items SET quantity = ? WHERE id = ?').run(newQuantity, existing.id);
  } else {
    db.prepare('INSERT INTO cart_items (cart_id, product_id, variant_id, quantity) VALUES (?, ?, ?, ?)').run(cart.id, product.id, variant.id, quantity);
  }
  db.prepare("UPDATE carts SET updated_at = datetime('now') WHERE id = ?").run(cart.id);
  const delivery = String(req.query.delivery || 'standard').trim().toLowerCase();
  res.status(201).json(buildCart(cart.id, DELIVERY_METHODS[delivery] ? delivery : 'standard'));
}));

cartRouter.patch('/:id/items/:itemId', asyncHandler((req, res) => {
  const cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(req.params.id);
  if (!cart) throw httpError(404, 'Cart not found');
  const item = db.prepare('SELECT * FROM cart_items WHERE id = ? AND cart_id = ?').get(req.params.itemId, cart.id);
  if (!item) throw httpError(404, 'Cart item not found');
  const quantity = Number((req.body || {}).quantity);
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 99) throw httpError(400, 'quantity must be a whole number from 0 to 99');
  if (quantity === 0) {
    db.prepare('DELETE FROM cart_items WHERE id = ?').run(item.id);
  } else {
    const variant = db.prepare('SELECT * FROM product_variants WHERE id = ?').get(item.variant_id);
    if (quantity > variant.stock) throw httpError(409, `Only ${variant.stock} left in stock for this option`);
    db.prepare('UPDATE cart_items SET quantity = ? WHERE id = ?').run(quantity, item.id);
  }
  db.prepare("UPDATE carts SET updated_at = datetime('now') WHERE id = ?").run(cart.id);
  const delivery = String(req.query.delivery || 'standard').trim().toLowerCase();
  res.json(buildCart(cart.id, DELIVERY_METHODS[delivery] ? delivery : 'standard'));
}));

cartRouter.delete('/:id/items/:itemId', asyncHandler((req, res) => {
  const cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(req.params.id);
  if (!cart) throw httpError(404, 'Cart not found');
  const item = db.prepare('SELECT * FROM cart_items WHERE id = ? AND cart_id = ?').get(req.params.itemId, cart.id);
  if (!item) throw httpError(404, 'Cart item not found');
  db.prepare('DELETE FROM cart_items WHERE id = ?').run(item.id);
  db.prepare("UPDATE carts SET updated_at = datetime('now') WHERE id = ?").run(cart.id);
  const delivery = String(req.query.delivery || 'standard').trim().toLowerCase();
  res.json(buildCart(cart.id, DELIVERY_METHODS[delivery] ? delivery : 'standard'));
}));

cartRouter.delete('/:id/items', asyncHandler((req, res) => {
  const cart = db.prepare('SELECT * FROM carts WHERE id = ?').get(req.params.id);
  if (!cart) throw httpError(404, 'Cart not found');
  db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(cart.id);
  db.prepare("UPDATE carts SET updated_at = datetime('now') WHERE id = ?").run(cart.id);
  const delivery = String(req.query.delivery || 'standard').trim().toLowerCase();
  res.json(buildCart(cart.id, DELIVERY_METHODS[delivery] ? delivery : 'standard'));
}));


// ---------- order routes ----------
const orderRouter = express.Router();

const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'];
// An order can only move along these paths. Delivered and cancelled are final.
const NEXT_STATUSES = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
};
// Optional extra key for scripted status changes. Staff logins work without it.
const ADMIN_KEY = process.env.ADMIN_KEY || '';

function sameKey(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

function isoDate(sqliteDate) { return sqliteDate ? `${sqliteDate.replace(' ', 'T')}Z` : null; }

function newOrderNumber() {
  const now = new Date();
  const y = String(now.getUTCFullYear()).slice(-2);
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  for (let i = 0; i < 20; i++) {
    const num = `HH-${y}${m}${d}-${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    if (!db.prepare('SELECT 1 FROM orders WHERE order_number = ?').get(num)) return num;
  }
  throw new Error('Could not create a unique order number');
}

function orderPayload(order) {
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(order.id).map((i) => ({
    product_id: i.product_id, slug: i.product_slug, name: i.product_name, variant_label: i.variant_label,
    unit_price: toMoney(i.unit_price_cents), quantity: i.quantity,
    line_total: toMoney(i.unit_price_cents * i.quantity), image_url: `/img/${i.product_slug}.svg`,
  }));
  return {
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
  };
}

function shippingPayload(row) {
  if (!row) return null;
  return { name: row.name, phone: row.phone, address: row.address, city: row.city, postal_code: row.postal_code, country: row.country };
}

// Shipping details without the email field. Used by the saved address and by the order save step.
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

function saveShipping(userId, s) {
  db.prepare(`INSERT INTO saved_shipping (user_id, name, phone, address, city, postal_code, country, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, phone = excluded.phone, address = excluded.address,
      city = excluded.city, postal_code = excluded.postal_code, country = excluded.country, updated_at = datetime('now')`)
    .run(userId, s.name, s.phone, s.address, s.city, s.postal_code, s.country);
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

orderRouter.post('/', asyncHandler((req, res) => {
  const body = req.body || {};
  if (!body.cart_id || typeof body.cart_id !== 'string') throw httpError(400, 'cart_id is required');
  const user = req.user;
  const input = { ...(body.customer || {}) };
  if (user) {
    if (!input.name) input.name = user.name;
    if (!input.email) input.email = user.email;
  }
  const customer = validateCustomer(input);
  const deliveryMethod = deliveryMethodOf(body.delivery_method);
  const paymentMethod = paymentMethodOf(body.payment_method);
  const cart = buildCart(body.cart_id, deliveryMethod);
  if (cart.items.length === 0) throw httpError(400, 'Your cart is empty');

  let orderNumber;
  db.exec('BEGIN IMMEDIATE');
  try {
    orderNumber = newOrderNumber();
    const stockRows = cart.items.map((item) => {
      const v = db.prepare('SELECT stock, label FROM product_variants WHERE id = ?').get(item.variant.id);
      const p = db.prepare('SELECT stock, name FROM products WHERE id = ?').get(item.product_id);
      if (!v || !p) throw httpError(409, 'A product in your cart is no longer available');
      if (v.stock < item.quantity || p.stock < item.quantity) {
        if (v.stock <= 0 || p.stock <= 0) throw httpError(409, `"${p.name}" is out of stock`);
        throw httpError(409, `Only ${Math.min(v.stock, p.stock)} of "${p.name}" (${v.label}) left in stock`);
      }
      return { item, product: p, variant: v };
    });
    const orderRes = db.prepare(`INSERT INTO orders
      (order_number, user_id, customer_name, email, phone, address, city, postal_code, country,
       delivery_method, payment_method, subtotal_cents, shipping_cents, total_cents, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      orderNumber, user ? user.id : null, customer.name, customer.email, customer.phone,
      customer.address, customer.city, customer.postal_code, customer.country,
      deliveryMethod, paymentMethod,
      Math.round(cart.subtotal * 100), Math.round(cart.shipping * 100), Math.round(cart.total * 100), 'pending'
    );
    const orderId = Number(orderRes.lastInsertRowid);
    const itemStmt = db.prepare('INSERT INTO order_items (order_id, product_id, variant_id, product_slug, product_name, variant_label, unit_price_cents, quantity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const variantStmt = db.prepare('UPDATE product_variants SET stock = stock - ? WHERE id = ?');
    const productStmt = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');
    for (const { item } of stockRows) {
      itemStmt.run(orderId, item.product_id, item.variant.id, item.slug, item.name, item.variant.label, Math.round(item.unit_price * 100), item.quantity);
      variantStmt.run(item.quantity, item.variant.id);
      productStmt.run(item.quantity, item.product_id);
    }
    db.prepare('DELETE FROM cart_items WHERE cart_id = ?').run(body.cart_id);
    // A signed-in customer can save these shipping details for the next order.
    if (user && body.save_shipping !== false) {
      saveShipping(user.id, validateShipping(customer, user.name));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const order = db.prepare('SELECT * FROM orders WHERE order_number = ?').get(orderNumber);
  res.status(201).json({ order: orderPayload(order) });
}));

orderRouter.get('/', requireUser, asyncHandler((req, res) => {
  const orders = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(req.user.id).map(orderPayload);
  res.json({ orders });
}));

// Read one order and check who may use it. Guests can view an order by number.
// A linked order needs the token of the account that placed it.
// A guest cancel also needs the email address used for the order.
function ownedOrder(req, action) {
  const order = db.prepare('SELECT * FROM orders WHERE order_number = ?').get(req.params.orderNumber);
  if (!order) throw httpError(404, 'Order not found');
  if (order.user_id) {
    if (!req.user) throw httpError(401, `Please log in to ${action} this order`);
    if (req.user.id !== order.user_id) throw httpError(403, `You cannot ${action} this order`);
  } else if (action === 'cancel') {
    const body = req.body || {};
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!email) throw httpError(400, 'Enter the email address used for this order to cancel it');
    if (email.toLowerCase() !== String(order.email || '').trim().toLowerCase()) {
      throw httpError(403, 'This email does not match the order');
    }
  }
  return order;
}

// Move an order to a new status. Cancelling puts the items back in stock.
function setOrderStatus(order, status) {
  if (order.status === status) throw httpError(409, `This order is already ${status}`);
  if (!(NEXT_STATUSES[order.status] || []).includes(status)) {
    throw httpError(409, `An order cannot go from ${order.status} to ${status}`);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const fresh = db.prepare('SELECT status FROM orders WHERE id = ?').get(order.id);
    if (!fresh || fresh.status !== order.status) throw httpError(409, 'The order status changed. Please try again.');
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, order.id);
    if (status === 'cancelled') {
      const items = db.prepare('SELECT product_id, variant_id, quantity FROM order_items WHERE order_id = ?').all(order.id);
      const addVariant = db.prepare('UPDATE product_variants SET stock = stock + ? WHERE id = ?');
      const addProduct = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
      for (const item of items) {
        if (item.variant_id) addVariant.run(item.quantity, item.variant_id);
        addProduct.run(item.quantity, item.product_id);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
}

orderRouter.get('/:orderNumber', asyncHandler((req, res) => {
  const order = ownedOrder(req, 'view');
  res.json({ order: orderPayload(order) });
}));

// The customer cancels their own order while it is pending or confirmed.
orderRouter.post('/:orderNumber/cancel', asyncHandler((req, res) => {
  const order = ownedOrder(req, 'cancel');
  const updated = setOrderStatus(order, 'cancelled');
  res.json({ order: orderPayload(updated) });
}));

// Staff move an order to the next status (confirm, ship, deliver or cancel).
// Use a staff login, or send the ADMIN_KEY value in the X-Admin-Key header.
orderRouter.patch('/:orderNumber/status', asyncHandler((req, res) => {
  const isStaff = Boolean(req.user && req.user.role === 'staff');
  if (!isStaff) {
    const key = typeof req.headers['x-admin-key'] === 'string' ? req.headers['x-admin-key'] : '';
    const keyOk = Boolean(ADMIN_KEY && key && sameKey(key, ADMIN_KEY));
    if (!keyOk) {
      if (req.user) throw httpError(403, 'This change needs a staff account');
      throw httpError(401, 'Log in with a staff account to change an order');
    }
  }
  const body = req.body || {};
  const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
  if (!ORDER_STATUSES.includes(status)) throw httpError(422, `status must be one of: ${ORDER_STATUSES.join(', ')}`);
  const order = db.prepare('SELECT * FROM orders WHERE order_number = ?').get(req.params.orderNumber);
  if (!order) throw httpError(404, 'Order not found');
  const updated = setOrderStatus(order, status);
  res.json({ order: orderPayload(updated) });
}));


// ---------- staff routes ----------
// Staff see all orders and change their status. Access needs a staff login.
const staffRouter = express.Router();

staffRouter.get('/orders', requireStaff, asyncHandler((req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
  if (status && !ORDER_STATUSES.includes(status)) throw httpError(422, `status must be one of: ${ORDER_STATUSES.join(', ')}`);
  const rows = status
    ? db.prepare('SELECT * FROM orders WHERE status = ? ORDER BY id DESC LIMIT 100').all(status)
    : db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 100').all();
  res.json({ orders: rows.map(orderPayload) });
}));


// ---------- wiring ----------
// (catalog, cart and order routers are mounted where they are defined above)

// ---------- mount routers ----------
app.use('/api/auth', authRouter);
app.use('/api', catalogRouter);
app.use('/api/carts', cartRouter);
app.use('/api/orders', orderRouter);
app.use('/api/staff', staffRouter);

// SVG placeholder images.
app.get('/img/:file', (req, res, next) => {
  if (!req.params.file.toLowerCase().endsWith('.svg')) { next(); return; }
  const name = req.params.file.slice(0, -4);
  const svg = renderImage(name);
  if (!svg) { res.status(404).json({ error: { message: 'Image not found' } }); return; }
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
});

app.use(express.static(PUBLIC_DIR));

app.use('/api', (req, res) => { res.status(404).json({ error: { message: 'API route not found' } }); });

app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: { message: 'Request body must be valid JSON' } });
    return;
  }
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: { message: status >= 500 ? 'Internal server error' : err.message, ...(err.details ? { details: err.details } : {}) } });
});

// =========================================================================
// Start (only when run directly, so tests can import this file safely)
// =========================================================================
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || '127.0.0.1';
  app.listen(PORT, HOST, () => {
    console.log(`CasaLuxe API is running at http://${HOST}:${PORT}`);
    console.log(`Storefront preview: http://${HOST}:${PORT}/`);
    console.log('API docs: see README.md');
  });
}

export { app, db, seed, resetAndSeed, hashPassword, shippingFor };
