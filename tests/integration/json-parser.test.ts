import { expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runImport } from '../../src/commands/import';
import { jsonParser } from '../../src/parsers/json';

it('round-trips JSON catalogs through the built-in parser and CSV import', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'curlydots-json-'));
  try {
    const source = { save: 'Sauver', 'Search...': 'Chercher', ui: { tips: ['Un', 'Deux'] } };
    await writeFile(join(dir, 'fr.json'), JSON.stringify(source));
    const target = join(dir, 'de.json');
    await writeFile(target, '{"keep":"Behalten"}');
    const csv = join(dir, 'translated.csv');
    await writeFile(
      csv,
      [
        'translation_key,source_value,source_language,target_language,code_context,translation_context,translated_value',
        'save,Sauver,fr,de,[],[],Speichern',
        'Search...,Chercher,fr,de,[],[],Suchen',
        'ui.tips.0,Un,fr,de,[],[],Eins',
        'ui.tips.1,Deux,fr,de,[],[],Zwei',
      ].join('\n'),
    );

    const config = { csvPath: csv, translationsDir: dir, parser: 'json' };
    expect(await runImport(config)).toMatchObject({
      success: true,
      summary: { keysImported: 4 },
    });
    const saved = await readFile(target, 'utf8');
    expect(JSON.parse(saved)).toEqual({
      keep: 'Behalten',
      save: 'Speichern',
      'Search...': 'Suchen',
      ui: { tips: ['Eins', 'Zwei'] },
    });
    const exported = await jsonParser.export(join(dir, 'de'));
    expect(exported.get('ui.tips.1')).toBe('Zwei');
    expect(exported.get('Search...')).toBe('Suchen');
    expect(await runImport(config)).toMatchObject({
      success: true,
      summary: { filesModified: 0, keysImported: 0 },
    });
    expect(await readFile(target, 'utf8')).toBe(saved);

    await writeFile(join(dir, 'en.json'), '{"a.b":"one","a":{"b":"two"}}');
    await expect(jsonParser.export(join(dir, 'en'))).rejects.toThrow('Ambiguous translation key');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
