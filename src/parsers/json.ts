import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Parser } from '../types';
import { applyCatalogValues, indexCatalog, listDefinitions } from './json-catalog.mjs';

async function readCatalog(file: string): Promise<Record<string, unknown>> {
  return parseCatalog(file, await readFile(file, 'utf8'));
}

function parseCatalog(file: string, raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse JSON catalog ${file}: ${message}`);
  }
}

export const jsonParser: Parser = {
  name: 'json',

  async export(langDir, options) {
    const file = `${langDir}.json`;
    const raw = await readFile(file, 'utf8');
    const catalog = parseCatalog(file, raw);

    // The caller compares repeated keys itself, which indexCatalog would refuse.
    if (options?.onDefinition) {
      const definitions = listDefinitions(raw);
      options.onFile?.(file);
      for (const definition of definitions) {
        options.onDefinition({ filePath: file, ...definition });
      }
      return new Map(
        definitions.flatMap(({ key, value }) =>
          value === null ? [] : [[key, value] as [string, string]],
        ),
      );
    }

    const { values, skipped } = indexCatalog(catalog);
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
