// Builds dist/, the website Cloudflare serves (npm run deploy runs this first):
// - public/home.html becomes the home page (/), and the game (public/index.html) moves to /play
// - three.js is copied in from node_modules (the local server, server.js, serves it from there instead)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), out, { recursive: true });
fs.renameSync(path.join(out, 'index.html'), path.join(out, 'play.html'));
fs.renameSync(path.join(out, 'home.html'), path.join(out, 'index.html'));
fs.mkdirSync(path.join(out, 'vendor'));
for (const file of ['three.module.js', 'three.core.js']) {
  fs.copyFileSync(path.join(root, 'node_modules', 'three', 'build', file), path.join(out, 'vendor', file));
}
console.log(`Built ${path.relative(root, out)}/`);
