const { createHash } = require('node:crypto');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const directory = join(__dirname, '..', 'console');
const hostFiles = ['console-ui.json', 'console-adapter.js', 'package.json'];
const { revision, sha256 } = JSON.parse(readFileSync(join(directory, 'console-ui.json'), 'utf8'));
if (!/^[0-9a-f]{40}$/.test(revision) || !sha256 || typeof sha256 !== 'object' ||
    Array.isArray(sha256) || !Object.hasOwn(sha256, 'index.html')) {
  throw new Error('Invalid shared console manifest');
}

const expected = new Set(hostFiles);
for (const [name, digest] of Object.entries(sha256)) {
  if (expected.has(name) || !/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error('Invalid shared console entry: ' + name);
  }
  expected.add(name);
}
for (const file of readdirSync(directory, { withFileTypes: true })) {
  if (!file.isFile() || !expected.delete(file.name)) {
    throw new Error('Unexpected console asset: ' + file.name);
  }
  if (Object.hasOwn(sha256, file.name)) {
    const digest = createHash('sha256').update(readFileSync(join(directory, file.name))).digest('hex');
    if (digest !== sha256[file.name]) throw new Error('Modified shared console asset: ' + file.name);
  }
}
if (expected.size) throw new Error('Missing console assets: ' + [...expected].join(', '));
console.log('Verified ' + Object.keys(sha256).length + ' shared console assets from ' + revision);
