// Build script for the live demo Worker.
// It joins the seed data and the Worker app into one file with no imports.
// Run with "npm run build:worker".
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const seed = readFileSync(path.join(root, 'src', 'seed-data.js'), 'utf8')
  .replace(/^export const /gm, 'const ');
const app = readFileSync(path.join(__dirname, 'app.js'), 'utf8');

const outDir = path.join(__dirname, 'dist');
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'index.js');
writeFileSync(outFile, `${seed}\n\n${app}`);
console.log(`Built ${path.relative(root, outFile)} (${Math.round(readFileSync(outFile).length / 1024)} KB)`);
