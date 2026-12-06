#!/usr/bin/env node
// Builds the static site with a version stamp that cannot silently be missing.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const version = (process.env.PUBLIC_SITE_VERSION || pkg.version || '').trim();

if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`refusing to build: invalid version ${JSON.stringify(version)}`);
  process.exit(1);
}

const astro = 'node_modules/.bin/astro';
if (!existsSync(astro)) {
  console.error('refusing to build: astro is not installed (run npm ci)');
  process.exit(1);
}

execFileSync(astro, ['build'], {
  stdio: 'inherit',
  env: { ...process.env, PUBLIC_SITE_VERSION: version },
});

writeFileSync('dist/VERSION', `${version}\n`);

const html = readFileSync('dist/index.html', 'utf8');
if (!html.includes(`data-site-version="${version}"`)) {
  console.error(`dist/index.html does not carry data-site-version="${version}"`);
  process.exit(1);
}

console.log(`stamped dist/ with PUBLIC_SITE_VERSION=${version}`);
