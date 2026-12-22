// API tests. Run with "npm test".
// The tests use a temporary database file, so data/shop.db is never changed.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

const tempDir = mkdtempSync(path.join(tmpdir(), 'hh-test-'));
process.env.DB_PATH = path.join(tempDir, 'test.db');
process.env.ADMIN_KEY = 'test-admin-key';

const { app } = await import('../src/server.js');
const { db } = await import('../src/server.js');

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;

let passed = 0;
const failures = [];

function check(cond, label, extra) {
  if (cond) {
    passed++;
  } else {
    failures.push(label);
    console.log(`FAIL  ${label}${extra !== undefined ? `  ${JSON.stringify(extra)}` : ''}`);
  }
}

function group(name) {
  console.log(`\n${name}`);
}

async function req(method, urlPath, body, token, extraHeaders) {
  const headers = { ...(extraHeaders || {}) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + urlPath, {
    method,
    headers,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  const text = await res.text();
  let data = text;
  if (type.includes('json') && text) data = JSON.parse(text);
  return { status: res.status, data, type };
}
const get = (urlPath, token) => req('GET', urlPath, undefined, token);

try {
  /* ---------------- catalog ---------------- */
  group('Catalog');

  let r = await get('/api/health');
  check(r.status === 200 && r.data.status === 'ok', 'health returns ok');

  r = await get('/');
  check(r.status === 200 && r.type.includes('text/html'), 'demo storefront page loads');

  r = await get('/img/hero.svg');
  check(r.status === 200 && r.type.includes('image/svg+xml'), 'hero image loads');
  r = await get('/img/nope.svg');
  check(r.status === 404, 'unknown image returns 404');

  r = await get('/api/home');
  check(r.status === 200 && r.data.hero?.image_url === '/img/hero.svg', 'home has hero');
  check(r.data.categories.length === 10, 'home has 10 category tiles', r.data.categories.length);
  check(
    r.data.sections.map((s) => s.key).join(',') === 'featured,new,bestsellers,seasonal,common-decor,trends,filipino-traditional',
    'home has 7 shelves',
    r.data.sections.map((s) => s.key)
  );
  check(Array.isArray(r.data.collections) && r.data.collections.length === 5, 'home has 5 collection tiles');
  check(r.data.sections.every((s) => s.products.length > 0), 'every shelf has products');

  r = await get('/api/categories');
  check(r.status === 200 && r.data.categories.length === 10, 'categories list has 10 items');
  check(r.data.categories.every((c) => c.product_count > 0), 'categories have product counts');

  r = await get('/api/products?limit=1');
  check(r.status === 200 && r.data.total === 79, 'catalog has 79 products', r.data.total);

  r = await get('/api/categories/sofas-armchairs?sort=price_asc&limit=3');
  check(r.status === 200 && r.data.category.slug === 'sofas-armchairs', 'category detail loads');
  check(r.data.items.length === 3 && r.data.total === 8, 'category pagination works');
  check(r.data.items[0].price <= r.data.items[1].price && r.data.items[1].price <= r.data.items[2].price, 'sort price_asc works');
  check(r.data.filters.colors.length >= 3 && r.data.filters.price_range.min > 0, 'filters are returned');

  r = await get('/api/categories/sofas-armchairs?color=Oat%20Beige');
  check(
    r.status === 200 &&
      r.data.items.length === 3 &&
      r.data.items.every((i) => ['Nordvik 3-Seat Sofa', 'Nordvik 2-Seat Sofa', 'Solna Loveseat'].includes(i.name)),
    'color filter works'
  );

  r = await get('/api/categories/unknown-cat');
  check(r.status === 404, 'unknown category returns 404');

  // Search looks in name, short description, description and material.
  // List items do not include the long description, so some items match by description only.
  r = await get('/api/products?q=lamp');
  const lampNames = r.data.items.map((i) => i.name);
  const lampByDescription = ['Mila Round Side Table', 'Study Table with Drawers', 'Santana Bedside Table'];
  check(
    r.status === 200 &&
      lampNames.includes('Glod Pendant Lamp') &&
      lampNames.includes('Ljus Table Lamp') &&
      lampNames.includes('Swing-Arm LED Floor Lamp') &&
      r.data.items.every((i) => /lamp/i.test(i.name + i.short_description) || lampByDescription.includes(i.name)),
    'search q=lamp finds lamps',
    lampNames
  );
  r = await get('/api/products?q=parol');
  check(r.status === 200 && r.data.items.length === 1 && r.data.items[0].slug === 'parol-capiz-lantern', 'search q=parol finds the parol');
  r = await get('/api/products?q=zzzzzz');
  check(r.status === 200 && r.data.items.length === 0 && r.data.total === 0, 'search with no match returns no items');

  r = await get('/api/products?q=floor+lamp');
  check(r.status === 200 && r.data.items.some((i) => i.slug === 'swing-arm-floor-lamp'), 'multi-word search finds the floor lamp');
  r = await get('/api/products?q=lamp+floor');
  check(r.status === 200 && r.data.items.some((i) => i.slug === 'swing-arm-floor-lamp'), 'word order does not matter');
  r = await get('/api/products?q=lighting');
  check(r.status === 200 && r.data.items.length > 0, 'search also looks in category names');
  r = await get('/api/search/suggestions?q=lamp');
  check(r.status === 200 && r.data.products.length > 0 && r.data.products.every((p) => p.slug && p.image_url), 'search suggestions return products');

  r = await get('/api/products?max_price=1000&sort=price_asc');
  check(r.status === 200 && r.data.items.length > 0 && r.data.items.every((i) => i.price <= 1000), 'max_price filter works');

  r = await get('/api/products?flag=new');
  check(r.status === 200 && r.data.items.length > 0 && r.data.items.every((i) => i.badges.includes('new')), 'flag=new filter works');

  r = await get('/api/products/nordvik-3-seat-sofa');
  const sofa = r.data;
  check(r.status === 200 && sofa.price === 24990 && sofa.currency === 'PHP', 'product detail price and currency');
  check(sofa.variants.length === 3 && sofa.variants.every((v) => v.stock === 12), 'product has 3 color options');
  check(sofa.stock === 36, 'product stock is the sum of option stocks', sofa.stock);
  check(Array.isArray(sofa.related) && sofa.related.length === 4, 'related products are returned');
  check(sofa.dimensions.width_cm === 234 && sofa.material && sofa.description, 'product specs are returned');

  r = await get('/api/products/vikna-upholstered-bed');
  check(r.status === 200 && r.data.variants.length === 6, 'color + size product has 6 options');
  check(r.data.variants.some((v) => v.size === 'King' && v.price === 22990), 'size changes the price');

  r = await get('/api/products/does-not-exist');
  check(r.status === 404, 'unknown product returns 404');

  /* ---------------- product photos ---------------- */
  group('Product photos');

  r = await get('/api/products/parol-capiz-lantern');
  check(r.status === 200 && r.data.image_url === '/img/products/parol-capiz-lantern.png', 'new product uses its real photo');
  check(r.data.variants.length === 3 && r.data.variants[0].price === 890 && r.data.variants[1].price === 1490 && r.data.variants[2].price === 2990, 'parol sizes change the price');
  check(r.data.stock === 90, 'parol stock is the sum of option stocks', r.data.stock);
  check(r.data.collections.map((c) => c.slug).join(',') === 'seasonal,filipino-traditional', 'product detail lists its collections');

  r = await get('/api/products/leather-sectional-sofa');
  check(r.data.image_url === '/img/products/leather-sectional-sofa.jpg' && r.data.price === 89990, 'leather sectional has a photo and price');

  r = await get('/img/products/parol-capiz-lantern.png');
  check(r.status === 200 && r.type.includes('image/png'), 'product png photo loads');
  r = await get('/img/products/christmas-tree.jpg');
  check(r.status === 200 && r.type.includes('image/jpeg'), 'product jpg photo loads');
  r = await get('/api/products/nordvik-3-seat-sofa');
  check(r.status === 200 && r.data.image_url === '/img/products/nordvik-3-seat-sofa.jpg', 'old product uses its real photo');
  r = await get('/img/products/nordvik-3-seat-sofa.jpg');
  check(r.status === 200 && r.type.includes('image/jpeg'), 'old product jpg photo loads');
  r = await get('/img/nordvik-3-seat-sofa.svg');
  check(r.status === 200 && r.type.includes('image/svg+xml'), 'SVG image route still works');
  r = await get('/img/products/not-there.jpg');
  check(r.status === 404, 'unknown product photo returns 404');

  /* ---------------- collections ---------------- */
  group('Collections');

  r = await get('/api/collections');
  check(r.status === 200 && r.data.collections.length === 5, 'collection list has 5 items');
  check(
    r.data.collections.map((c) => c.slug).join(',') === 'seasonal,common-decor,furniture-by-price,trends,filipino-traditional',
    'collection slugs and order',
    r.data.collections.map((c) => c.slug)
  );
  check(r.data.collections.every((c) => c.name && c.description && c.image_url && c.product_count > 0), 'collections have name, description, image and count');

  r = await get('/api/collections/seasonal');
  check(r.status === 200 && r.data.collection.name === 'Seasonal Home Decor', 'seasonal collection loads');
  check(r.data.total === 10 && r.data.items.length === 10, 'seasonal collection has 10 products', r.data.total);
  check(
    ['christmas-tree', 'parol-capiz-lantern', 'heart-cushion-runner', 'christmas-door-wreath', 'undas-candle-lanterns', 'halloween-pumpkin-lights', 'bamboo-wind-chime', 'waterproof-outdoor-cushion', 'wooden-cross-wall-decor', 'pastel-flower-vase-set'].every((slug) => r.data.items.some((i) => i.slug === slug)),
    'seasonal collection holds all seasonal items'
  );
  check(r.data.filters.colors.length > 0 && r.data.sort === 'popular', 'collection list has filters and sort');

  r = await get('/api/collections/common-decor?sort=price_asc&limit=48');
  check(r.status === 200 && r.data.total === 17, 'common decor collection has 17 products', r.data.total);
  check(r.data.items.every((i, idx) => idx === 0 || r.data.items[idx - 1].price <= i.price), 'collection sort works');
  check(['cotton-throw-pillows', 'forest-wall-art-set-3', 'everyday-area-rug', 'plain-fabric-curtains', 'swing-arm-floor-lamp', 'tiered-center-table', 'gold-leaf-wall-mirror', 'candle-diffuser-gift-set', 'horo-wall-clock', 'water-hyacinth-storage-basket'].every((slug) => r.data.items.some((i) => i.slug === slug)), 'common decor holds all common items');

  r = await get('/api/collections/trends');
  check(r.status === 200 && r.data.total === 8, 'trends collection has 8 products', r.data.total);
  check(['niwara-3-seater-sofa', 'leather-sectional-sofa', 'tiered-center-table', 'tree-bookshelf-6-tier'].every((slug) => r.data.items.some((i) => i.slug === slug)), 'trends collection holds current pieces');

  r = await get('/api/collections/filipino-traditional');
  check(r.status === 200 && r.data.total === 9, 'traditional Filipino collection has 9 products', r.data.total);
  check(['parol-capiz-lantern', 'alinea-acacia-dining-set', 'acacia-bed-frame', 'bamboo-wind-chime', 'wooden-cross-wall-decor', 'water-hyacinth-storage-basket', 'glod-pendant-lamp'].every((slug) => r.data.items.some((i) => i.slug === slug)), 'traditional collection holds Filipino pieces');

  r = await get('/api/collections/furniture-by-price');
  check(r.status === 200 && r.data.collection.kind === 'price', 'furniture-by-price loads as a price collection');
  const bands = r.data.bands || [];
  check(bands.length === 4, 'furniture-by-price has 4 price bands');
  check(bands.map((b) => b.key).join(',') === 'under-5000,5000-14999,15000-29999,30000-plus', 'price band keys and order');
  const furnitureCats = ['sofas-armchairs', 'beds-mattresses', 'tables-desks', 'chairs', 'storage-wardrobes'];
  const bandItems = bands.flatMap((b) => b.products);
  check(bands.every((b) => b.total === b.products.length && b.total > 0), 'every price band has products');
  check(bands.every((b) => b.products.every((p) => p.price >= b.min_price && (b.max_price === null || p.price <= b.max_price))), 'products sit inside their price band');
  check(bandItems.every((p) => furnitureCats.includes(p.category.slug)), 'price collection shows furniture only');
  check(new Set(bandItems.map((p) => p.slug)).size === bandItems.length, 'no product appears in two price bands');
  check(r.data.total === 35 && bandItems.length === 35, 'price collection covers all 35 furniture products', r.data.total);
  check(bandItems.some((p) => p.slug === 'shoe-rack-3-tier') && bandItems.some((p) => p.slug === 'leather-sectional-sofa'), 'price collection spans low and high prices');
  check(!bandItems.some((p) => p.slug === 'parol-capiz-lantern' || p.slug === 'gold-leaf-wall-mirror'), 'price collection excludes decor');

  r = await get('/api/products?collection=seasonal&limit=48');
  check(r.status === 200 && r.data.total === 10 && r.data.items.every((i) => i.collections === undefined), 'product list filter by collection works', r.data.total);
  r = await get('/api/products?collection=trends');
  check(r.status === 200 && r.data.total === 8, 'product list filter by trends works', r.data.total);

  r = await get('/api/collections/not-a-collection');
  check(r.status === 404, 'unknown collection returns 404');

  /* ---------------- cart ---------------- */
  group('Cart');

  r = await req('POST', '/api/carts');
  check(r.status === 201 && r.data.id && r.data.items.length === 0, 'create empty cart');
  const cartId = r.data.id;

  r = await get('/api/products/linnea-cushion-cover');
  const cushion = r.data;
  r = await req('POST', `/api/carts/${cartId}/items`, { product_id: cushion.id, variant_id: cushion.variants[0].id, quantity: 1 });
  check(
    r.status === 201 && r.data.items.length === 1 && r.data.subtotal === 590 && r.data.shipping === 299 && r.data.total === 889,
    'add item, shipping and totals are correct'
  );

  r = await req('POST', `/api/carts/${cartId}/items`, { product_id: cushion.id, variant_id: cushion.variants[0].id, quantity: 2 });
  check(r.status === 201 && r.data.items.length === 1 && r.data.items[0].quantity === 3 && r.data.item_count === 3, 'same option adds to quantity');
  const cushionItemId = r.data.items[0].id;

  r = await req('PATCH', `/api/carts/${cartId}/items/${cushionItemId}`, { quantity: 0 });
  check(r.status === 200 && r.data.items.length === 0 && r.data.total === 0, 'quantity 0 removes the item');

  r = await req('POST', `/api/carts/${cartId}/items`, { product_id: sofa.id, variant_id: sofa.variants[0].id, quantity: 1 });
  check(r.status === 201 && r.data.total === 24990 && r.data.shipping === 0, 'free shipping over the threshold');
  const sofaItemId = r.data.items[0].id;

  r = await req('POST', `/api/carts/${cartId}/items`, { product_id: sofa.id, variant_id: sofa.variants[0].id, quantity: 99 });
  check(r.status === 409, 'add over stock returns 409');

  r = await req('PATCH', `/api/carts/${cartId}/items/${sofaItemId}`, { quantity: 2 });
  check(r.status === 200 && r.data.items[0].quantity === 2 && r.data.total === 49980, 'change quantity works');

  r = await req('PATCH', `/api/carts/${cartId}/items/${sofaItemId}`, { quantity: 99 });
  check(r.status === 409, 'change quantity over stock returns 409');

  r = await req('POST', `/api/carts/${cartId}/items`, { product_id: 999999, quantity: 1 });
  check(r.status === 404, 'add unknown product returns 404');

  r = await get('/api/carts/no-such-cart');
  check(r.status === 404, 'unknown cart returns 404');

  r = await get(`/api/carts/${cartId}?delivery=express`);
  check(r.status === 200 && r.data.shipping === 599 && r.data.total === 50579 && r.data.delivery_method === 'express' && r.data.delivery_options.length === 3, 'cart delivery options and express fee', r.data);
  r = await get(`/api/carts/${cartId}?delivery=pickup`);
  check(r.status === 200 && r.data.shipping === 0 && r.data.total === 49980, 'pickup has no shipping fee', r.data);
  r = await get(`/api/carts/${cartId}?delivery=drone`);
  check(r.status === 400, 'unknown delivery method returns 400');

  /* ---------------- orders ---------------- */
  group('Orders');

  const juan = { name: 'Juan Cruz', email: 'juan@example.com', phone: '09171234567', address: '12 Mabini St', city: 'Manila', postal_code: '1000', country: 'Philippines' };
  r = await req('POST', '/api/orders', { cart_id: cartId, customer: { name: 'Juan Cruz', email: 'bad-email', address: '12 Mabini St', city: 'Manila' } });
  check(r.status === 422 && r.data.error.details.email, 'order with bad email returns 422');
  r = await req('POST', '/api/orders', { cart_id: cartId, customer: juan, delivery_method: 'drone' });
  check(r.status === 422 && r.data.error.details.delivery_method, 'order with bad delivery method returns 422');
  r = await req('POST', '/api/orders', { cart_id: cartId, customer: juan, payment_method: 'bitcoin' });
  check(r.status === 422 && r.data.error.details.payment_method, 'order with bad payment method returns 422');

  r = await req('POST', '/api/orders', { cart_id: cartId, customer: juan });
  check(r.status === 201 && /^HH-\d{6}-\d{4}$/.test(r.data.order.order_number), 'place guest order');
  const guestOrder = r.data.order;
  check(
    guestOrder.items.length === 1 && guestOrder.items[0].quantity === 2 && guestOrder.subtotal === 49980 && guestOrder.shipping === 0 && guestOrder.total === 49980,
    'order totals and items are correct'
  );
  check(guestOrder.user_id === null, 'guest order has no user');
  check(guestOrder.delivery_method === 'standard' && guestOrder.payment_method === 'cod', 'order defaults to standard delivery and cash on delivery');

  r = await get(`/api/orders/${guestOrder.order_number}`);
  check(r.status === 200 && r.data.order.customer.city === 'Manila', 'read guest order by number');
  check(r.data.order.status === 'pending' && r.data.order.can_cancel === true, 'new order starts as pending and can be cancelled');
  r = await get('/api/orders/HH-000000-0000');
  check(r.status === 404, 'unknown order returns 404');

  r = await get(`/api/carts/${cartId}`);
  check(r.status === 200 && r.data.items.length === 0, 'cart is empty after the order');

  r = await get('/api/products/nordvik-3-seat-sofa');
  check(
    r.data.stock === 34 && r.data.variants[0].stock === 10 && r.data.variants[1].stock === 12,
    'order takes stock from the option and the product',
    { stock: r.data.stock, v0: r.data.variants[0].stock, v1: r.data.variants[1].stock }
  );

  r = await req('POST', '/api/orders', { cart_id: cartId, customer: juan });
  check(r.status === 400, 'order with empty cart returns 400');
  r = await req('POST', '/api/orders', { cart_id: 'no-such-cart', customer: juan });
  check(r.status === 404, 'order with unknown cart returns 404');
  r = await req('POST', '/api/carts', '{broken json');
  check(r.status === 400, 'invalid JSON returns 400');
  r = await get('/api/nope');
  check(r.status === 404, 'unknown API route returns 404 JSON');

  r = await req('POST', '/api/carts');
  const expressCartId = r.data.id;
  r = await req('POST', `/api/carts/${expressCartId}/items`, { product_id: cushion.id, variant_id: cushion.variants[0].id, quantity: 1 });
  r = await req('POST', '/api/orders', { cart_id: expressCartId, customer: juan, delivery_method: 'express', payment_method: 'card' });
  check(
    r.status === 201 && r.data.order.delivery_method === 'express' && r.data.order.delivery_method_label === 'Express delivery'
      && r.data.order.payment_method === 'card' && r.data.order.payment_method_label === 'Credit or debit card',
    'order stores delivery and payment method'
  );
  const expressOrder = r.data.order;
  check(expressOrder.subtotal === 590 && expressOrder.shipping === 599 && expressOrder.total === 1189, 'express fee is added to the total', expressOrder);
  r = await req('POST', `/api/orders/${expressOrder.order_number}/cancel`, { email: juan.email });
  check(r.status === 200 && r.data.order.status === 'cancelled', 'express order can be cancelled');

  // Selling all units of one option must not mark the product out of stock while another option has stock.
  r = await get('/api/products/halden-corner-sectional');
  const halden = r.data;
  check(halden.stock === 10 && halden.variants.length === 2, 'halden starts with 10 units (5 + 5)');
  r = await req('POST', '/api/carts');
  const cart2 = r.data.id;
  const maria = { name: 'Maria Santos', email: 'maria@example.com', address: '5 Rizal Ave', city: 'Cebu' };
  r = await req('POST', `/api/carts/${cart2}/items`, { product_id: halden.id, variant_id: halden.variants[0].id, quantity: 5 });
  check(r.status === 201, 'add all 5 units of option 1');
  r = await req('POST', '/api/orders', { cart_id: cart2, customer: maria });
  check(r.status === 201, 'order option 1 stock');
  r = await get('/api/products/halden-corner-sectional');
  check(
    r.data.stock === 5 && r.data.in_stock === true && r.data.variants[0].in_stock === false && r.data.variants[1].in_stock === true,
    'product is still in stock through option 2'
  );
  r = await req('POST', `/api/carts/${cart2}/items`, { product_id: halden.id, variant_id: halden.variants[0].id, quantity: 1 });
  check(r.status === 409, 'cannot add a sold-out option');
  r = await req('POST', `/api/carts/${cart2}/items`, { product_id: halden.id, variant_id: halden.variants[1].id, quantity: 5 });
  check(r.status === 201, 'add all 5 units of option 2');
  r = await req('POST', '/api/orders', { cart_id: cart2, customer: maria });
  check(r.status === 201, 'order option 2 stock');
  r = await get('/api/products/halden-corner-sectional');
  check(r.data.stock === 0 && r.data.in_stock === false && r.data.variants.every((v) => !v.in_stock), 'product is out of stock when all options are sold');
  r = await req('POST', `/api/carts/${cart2}/items`, { product_id: halden.id, variant_id: halden.variants[1].id, quantity: 1 });
  check(r.status === 409, 'cannot add an out-of-stock product');

  /* ---------------- accounts ---------------- */
  group('Accounts');

  r = await req('POST', '/api/auth/register', { name: 'J', email: 'bad', password: 'short' });
  check(r.status === 422 && r.data.error.details.name && r.data.error.details.email && r.data.error.details.password, 'register validation returns 422');

  r = await req('POST', '/api/auth/register', { name: '  Juan Cruz  ', email: '  Juan@Example.COM ', password: 'secret123' });
  check(r.status === 201 && r.data.user && r.data.token, 'register returns user and token');
  check(r.data.user.name === 'Juan Cruz' && r.data.user.email === 'juan@example.com', 'register trims name and lowercases email');
  check(!JSON.stringify(r.data).includes('scrypt$'), 'register does not show the password hash');
  const userA = r.data.user;
  const tokenA = r.data.token;

  r = await req('POST', '/api/auth/register', { name: 'Other Juan', email: 'JUAN@example.com', password: 'another123' });
  check(r.status === 409, 'duplicate email returns 409 (case-insensitive)');

  r = await req('POST', '/api/auth/register', { name: 'Maria Santos', email: 'maria@example.com', password: 'mariapass1' });
  check(r.status === 201, 'register a second user');
  const userB = r.data.user;
  const tokenB = r.data.token;

  r = await req('POST', '/api/auth/login', { email: 'juan@example.com', password: 'wrongpass' });
  check(r.status === 401, 'login with wrong password returns 401');
  const wrongMessage = r.data.error.message;
  r = await req('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'secret123' });
  check(r.status === 401 && r.data.error.message === wrongMessage, 'login with unknown email gives the same 401 message');

  r = await req('POST', '/api/auth/login', { email: '', password: '' });
  check(r.status === 422 && r.data.error.details.email && r.data.error.details.password, 'login with empty fields returns 422');

  r = await req('POST', '/api/auth/login', { email: 'JUAN@example.com', password: 'secret123' });
  check(r.status === 200 && r.data.token && r.data.user.id === userA.id, 'login works (email is case-insensitive)');
  const tokenA2 = r.data.token;
  check(tokenA2 !== tokenA, 'each login gives a new token');

  r = await get('/api/auth/me', tokenA2);
  check(r.status === 200 && r.data.user.email === 'juan@example.com', 'me returns the logged-in user');
  r = await get('/api/auth/me');
  check(r.status === 401, 'me without token returns 401');
  r = await get('/api/auth/me', 'not-a-real-token');
  check(r.status === 401, 'me with a bad token returns 401');

  r = await req('POST', '/api/auth/logout', undefined, tokenA2);
  check(r.status === 204, 'logout returns 204');
  r = await get('/api/auth/me', tokenA2);
  check(r.status === 401, 'logged-out token no longer works');
  r = await get('/api/auth/me', tokenA);
  check(r.status === 200, 'another session of the same user still works');
  r = await req('POST', '/api/auth/logout');
  check(r.status === 401, 'logout without token returns 401');

  /* ---------------- saved shipping details ---------------- */
  group('Saved shipping');

  r = await get('/api/auth/shipping');
  check(r.status === 401, 'saved shipping without token returns 401');
  r = await get('/api/auth/shipping', tokenA);
  check(r.status === 200 && r.data.shipping === null, 'new account has no saved shipping');
  r = await req('PUT', '/api/auth/shipping', { phone: '09171234567', address: '12 Mabini St', city: 'Manila', postal_code: '1000' }, tokenA);
  check(r.status === 200 && r.data.shipping.name === 'Juan Cruz' && r.data.shipping.address === '12 Mabini St' && r.data.shipping.country === 'Philippines', 'save shipping details', r.data);
  r = await req('PUT', '/api/auth/shipping', { address: 'x', city: '', phone: 'abc' }, tokenA);
  check(r.status === 422 && r.data.error.details.address && r.data.error.details.city && r.data.error.details.phone, 'saved shipping validation returns 422', r.data);
  r = await get('/api/auth/shipping', tokenA);
  check(r.status === 200 && r.data.shipping.address === '12 Mabini St', 'read saved shipping');
  r = await req('PUT', '/api/auth/shipping', { name: 'Maria Santos', address: '99 New St', city: 'Quezon City' }, tokenB);
  check(r.status === 200 && r.data.shipping.address === '99 New St', 'second account saves own shipping');
  r = await get('/api/auth/shipping', tokenA);
  check(r.data.shipping.address === '12 Mabini St', 'one account cannot see the shipping of another');
  r = await req('DELETE', '/api/auth/shipping', undefined, tokenB);
  check(r.status === 204, 'delete saved shipping returns 204');
  r = await get('/api/auth/shipping', tokenB);
  check(r.status === 200 && r.data.shipping === null, 'deleted shipping is gone');

  /* ---------------- orders linked to accounts ---------------- */
  group('Orders and accounts');

  r = await req('POST', '/api/carts');
  const cartA = r.data.id;
  r = await req('POST', `/api/carts/${cartA}/items`, { product_id: sofa.id, variant_id: sofa.variants[0].id, quantity: 1 });
  check(r.status === 201, 'user A adds a sofa to the cart');
  r = await req('POST', '/api/orders', { cart_id: cartA, customer: { address: '12 Mabini St', city: 'Manila' } }, tokenA);
  check(r.status === 201 && r.data.order.user_id === userA.id, 'logged-in order is linked to the user');
  check(r.data.order.customer.name === 'Juan Cruz' && r.data.order.customer.email === 'juan@example.com', 'name and email default to the account');
  const orderA = r.data.order.order_number;

  r = await req('POST', '/api/carts');
  const cartB = r.data.id;
  r = await req('POST', `/api/carts/${cartB}/items`, { product_id: sofa.id, variant_id: sofa.variants[2].id, quantity: 1 });
  r = await req('POST', '/api/orders', { cart_id: cartB, customer: { name: 'Maria Santos', email: 'maria@example.com', address: '9 Osmena Blvd', city: 'Davao' } }, tokenB);
  check(r.status === 201 && r.data.order.user_id === userB.id, 'order is linked to user B');
  const orderB = r.data.order.order_number;
  r = await get('/api/auth/shipping', tokenB);
  check(r.status === 200 && r.data.shipping && r.data.shipping.address === '9 Osmena Blvd' && r.data.shipping.city === 'Davao' && r.data.shipping.name === 'Maria Santos', 'signed-in order saves the shipping details', r.data);

  r = await req('POST', '/api/carts');
  const cartX = r.data.id;
  r = await req('POST', `/api/carts/${cartX}/items`, { product_id: sofa.id, variant_id: sofa.variants[0].id, quantity: 1 });
  r = await req('POST', '/api/orders', { cart_id: cartX, customer: { name: 'Bad Token', email: 'badtoken@example.com', address: '1 Ayala Ave', city: 'Makati' } }, 'bogus-token');
  check(r.status === 201 && r.data.order.user_id === null, 'order with a bad token is saved as a guest order');

  r = await get(`/api/orders/${orderA}`);
  check(r.status === 401, 'linked order without token returns 401');
  r = await get(`/api/orders/${orderA}`, tokenB);
  check(r.status === 403, 'linked order with another user token returns 403');
  r = await get(`/api/orders/${orderA}`, tokenA);
  check(r.status === 200 && r.data.order.order_number === orderA, 'linked order with the owner token returns 200');
  r = await get(`/api/orders/${guestOrder.order_number}`);
  check(r.status === 200, 'guest order is readable by number');
  r = await get(`/api/orders/${guestOrder.order_number}`, tokenA);
  check(r.status === 200, 'guest order is readable by number with a token');

  r = await get('/api/orders');
  check(r.status === 401, 'order list without token returns 401');
  r = await get('/api/orders', tokenA);
  check(r.status === 200 && r.data.orders.length === 1 && r.data.orders[0].order_number === orderA, 'order list shows only user A orders');
  r = await get('/api/orders', tokenB);
  check(r.status === 200 && r.data.orders.length === 1 && r.data.orders[0].order_number === orderB, 'order list shows only user B orders');

  /* ---------------- order status and cancel ---------------- */
  group('Order status and cancel');

  r = await get('/api/products/nordvik-3-seat-sofa');
  const beforeCancel = { product: r.data.stock, variant: r.data.variants[0].stock };
  r = await req('POST', '/api/carts');
  const cartC = r.data.id;
  r = await req('POST', `/api/carts/${cartC}/items`, { product_id: sofa.id, variant_id: sofa.variants[0].id, quantity: 2 });
  check(r.status === 201, 'add 2 sofas for the cancel test');
  r = await req('POST', '/api/orders', { cart_id: cartC, customer: juan }, tokenA);
  check(r.status === 201 && r.data.order.status === 'pending' && r.data.order.can_cancel === true, 'account order starts as pending');
  const orderC = r.data.order.order_number;

  r = await req('POST', `/api/orders/${orderC}/cancel`, undefined);
  check(r.status === 401, 'cancel a linked order without token returns 401');
  r = await req('POST', `/api/orders/${orderC}/cancel`, undefined, tokenB);
  check(r.status === 403, 'another user cannot cancel the order');
  r = await req('POST', `/api/orders/${orderC}/cancel`, undefined, tokenA);
  check(r.status === 200 && r.data.order.status === 'cancelled' && r.data.order.can_cancel === false, 'the owner can cancel the order');
  r = await get('/api/products/nordvik-3-seat-sofa');
  check(
    r.data.stock === beforeCancel.product && r.data.variants[0].stock === beforeCancel.variant,
    'cancel puts stock back on the product and the option',
    { stock: r.data.stock, variant: r.data.variants[0].stock, before: beforeCancel }
  );
  r = await req('POST', `/api/orders/${orderC}/cancel`, undefined, tokenA);
  check(r.status === 409, 'cancelling twice returns 409');

  r = await req('POST', '/api/carts');
  const cartG = r.data.id;
  r = await req('POST', `/api/carts/${cartG}/items`, { product_id: cushion.id, variant_id: cushion.variants[0].id, quantity: 1 });
  r = await req('POST', '/api/orders', { cart_id: cartG, customer: maria });
  const guestCancel = r.data.order.order_number;
  check(r.status === 201 && r.data.order.can_cancel === true, 'new guest order can be cancelled');
  r = await req('POST', `/api/orders/${guestCancel}/cancel`);
  check(r.status === 400, 'guest cancel without an email returns 400');
  r = await req('POST', `/api/orders/${guestCancel}/cancel`, { email: 'other@example.com' });
  check(r.status === 403, 'guest cancel with a wrong email returns 403');
  r = await req('POST', `/api/orders/${guestCancel}/cancel`, { email: 'maria@example.com' });
  check(r.status === 200 && r.data.order.status === 'cancelled', 'guest can cancel with the order email');
  r = await req('POST', `/api/orders/${guestCancel}/cancel`, { email: 'MARIA@example.com' });
  check(r.status === 409, 'email match ignores case and the order is already cancelled');

  // Staff status changes need the admin key.
  const admin = { 'X-Admin-Key': 'test-admin-key' };
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'shipped' });
  check(r.status === 401, 'status change without admin key returns 401');
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'shipped' }, undefined, { 'X-Admin-Key': 'wrong-key' });
  check(r.status === 401, 'status change with a wrong admin key returns 401');
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'flying' }, undefined, admin);
  check(r.status === 422, 'unknown status returns 422');
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'delivered' }, undefined, admin);
  check(r.status === 409, 'an order cannot skip from pending to delivered');
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'confirmed' }, undefined, admin);
  check(r.status === 200 && r.data.order.status === 'confirmed', 'staff confirm a pending order');
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'shipped' }, undefined, admin);
  check(r.status === 200 && r.data.order.status === 'shipped', 'staff mark an order as shipped');
  r = await req('POST', `/api/orders/${orderA}/cancel`, undefined, tokenA);
  check(r.status === 409, 'the owner cannot cancel a shipped order');
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'cancelled' }, undefined, admin);
  check(r.status === 409, 'a shipped order cannot be cancelled');
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'delivered' }, undefined, admin);
  check(r.status === 200 && r.data.order.status === 'delivered' && r.data.order.can_cancel === false, 'staff mark an order as delivered');
  r = await req('PATCH', `/api/orders/${orderA}/status`, { status: 'confirmed' }, undefined, admin);
  check(r.status === 409, 'a delivered order cannot change');
  r = await req('PATCH', '/api/orders/HH-000000-0000/status', { status: 'confirmed' }, undefined, admin);
  check(r.status === 404, 'status change on an unknown order returns 404');

  r = await req('POST', '/api/carts');
  const cartD = r.data.id;
  r = await req('POST', `/api/carts/${cartD}/items`, { product_id: sofa.id, variant_id: sofa.variants[0].id, quantity: 1 });
  r = await req('POST', '/api/orders', { cart_id: cartD, customer: juan }, tokenB);
  const orderD = r.data.order.order_number;
  r = await req('PATCH', `/api/orders/${orderD}/status`, { status: 'cancelled' }, undefined, admin);
  check(r.status === 200 && r.data.order.status === 'cancelled', 'staff can cancel a pending order');

  /* ---------------- staff orders and roles ---------------- */
  group('Staff orders and roles');

  r = await req('POST', '/api/auth/register', { name: 'Staff User', email: 'staff@example.com', password: 'staffpass1' });
  check(r.status === 201 && r.data.user.role === 'customer', 'new accounts are customers by default');
  const staffId = r.data.user.id;
  let staffToken = r.data.token;

  r = await get('/api/staff/orders');
  check(r.status === 401, 'the staff order list needs a login');
  r = await get('/api/staff/orders', staffToken);
  check(r.status === 403, 'a customer cannot list all orders');
  r = await req('PATCH', `/api/orders/${orderD}/status`, { status: 'confirmed' }, staffToken);
  check(r.status === 403, 'a customer cannot change an order status');

  db.prepare("UPDATE users SET role = 'staff' WHERE id = ?").run(staffId);
  r = await get('/api/auth/me', staffToken);
  check(r.status === 200 && r.data.user.role === 'staff', 'the account shows the staff role after the change');
  r = await get('/api/staff/orders', staffToken);
  check(r.status === 200 && r.data.orders.length >= 3, 'staff can list all orders', r.data.orders?.length);
  r = await get('/api/staff/orders?status=cancelled', staffToken);
  check(
    r.status === 200 && r.data.orders.length > 0 && r.data.orders.every((o) => o.status === 'cancelled'),
    'staff can filter orders by status'
  );
  r = await get('/api/staff/orders?status=flying', staffToken);
  check(r.status === 422, 'staff order list with an unknown status returns 422');

  r = await req('POST', '/api/carts');
  const cartE = r.data.id;
  r = await req('POST', `/api/carts/${cartE}/items`, { product_id: sofa.id, variant_id: sofa.variants[0].id, quantity: 1 });
  r = await req('POST', '/api/orders', { cart_id: cartE, customer: juan }, tokenA);
  const orderE = r.data.order.order_number;
  r = await req('PATCH', `/api/orders/${orderE}/status`, { status: 'confirmed' }, staffToken);
  check(r.status === 200 && r.data.order.status === 'confirmed', 'staff can confirm an order with a login, no admin key');
  r = await req('PATCH', `/api/orders/${orderE}/status`, { status: 'shipped' }, staffToken);
  check(r.status === 200 && r.data.order.status === 'shipped', 'staff can ship an order with a login');
  r = await req('PATCH', `/api/orders/${orderE}/status`, { status: 'delivered' }, staffToken);
  check(r.status === 200 && r.data.order.status === 'delivered' && r.data.order.can_cancel === false, 'staff can deliver an order with a login');
  r = await get('/api/orders', staffToken);
  check(r.status === 200 && r.data.orders.length === 0, 'a staff account still sees only its own orders in My orders');

  // A staff login also works after a fresh login.
  r = await req('POST', '/api/auth/login', { email: 'staff@example.com', password: 'staffpass1' });
  check(r.status === 200 && r.data.user.role === 'staff', 'login returns the staff role');
  staffToken = r.data.token;
  r = await get('/api/staff/orders', staffToken);
  check(r.status === 200, 'the new staff session can list all orders');

  /* ---------------- login and register limits ---------------- */
  group('Login and register limits');

  r = await req('POST', '/api/auth/register', { name: 'Limit User', email: 'limit@example.com', password: 'limitpass1' });
  check(r.status === 201, 'register a user for the login limit test');

  for (let i = 0; i < 5; i++) {
    r = await req('POST', '/api/auth/login', { email: 'limit@example.com', password: `wrongpass${i}` });
  }
  check(r.status === 401, 'five wrong passwords return 401');
  r = await req('POST', '/api/auth/login', { email: 'limit@example.com', password: 'limitpass1' });
  check(r.status === 429 && r.data.error.details.retry_after_seconds > 0, 'login is blocked after 5 wrong passwords, even with the right one');
  r = await req('POST', '/api/auth/login', { email: 'juan@example.com', password: 'secret123' });
  check(r.status === 200, 'the login limit applies to one email only');

  let regStatus = 0;
  let tries = 0;
  while (regStatus !== 429 && tries < 30) {
    r = await req('POST', '/api/auth/register', { name: 'Spam User', email: `spam${tries}@example.com`, password: 'spampass1' });
    regStatus = r.status;
    tries++;
  }
  check(regStatus === 429 && r.data.error.details.retry_after_seconds > 0, 'register is limited to 20 new accounts per hour from one address', tries);
} catch (err) {
  failures.push(`Unexpected error: ${err.stack || err.message}`);
  console.log(`\nFAIL  Unexpected error: ${err.stack || err.message}`);
} finally {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  rmSync(tempDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log('Failed checks:');
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(failures.length ? 1 : 0);
