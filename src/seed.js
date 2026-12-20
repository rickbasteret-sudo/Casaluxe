// Run with "npm run seed" to reset the database and load fresh demo data.
import { resetAndSeed, db } from './server.js';

resetAndSeed();

const stats = db.prepare(`
  SELECT
    (SELECT COUNT(*) FROM categories) AS categories,
    (SELECT COUNT(*) FROM products) AS products,
    (SELECT COUNT(*) FROM product_variants) AS variants
`).get();

console.log(`Seeded database: ${stats.categories} categories, ${stats.products} products, ${stats.variants} variants.`);
db.close();
