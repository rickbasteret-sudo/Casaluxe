// Run with "npm run demo" to reset the database and load demo accounts and orders.
// The demo accounts use fixed passwords for the presentation only.
import { db, resetAndSeed, hashPassword, shippingFor } from './server.js';

const DAY_MS = 86400 * 1000;
const pad = (n) => String(n).padStart(2, '0');
function dateCode(daysAgo) {
  const d = new Date(Date.now() - daysAgo * DAY_MS);
  return `${String(d.getUTCFullYear()).slice(-2)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

resetAndSeed();

const STAFF = { name: 'Mia Santos', email: 'staff@casaluxe.test', password: 'staff1234', role: 'staff' };
const CUSTOMER = { name: 'Ana Cruz', email: 'ana@casaluxe.test', password: 'ana12345', role: 'customer' };
const ADDRESS = { phone: '09171234567', address: '12 Mabini St', city: 'Manila', postal: '1000', country: 'Philippines' };

const insertUser = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)');
insertUser.run(STAFF.name, STAFF.email, hashPassword(STAFF.password), STAFF.role);
const customerId = Number(insertUser.run(CUSTOMER.name, CUSTOMER.email, hashPassword(CUSTOMER.password), CUSTOMER.role).lastInsertRowid);
// Saved shipping details for the customer account (prefilled at checkout).
db.prepare('INSERT INTO saved_shipping (user_id, name, phone, address, city, postal_code, country) VALUES (?, ?, ?, ?, ?, ?, ?)')
  .run(customerId, CUSTOMER.name, ADDRESS.phone, ADDRESS.address, ADDRESS.city, ADDRESS.postal, ADDRESS.country);

// One order per status. The list is oldest first, so the newest order is pending.
// Each item is [product slug, variant position (0 = first), quantity].
const DEMO_ORDERS = [
  { daysAgo: 4, status: 'delivered', items: [['alvar-extendable-dining-table', 0, 1]] },
  { daysAgo: 3, status: 'cancelled', items: [['bjorn-recliner', 0, 1]] },
  { daysAgo: 2, status: 'shipped', items: [['dreama-memory-foam-mattress', 0, 1]] },
  { daysAgo: 1, status: 'confirmed', items: [['lunden-armchair', 1, 2], ['linn-nightstand', 0, 1]] },
  { daysAgo: 0, status: 'pending', items: [['nordvik-3-seat-sofa', 0, 1]] },
];

const findProduct = db.prepare('SELECT * FROM products WHERE slug = ?');
const findVariant = db.prepare('SELECT * FROM product_variants WHERE product_id = ? ORDER BY id LIMIT 1 OFFSET ?');
const insertOrder = db.prepare(`INSERT INTO orders
  (order_number, user_id, customer_name, email, phone, address, city, postal_code, country,
   subtotal_cents, shipping_cents, total_cents, status, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))`);
const insertItem = db.prepare(`INSERT INTO order_items
  (order_id, product_id, variant_id, product_slug, product_name, variant_label, unit_price_cents, quantity)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
const takeVariantStock = db.prepare('UPDATE product_variants SET stock = stock - ? WHERE id = ?');
const takeProductStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');

const created = [];
let seq = 1001;
db.exec('BEGIN');
try {
  for (const spec of DEMO_ORDERS) {
    const lines = spec.items.map(([slug, variantIndex, quantity]) => {
      const product = findProduct.get(slug);
      if (!product) throw new Error(`Unknown product "${slug}". Run "npm run seed" first.`);
      const variant = findVariant.get(product.id, variantIndex);
      if (!variant) throw new Error(`Product "${slug}" has no variant at position ${variantIndex}.`);
      return { product, variant, quantity };
    });
    const subtotal = lines.reduce((sum, l) => sum + l.variant.price_cents * l.quantity, 0);
    const shipping = shippingFor(subtotal);
    const orderNumber = `HH-${dateCode(spec.daysAgo)}-${seq++}`;
    const orderId = Number(insertOrder.run(
      orderNumber, customerId, CUSTOMER.name, CUSTOMER.email, ADDRESS.phone, ADDRESS.address,
      ADDRESS.city, ADDRESS.postal, ADDRESS.country, subtotal, shipping, subtotal + shipping,
      spec.status, `-${spec.daysAgo} days`
    ).lastInsertRowid);
    for (const { product, variant, quantity } of lines) {
      insertItem.run(orderId, product.id, variant.id, product.slug, product.name, variant.label, variant.price_cents, quantity);
      // A cancelled order puts its stock back, so it takes no stock here.
      if (spec.status !== 'cancelled') {
        takeVariantStock.run(quantity, variant.id);
        takeProductStock.run(quantity, product.id);
      }
    }
    created.push(`${orderNumber}  ${spec.status}`);
  }
  db.exec('COMMIT');
} catch (err) {
  db.exec('ROLLBACK');
  throw err;
}

console.log('Demo data is ready.\n');
console.log('Staff account:');
console.log(`  Email:    ${STAFF.email}`);
console.log(`  Password: ${STAFF.password}`);
console.log('Customer account:');
console.log(`  Email:    ${CUSTOMER.email}`);
console.log(`  Password: ${CUSTOMER.password}`);
console.log('\nOrders:');
for (const line of created) console.log(`  ${line}`);
console.log('\nLog in at http://127.0.0.1:3000/#/login');
db.close();
