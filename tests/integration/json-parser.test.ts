import { expect, it, spyOn } from 'bun:test';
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

it('accepts reserved-looking keys and skips non-string values with a warning', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'curlydots-json-'));
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await writeFile(
      join(dir, 'en.json'),
      JSON.stringify({
        editor: { prototype: 'Create prototype', constructor: 'Builder' },
        save: 'Save',
        count: 5,
        pending: null,
        enabled: true,
        steps: ['One', null],
      }),
    );
    const exported = await jsonParser.export(join(dir, 'en'));
    expect(Object.fromEntries(exported)).toEqual({
      'editor.prototype': 'Create prototype',
      'editor.constructor': 'Builder',
      save: 'Save',
      'steps.0': 'One',
    });
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      `Warning: Key 'count' in ${join(dir, 'en.json')} is not a string, skipping`,
      `Warning: Key 'pending' in ${join(dir, 'en.json')} is not a string, skipping`,
      `Warning: Key 'enabled' in ${join(dir, 'en.json')} is not a string, skipping`,
      `Warning: Key 'steps.1' in ${join(dir, 'en.json')} is not a string, skipping`,
    ]);

    await writeFile(join(dir, 'de.json'), '{"save":null}');
    await jsonParser.import(
      join(dir, 'de'),
      new Map([
        ['save', 'Speichern'],
        ['editor.prototype', 'Prototyp erstellen'],
        ['steps.0', 'Eins'],
      ]),
      join(dir, 'en'),
    );
    expect(JSON.parse(await readFile(join(dir, 'de.json'), 'utf8'))).toEqual({
      save: 'Speichern',
      editor: { prototype: 'Prototyp erstellen' },
      steps: ['Eins', null],
    });

    await writeFile(join(dir, 'fr.json'), '{"__proto__":{"polluted":"yes"}}');
    await expect(jsonParser.export(join(dir, 'fr'))).rejects.toThrow(
      'Invalid translation key segment',
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  } finally {
    warn.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it('rejects mismatched objects and arrays without changing the catalog', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'curlydots-json-'));
  try {
    const source = join(dir, 'en');
    const target = join(dir, 'de');
    const original = '{"menu":["Erste"]}';
    await writeFile(`${source}.json`, '{"menu":{"title":"Title","item":{"name":"Name"}}}');
    await writeFile(`${target}.json`, original);

    for (const key of ['menu.title', 'menu.item.name']) {
      await expect(jsonParser.import(target, new Map([[key, 'Titel']]), source)).rejects.toThrow(
        `Conflicting structure for ${key}`,
      );
      expect(await readFile(`${target}.json`, 'utf8')).toBe(original);
    }

    await expect(jsonParser.import(source, new Map([['menu.0', 'First']]), target)).rejects.toThrow(
      'Conflicting structure for menu.0',
    );

    await jsonParser.import(target, new Map([['menu.0', 'Neu']]), source);
    expect(await jsonParser.export(target)).toEqual(new Map([['menu.0', 'Neu']]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
