import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { exportFirCoefficients } from '../src/fir-export.js';

const coefficients = Array.from({ length: 512 }, (_, index) => Math.fround((index - 255) * 0.001));
coefficients[0] = -0;
coefficients[1] = 2 ** -149;
coefficients[2] = Math.fround(-3.4028234663852886e38);

async function target(t: TestContext) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'dsp408-fir-export-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return join(dir, 'FIR Ä.txt');
}

test('FIR export verifies the data before selecting a destination and atomically saves 512 Float32 decimals', async t => {
  const path = await target(t);
  await fs.writeFile(path, 'previous');
  const actions: string[] = [];
  const result = await exportFirCoefficients(async () => {
    actions.push('read');
    return coefficients;
  }, async () => {
    assert.equal(await fs.readFile(path, 'utf8'), 'previous');
    actions.push('select');
    return path;
  });
  assert.deepEqual(result, { status: 'saved', fileName: 'FIR Ä.txt' });
  assert.deepEqual(actions, ['read', 'select']);
  const text = await fs.readFile(path, 'utf8');
  assert.ok(text.endsWith('\n'));
  const lines = text.trimEnd().split('\n');
  assert.equal(lines[0], '-0.0');
  assert.deepEqual(lines.map(line => Math.fround(Number(line))), coefficients);
  assert.deepEqual(await fs.readdir(dirname(path)), [basename(path)]);
});

test('a cancelled save opens no file and an unsuccessful read never shows the save dialog', async t => {
  const path = await target(t);
  assert.deepEqual(await exportFirCoefficients(async () => coefficients, async () => undefined), { status: 'cancelled' });
  await assert.rejects(exportFirCoefficients(async () => { throw new Error('incomplete data'); }, async () => {
    assert.fail('Do not show the save dialog after an incomplete device read.');
  }), /incomplete data/i);
  await assert.rejects(exportFirCoefficients(async () => coefficients.slice(1), async () => {
    assert.fail('Do not show the save dialog with fewer than 512 taps.');
  }), /incomplete or invalid/i);
  assert.deepEqual(await fs.readdir(dirname(path)), []);
});

test('a destination replacement failure preserves the previous file and removes the temporary sibling', async t => {
  const path = await target(t);
  await fs.writeFile(path, 'previous');
  const rename = t.mock.method(fs, 'rename', async (source: string, destination: string) => {
    assert.equal(dirname(source), dirname(path));
    assert.equal(destination, path);
    assert.equal((await fs.readFile(source, 'utf8')).trimEnd().split('\n').length, 512);
    assert.equal(await fs.readFile(path, 'utf8'), 'previous');
    throw new Error('destination in use');
  });
  await assert.rejects(exportFirCoefficients(async () => coefficients, async () => path), /FIR coefficient file could not be saved/i);
  assert.equal(rename.mock.callCount(), 1);
  assert.equal(await fs.readFile(path, 'utf8'), 'previous');
  assert.deepEqual(await fs.readdir(dirname(path)), [basename(path)]);
});
