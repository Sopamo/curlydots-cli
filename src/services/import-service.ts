/**
 * Import Service
 *
 * Orchestrates importing translated CSV data back to translation files.
 * Handles CSV parsing, filtering, and delegating file writing to parsers.
 */

import { join } from 'node:path';
import type { ImportError, ImportResult, Parser, TranslationRow } from '../types';
import { readCsv } from './csv-reader';

/**
 * Run import operation: read CSV and write translations to files
 *
 * @param csvPath - Path to translated CSV file
 * @param translationsDir - Base translations directory
 * @param parser - Parser to use for writing files
 * @returns Import result summary
 */
export async function runImport(
  csvPath: string,
  translationsDir: string,
  parser: Parser,
): Promise<ImportResult> {
  // Read and parse CSV
  const rows = await readCsv(csvPath);

  if (rows.length === 0) {
    throw new Error('CSV file is empty');
  }

  // Filter rows with valid translations
  const validRows: TranslationRow[] = [];
  let rowsSkipped = 0;

  for (const row of rows) {
    if (row.translatedValue && row.translatedValue.trim() !== '') {
      validRows.push(row);
    } else {
      rowsSkipped++;
    }
  }

  if (validRows.length === 0) {
    throw new Error('No valid translations found in CSV (all rows have empty translated_value)');
  }

  // Each import writes translations for one language pair.
  const firstRow = validRows[0];
  if (!firstRow) {
    throw new Error('No valid translations found in CSV (all rows have empty translated_value)');
  }
  const targetLanguage = firstRow.targetLanguage;

  if (!targetLanguage) {
    throw new Error('No target language found in CSV');
  }

  const usesJson = parser.name === 'json';
  const sourceLanguage = firstRow.sourceLanguage;
  const languageCode = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i;
  if (usesJson && (!languageCode.test(sourceLanguage) || !languageCode.test(targetLanguage))) {
    throw new Error('Expected source_language and target_language to be locale codes in the CSV');
  }

  // Build translation map (key -> value)
  const translations = new Map<string, string>();
  const errors: ImportError[] = [];

  for (const row of validRows) {
    if (row.sourceLanguage !== sourceLanguage || row.targetLanguage !== targetLanguage) {
      throw new Error('All translated rows must have the same source_language and target_language');
    }

    const key = row.translationKey;
    const value = row.translatedValue;

    if (!key || key.trim() === '') {
      errors.push({
        translationKey: key || '(empty)',
        reason: 'Empty translation key',
      });
      continue;
    }

    if (!usesJson && !key.includes('.')) {
      errors.push({
        translationKey: key,
        reason: 'Key must contain file prefix (e.g., "generic.welcome")',
      });
      continue;
    }

    translations.set(key, value);
  }

  if (translations.size === 0) {
    throw new Error('No valid translation keys found in CSV');
  }

  // Build target language directory path
  const langDir = join(translationsDir, targetLanguage);

  // Import translations using parser
  const sourceLangDir = usesJson ? join(translationsDir, sourceLanguage) : undefined;
  const parserResult = await parser.import(langDir, translations, sourceLangDir);

  return {
    targetLanguage,
    filesCreated: parserResult.filesCreated,
    filesModified: parserResult.filesModified,
    keysImported: parserResult.keysWritten,
    rowsSkipped,
    errors,
  };
}
