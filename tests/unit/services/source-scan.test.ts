import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getParser, type Parser, registerParser } from '../../../src/parsers';
import { jsonParser } from '../../../src/parsers/json';
import { nodeModuleParser } from '../../../src/parsers/node-module';
import { catalogFileMatcher, scanSource } from '../../../src/services/source-upload/scan';

let repo = '';

beforeEach(async () => {
  // Other test files empty the shared registry.
  registerParser(nodeModuleParser);
  registerParser(jsonParser);
  repo = await mkdtemp(join(tmpdir(), 'curlydots-scan-'));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

async function write(file: string, content: string): Promise<void> {
  await mkdir(dirname(join(repo, file)), { recursive: true });
  await writeFile(join(repo, file), content);
}

function scan(parser: string | Parser, ...paths: string[]) {
  const found = typeof parser === 'string' ? getParser(parser) : parser;
  if (!found) throw new Error('Unknown parser');
  return scanSource({ parser: found, repoPath: repo, paths, language: 'en' });
}

const customParser = (run: Parser['export']): Parser => ({
  name: 'custom',
  export: run,
  import: async () => ({ filesCreated: 0, filesModified: 0, keysWritten: 0 }),
});

describe('scanSource', () => {
  it('keeps every definition of a JSON catalog with its line, also repeated and unusable ones', async () => {
    await write(
      'locales/en.json',
      '{\n  "a": "1 \\"x\\" {\\n",\n  "a": "2",\n  "b": { "c": " ", "d": [null, "e"] },\n  "b.c": "3"\n}',
    );

    const { paths, definitions, errors } = await scan('json', 'locales');

    const file = 'locales/en.json';
    expect(errors).toEqual([]);
    expect(paths).toEqual([{ path: 'locales', files: [file] }]);
    expect(definitions).toEqual([
      { key: 'a', file, line: 2, value: '1 "x" {\n' },
      { key: 'a', file, line: 3, value: '2' },
      { key: 'b.c', file, line: 4, value: ' ' },
      { key: 'b.d.0', file, line: 4, value: null },
      { key: 'b.d.1', file, line: 4, value: 'e' },
      { key: 'b.c', file, line: 5, value: '3' },
    ]);
  });

  it('names module files that define nothing', async () => {
    await write(
      'locales/en/shop.js',
      'module.exports = { cart: "Cart", max: 5, "a.b": "x", a: { b: "y" } };',
    );
    await write('locales/en/empty.js', 'module.exports = {};');
    await write('locales/en/index.js', 'module.exports = {};');

    const { paths, definitions } = await scan('node-module', 'locales');

    expect(paths[0]?.files).toEqual(['locales/en/empty.js', 'locales/en/shop.js']);
    expect(definitions.map(({ key, value }) => [key, value])).toEqual([
      ['shop.cart', 'Cart'],
      ['shop.max', null],
      ['shop.a.b', 'x'],
      ['shop.a.b', 'y'],
    ]);
  });

  it('counts a directory once when two paths lead to it, and lists its files for both', async () => {
    await write('apps/one/locales/en.json', '{ "a": "A" }');
    await write('apps/two/locales/de.json', '{ "b": "B" }');
    await write('node_modules/pkg/locales/en.json', '{ "c": "C" }');

    const result = await scan('json', 'apps/one/locales', '**/locales');

    expect(result.paths).toEqual([
      { path: 'apps/one/locales', files: ['apps/one/locales/en.json'] },
      { path: '**/locales', files: ['apps/one/locales/en.json'] },
    ]);
    expect(result.definitions).toHaveLength(1);
    expect(result.skippedDirectories).toEqual(['apps/two/locales']);
    expect(result.errors).toEqual([]);
  });

  it('reads only the selected file, even next to a broken one', async () => {
    await write('locales/en/shop.js', 'module.exports = { cart: "Cart" };');
    await write('locales/en/broken.js', 'module.exports = {');

    const selected = await scan('node-module', 'locales/en/shop.js');
    expect(selected.errors).toEqual([]);
    expect(selected.definitions.map(({ key }) => key)).toEqual(['shop.cart']);

    const directory = await scan('node-module', 'locales');
    expect(directory.errors).toEqual([
      { file: 'locales/en/broken.js', reason: expect.stringContaining('SyntaxError') },
    ]);
    expect(directory.errors[0]?.reason).not.toContain(repo);
  });

  it.each([
    ['gone', 'gone', 'does not exist'],
    ['apps/*/locales', 'apps/*/locales', 'Nothing matches'],
    ['locales', 'locales/en', 'no such file'],
    ['README.md', 'README.md', 'does not belong to the source language'],
    ['locales/en/notes.txt', 'locales/en/notes.txt', 'does not read this file'],
  ])('reports %s as an error', async (path, file, reason) => {
    await write('README.md', '');
    await write('locales/en/notes.txt', '');

    const { errors } = await scan(path === 'locales' ? 'json' : 'node-module', path);

    expect(errors).toEqual([{ file, reason: expect.stringContaining(reason) }]);
  });

  it('accepts a parser without callbacks, but does not trust it to name files', async () => {
    await write('locales/en/x.po', '');
    const parser = customParser(async () => new Map([['a', 'A']]));

    const result = await scan(parser, 'locales');

    expect(result.reportsFiles).toBe(false);
    expect(result.paths).toEqual([{ path: 'locales', files: [] }]);
    expect(result.definitions).toEqual([{ key: 'a', file: 'locales/en', line: null, value: 'A' }]);
    expect((await scan(parser, 'locales/en/x.po')).errors[0]?.reason).toContain('whole directory');
  });

  it('refuses a parser that returns a key it did not report', async () => {
    await write('locales/en/x.po', '');
    const parser = customParser(async (langDir, options) => {
      const filePath = join(langDir, 'x.po');
      options?.onFile?.(filePath);
      options?.onDefinition?.({ filePath, key: 'a', value: 'A', line: 3 });
      return new Map([
        ['a', 'A'],
        ['forgotten', 'F'],
      ]);
    });

    const { definitions, errors } = await scan(parser, 'locales');

    expect(definitions).toEqual([{ key: 'a', file: 'locales/en/x.po', line: 3, value: 'A' }]);
    expect(errors[0]?.reason).toContain('"forgotten"');
  });
});

it('recognizes the translation files of every language, but no application code', () => {
  const isCatalog = catalogFileMatcher(
    [{ file: 'src/i18n/en/shop.js' }, { file: 'locales/en.json' }],
    'en',
  );

  expect(['src/i18n/en/shop.js', 'src/i18n/de/shop.js', 'locales/de.json'].map(isCatalog)).toEqual([
    true,
    true,
    true,
  ]);
  expect(
    ['src/i18n/index.js', 'src/i18n/de/other.js', 'locales/en.jsonx', 'src/shop.js'].map(isCatalog),
  ).toEqual([false, false, false, false]);
});
