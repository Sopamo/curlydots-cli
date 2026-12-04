import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Parser } from '../types';
import { applyCatalogValues, indexCatalog } from './json-catalog.mjs';

async function readCatalog(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, 'utf8'));
}

export const jsonParser: Parser = {
  name: 'json',

  async export(langDir) {
    const file = `${langDir}.json`;
    const { values, skipped } = indexCatalog(await readCatalog(file));
    for (const key of skipped) {
      console.warn(`Warning: Key '${key}' in ${file} is not a string, skipping`);
    }
    return new Map(Object.entries(values));
  },

  async import(langDir, translations, sourceLangDir) {
    const file = `${langDir}.json`;
    let existing: Record<string, unknown>;
    let existed = true;
    try {
      existing = await readCatalog(file);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      existing = {};
      existed = false;
    }

    const source = sourceLangDir ? await readCatalog(`${sourceLangDir}.json`) : existing;
    const { catalog, changedKeys } = applyCatalogValues(existing, translations, source);
    if (changedKeys === 0) {
      return { filesCreated: 0, filesModified: 0, keysWritten: 0 };
    }

    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
    return {
      filesCreated: existed ? 0 : 1,
      filesModified: existed ? 1 : 0,
      keysWritten: changedKeys,
    };
  },
};
