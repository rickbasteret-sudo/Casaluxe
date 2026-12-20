// Run with "npm run staff -- user@example.com" to give an account the staff role.
// The account must exist first. Register it on the storefront, then run this.
import { db } from './server.js';

const email = (process.argv[2] || '').trim().toLowerCase();
if (!email) {
  console.error('Usage: npm run staff -- user@example.com');
  process.exit(1);
}
const user = db.prepare('SELECT id, name, email, role FROM users WHERE email = ?').get(email);
if (!user) {
  console.error(`No account with email ${email}. Register it on the storefront first.`);
  db.close();
  process.exit(1);
}
db.prepare("UPDATE users SET role = 'staff' WHERE id = ?").run(user.id);
console.log(`${user.name} (${user.email}) is now staff. Log in again on the storefront to see Staff orders.`);
db.close();
