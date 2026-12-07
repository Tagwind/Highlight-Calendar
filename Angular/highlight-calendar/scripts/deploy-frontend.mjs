import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const src = resolve('dist/highlight-calendar/browser');
const dest = resolve(process.env.FRONTEND_DEST ?? '../../VanillaJs/frontend');

if (!existsSync(resolve(src, 'index.html'))) {
  console.error(`Build output not found at ${src}. Did the build fail?`);
  process.exit(1);
}
if (basename(dest) !== 'frontend') {
  console.error(`Refusing to clear ${dest}: the folder must be named "frontend".`);
  process.exit(1);
}

// Clear old files first so stale hashed bundles don't pile up
if (existsSync(dest)) {
  for (const entry of readdirSync(dest))
    rmSync(resolve(dest, entry), { recursive: true, force: true });
} else {
  mkdirSync(dest, { recursive: true });
}
cpSync(src, dest, { recursive: true });
console.log(`Copied build to ${dest}`);
