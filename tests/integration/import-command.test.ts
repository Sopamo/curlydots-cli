/**
 * Import Command Integration Tests
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('import-command integration', () => {
  let testFixturesDir = '';

  beforeEach(async () => {
    testFixturesDir = await mkdtemp(join(tmpdir(), 'import-command-'));
  });

  afterEach(async () => {
    await rm(testFixturesDir, { recursive: true, force: true });
  });

  it('should import translated CSV to translation files end-to-end', async () => {
    const csvPath = join(testFixturesDir, 'translated.csv');
    const translationsDir = join(testFixturesDir, 'translations');

    // Create translated CSV (simulating output from translate command)
    const csvContent = `translation_key,source_value,source_language,target_language,code_context,translation_context,translated_value
generic.welcome,Welcome,en,de,[],[],"Willkommen"
generic.goodbye,Goodbye,en,de,[],[],"Auf Wiedersehen"
auth.login,Login,en,de,[],[],"Anmelden"`;

    await writeFile(csvPath, csvContent, 'utf-8');

    // Import and run (dynamic import to get fresh module)
    const { runImport } = await import('../../src/commands/import');

    const result = await runImport({
      csvPath,
      translationsDir,
      parser: 'node-module',
    });

    expect(result.success).toBe(true);
    expect(result.summary?.keysImported).toBe(3);
    expect(result.summary?.filesCreated).toBe(2); // generic.js and auth.js

    // Verify files were created
    expect(existsSync(join(translationsDir, 'de', 'generic.js'))).toBe(true);
    expect(existsSync(join(translationsDir, 'de', 'auth.js'))).toBe(true);

    // Verify content
    const { nodeModuleParser } = await import('../../src/parsers/node-module');
    const exported = await nodeModuleParser.export(join(translationsDir, 'de'));

    expect(exported.get('generic.welcome')).toBe('Willkommen');
    expect(exported.get('generic.goodbye')).toBe('Auf Wiedersehen');
    expect(exported.get('auth.login')).toBe('Anmelden');
  });

  it.each([
    ['source', 'fr,de'],
    ['target', 'en,fr'],
  ])('rejects mixed %s languages before writing any translations', async (_, languages) => {
    const csvPath = join(testFixturesDir, 'mixed.csv');
    const catalogs = { en: '{"save":"Save"}', de: '{"save":"Sichern"}', fr: '{"save":"Sauver"}' };
    for (const [locale, contents] of Object.entries(catalogs)) {
      await writeFile(join(testFixturesDir, `${locale}.json`), contents);
    }
    await writeFile(
      csvPath,
      `translation_key,source_value,source_language,target_language,code_context,translation_context,translated_value
save,Save,en,de,[],[],Speichern
save,Save,${languages},[],[],Autre`,
    );

    const { runImport } = await import('../../src/commands/import');
    const result = await runImport({ csvPath, translationsDir: testFixturesDir, parser: 'json' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('same source_language and target_language');
    for (const [locale, contents] of Object.entries(catalogs)) {
      expect(await readFile(join(testFixturesDir, `${locale}.json`), 'utf8')).toBe(contents);
    }
  });

  it('should handle CSV with some empty translations', async () => {
    const csvPath = join(testFixturesDir, 'partial.csv');
    const translationsDir = join(testFixturesDir, 'translations');

    const csvContent = `translation_key,source_value,source_language,target_language,code_context,translation_context,translated_value
generic.hello,Hello,en,de,[],[],"Hallo"
generic.world,World,fr,it,[],[],""
generic.test,Test,en,de,[],[],"Test-de"`;

    await writeFile(csvPath, csvContent, 'utf-8');

    const { runImport } = await import('../../src/commands/import');

    const result = await runImport({
      csvPath,
      translationsDir,
      parser: 'node-module',
    });

    expect(result.success).toBe(true);
    expect(result.summary?.keysImported).toBe(2);
    expect(result.summary?.rowsSkipped).toBe(1);

    const { nodeModuleParser } = await import('../../src/parsers/node-module');
    const exported = await nodeModuleParser.export(join(translationsDir, 'de'));

    expect(exported.get('generic.hello')).toBe('Hallo');
    expect(exported.get('generic.test')).toBe('Test-de');
    expect(exported.has('generic.world')).toBe(false);
  });

  it('should merge with existing translation files', async () => {
    const csvPath = join(testFixturesDir, 'updates.csv');
    const translationsDir = join(testFixturesDir, 'translations');
    const deLangDir = join(translationsDir, 'de');

    // Create existing translation file
    await mkdir(deLangDir, { recursive: true });
    await writeFile(
      join(deLangDir, 'generic.js'),
      `module.exports = {\n  existing: 'Bestehend',\n};\n`,
      'utf-8',
    );

    // Create CSV with new translations
    const csvContent = `translation_key,source_value,source_language,target_language,code_context,translation_context,translated_value
generic.newKey,New Key,en,de,[],[],"Neuer Schlüssel"`;

    await writeFile(csvPath, csvContent, 'utf-8');

    const { runImport } = await import('../../src/commands/import');

    const result = await runImport({
      csvPath,
      translationsDir,
      parser: 'node-module',
    });

    expect(result.success).toBe(true);
    expect(result.summary?.filesModified).toBe(1);
    expect(result.summary?.filesCreated).toBe(0);

    const { nodeModuleParser } = await import('../../src/parsers/node-module');
    const exported = await nodeModuleParser.export(deLangDir);

    // Both old and new keys should exist
    expect(exported.get('generic.existing')).toBe('Bestehend');
    expect(exported.get('generic.newKey')).toBe('Neuer Schlüssel');
  });

  it('should fail gracefully for non-existent CSV', async () => {
    const csvPath = join(testFixturesDir, 'nonexistent.csv');
    const translationsDir = join(testFixturesDir, 'translations');

    const { runImport } = await import('../../src/commands/import');

    const result = await runImport({
      csvPath,
      translationsDir,
      parser: 'node-module',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('not found');
  });
});
