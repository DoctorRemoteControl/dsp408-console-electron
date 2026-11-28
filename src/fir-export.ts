import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { FIR_EXPORT_TAPS } from './protocol.js';
import type { FirExportResult } from './types.js';

async function writeAtomic(filePath: string, text: string): Promise<void> {
  const temporaryPath = join(dirname(filePath), `.dsp408-fir-${randomUUID()}.tmp`);
  const file = await fs.open(temporaryPath, 'wx', 0o600);
  try {
    try {
      await file.writeFile(text, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(temporaryPath, filePath);
  } catch (error) {
    await fs.unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

export async function exportFirCoefficients(
  read: () => Promise<readonly number[]>, choosePath: () => Promise<string | undefined>,
): Promise<FirExportResult> {
  const coefficients = await read();
  if (coefficients.length !== FIR_EXPORT_TAPS) throw new Error('The FIR coefficient readback is incomplete or invalid.');
  const lines: string[] = [];
  for (const value of coefficients) {
    if (!Number.isFinite(value) || !Object.is(Math.fround(value), value)) {
      throw new Error('The FIR coefficient readback is incomplete or invalid.');
    }
    lines.push(Object.is(value, -0) ? '-0.0' : value.toString());
  }
  const filePath = await choosePath();
  if (!filePath) return { status: 'cancelled' };
  try {
    await writeAtomic(filePath, lines.join('\n') + '\n');
  } catch (error) {
    throw new Error('The FIR coefficient file could not be saved.', { cause: error });
  }
  return { status: 'saved', fileName: basename(filePath) };
}
