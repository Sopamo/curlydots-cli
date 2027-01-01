// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the searched code contains templates
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import {
  type KeySearchResult,
  type SearchOptions,
  searchCodeContext,
} from '../../../../src/services/code-context/search';

const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

type Options = Partial<Omit<SearchOptions, 'keys' | 'searchDir'>>;

/** Searches a project with the given files; usages come back as `path:line` (1-indexed). */
async function search(files: Record<string, string>, keys: string[], options: Options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'code-context-'));
  directories.push(directory);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  const results = await searchCodeContext({
    keys,
    searchDir: directory,
    extensions: [],
    ...options,
  });
  const get = (key: string): KeySearchResult => {
    const result = results.get(key);
    if (!result) throw new Error(`No result for ${key}`);
    return result;
  };
  return {
    get,
    usages: (key: string) =>
      get(key).usages.map(
        ({ filePath, line }) =>
          `${relative(directory, filePath).replaceAll('\\', '/')}:${line + 1}`,
      ),
  };
}

describe('key spellings', () => {
  const cases: Array<[name: string, file: string, code: string, key: string]> = [
    ['plain call', 'a.ts', "t('menu.open')", 'menu.open'],
    ['pipe separators', 'a.tsx', '_t("menu|open")', 'menu.open'],
    ['namespace with colon', 'a.ts', "t('common:menu.open')", 'menu.open'],
    ['namespace that is part of the key', 'a.ts', "t('menu:open')", 'menu.open'],
    ['i18next plural', 'a.ts', "t('files', { count })", 'files_other'],
    ['ordinal plural', 'a.ts', "t('place', { count, ordinal: true })", 'place_ordinal_one'],
    ['nested plural', 'a.ts', "t('files.count', { count })", 'files.count.other'],
    ['source text as key', 'a.ts', "t('Save changes?')", 'Save changes?'],
    ['escaped quote', 'a.ts', "t('Don\\'t save')", "Don't save"],
    ['backticks', 'a.ts', 't(`menu.open`)', 'menu.open'],
    ['Angular pipe', 'a.html', "<b>{{ 'menu.open' | translate }}</b>", 'menu.open'],
    ['Vue attribute', 'a.vue', '<a :title="$t(\'menu.open\')" />', 'menu.open'],
    ['React attribute', 'a.tsx', '<Trans i18nKey="menu.open" />', 'menu.open'],
    ['Handlebars helper', 'a.html', '<b>{{t "menu.open"}}</b>', 'menu.open'],
    ['call over several lines', 'a.ts', "t(\n  'menu.open',\n)", 'menu.open'],
  ];
  for (const [name, file, code, key] of cases) {
    it(`finds: ${name}`, async () => {
      const { usages } = await search({ [file]: code }, [key]);
      expect(usages(key)).toHaveLength(1);
    });
  }

  it('does not take a longer key for its prefix', async () => {
    const { get } = await search({ 'a.ts': "t('menu.open.now'); t('my-menu.open')" }, [
      'menu.open',
    ]);
    expect(get('menu.open').missing?.reason).toBe('not-found');
  });
});

describe('key prefixes from the surrounding code', () => {
  it('resolves useTranslations and keyPrefix', async () => {
    const { usages } = await search(
      {
        'a.tsx': "const t = useTranslations('members');\nt('title');",
        'b.tsx': "const { t } = useTranslation('ns', { keyPrefix: 'groups' });\nt('title');",
      },
      ['members.title', 'groups.title'],
    );
    expect(usages('members.title')).toEqual(['a.tsx:2']);
    expect(usages('groups.title')).toEqual(['b.tsx:2']);
  });

  it('uses the closest declaration above', async () => {
    const code = [
      "function A() { const t = useTranslations('a');",
      "  return t('title'); }",
      "function B() { const t = useTranslations('b');",
      "  return t('title'); }",
    ].join('\n');
    const { usages } = await search({ 'x.tsx': code }, ['a.title', 'b.title']);
    expect(usages('a.title')).toEqual(['x.tsx:2']);
    expect(usages('b.title')).toEqual(['x.tsx:4']);
  });
});

describe('keys assembled at runtime', () => {
  const keys = ['errors.timeout', 'errors.offline'];
  const cases: Array<[name: string, code: string]> = [
    ['template literal', 't(`errors.${code}`)'],
    ['concatenation', "t('errors.' + code)"],
  ];
  for (const [name, code] of cases) {
    it(`finds: ${name}`, async () => {
      const { get, usages } = await search({ 'a.ts': code }, keys);
      for (const key of keys) {
        expect(usages(key)).toEqual(['a.ts:1']);
        expect(get(key).isDynamic).toBe(true);
      }
    });
  }

  it('matches the text after the gap too', async () => {
    const { get } = await search({ 'a.ts': 't(`steps.${type}.title`)' }, [
      'steps.belt.title',
      'steps.belt.hint',
    ]);
    expect(get('steps.belt.title').usages).toHaveLength(1);
    expect(get('steps.belt.hint').usages).toHaveLength(0);
  });

  it('resolves a prefix constant to the exact key', async () => {
    const code = "const SECTION = 'settings.about';\nt(`${SECTION}.title`);";
    const { get, usages } = await search({ 'a.ts': code }, ['settings.about.title']);
    expect(usages('settings.about.title')).toEqual(['a.ts:2']);
    expect(get('settings.about.title').isDynamic).toBe(false);
  });

  it('prefers a direct usage', async () => {
    const { get, usages } = await search(
      { 'a.ts': 't(`errors.${code}`)', 'b.ts': "t('errors.timeout')" },
      keys,
    );
    expect(usages('errors.timeout')).toEqual(['b.ts:1']);
    expect(get('errors.timeout').isDynamic).toBe(false);
  });

  it('needs proof when most keys with the prefix are used directly', async () => {
    const direct = ['save', 'close', 'open', 'edit', 'copy', 'paste', 'undo', 'redo'];
    const { get } = await search(
      {
        'a.ts': direct.map((name) => `t('common.${name}');`).join('\n'),
        'b.ts': "// days and hours\nconst DAYS = ['sunday'];\nt(`common.${DAYS[day]}`);",
      },
      [...direct, 'sunday', 'and'].map((name) => `common.${name}`),
    );
    expect(get('common.sunday').isDynamic).toBe(true);
    expect(get('common.and').usages).toHaveLength(0);
  });
});

describe('generated accessors', () => {
  const names = Array.from({ length: 24 }, (_, i) => `text_number_${i}`);

  it('learns the object that holds the texts', async () => {
    const code = names
      .map((name) => `context.t.${name.replace(/_(\w)/g, (_, c) => c.toUpperCase())};`)
      .join('\n');
    const { usages } = await search({ 'a.dart': code }, names);
    expect(usages('text_number_0')).toEqual(['a.dart:1']);
    expect(usages('text_number_23')).toEqual(['a.dart:24']);
  });

  it('ignores enums that share some words with the keys', async () => {
    const { get } = await search({ 'a.ts': 'LibraryTab.Movies; LibraryTab.Other;' }, ['Movies']);
    expect(get('Movies').usages).toHaveLength(0);
  });
});

describe('markup', () => {
  it('finds source texts marked for translation', async () => {
    const texts = ['Show date', 'Hide date', 'Show time', 'Hide time', 'Show all'];
    const html = texts.map((text) => `<label class="trn">${text}</label>`).join('\n');
    const { usages } = await search({ 'a.html': html }, texts);
    expect(usages('Hide date')).toEqual(['a.html:2']);
  });
});

describe('false matches', () => {
  it('does not take common words in other code for keys', async () => {
    const code = [
      "window.addEventListener('close', stop);",
      "import x from 'close';",
      '<div class="close" />',
      "if (state === 'close') stop();",
    ].join('\n');
    const { get } = await search({ 'a.tsx': code }, ['close']);
    expect(get('close')).toEqual({
      usages: [],
      isDynamic: false,
      missing: { reason: 'ambiguous' },
    });
  });

  it('finds a common word in a translation call', async () => {
    const { usages } = await search({ 'a.ts': "on('close');\nt('close');" }, ['close']);
    expect(usages('close')).toEqual(['a.ts:2']);
  });

  it('learns translation functions with unusual names', async () => {
    const words = ['apply', 'cancel', 'close', 'open', 'save', 'edit'];
    const code = words.map((word) => `say('${word}');`).join('\n');
    const { usages } = await search({ 'a.ts': code }, words);
    expect(usages('save')).toEqual(['a.ts:5']);
  });

  it('uses all known keys to learn, and only returns the wanted ones', async () => {
    const words = ['apply', 'cancel', 'close', 'open', 'save', 'edit'];
    const files = { 'a.ts': words.map((word) => `say('${word}');`).join('\n') };
    const alone = await search(files, ['save']);
    expect(alone.get('save').usages).toHaveLength(0);
    const { get, usages } = await search(files, ['save'], { knownKeys: words });
    expect(usages('save')).toEqual(['a.ts:5']);
    expect(() => get('edit')).toThrow();
  });
});

describe('files', () => {
  it('ignores tests and comments, and says so', async () => {
    const { get } = await search(
      {
        'a.test.ts': "t('menu.open')",
        'tests/b.ts': "it('works', () => t('menu.open'))",
        'c.ts': "// t('menu.close')\n/* t('menu.close') */",
      },
      ['menu.open', 'menu.close'],
    );
    expect(get('menu.open').missing).toEqual({ reason: 'tests-or-comments' });
    expect(get('menu.close').missing).toEqual({ reason: 'tests-or-comments' });
  });

  it('searches a feature folder that is named test', async () => {
    const { usages } = await search({ 'components/test/Runner.vue': "{{ $t('menu.open') }}" }, [
      'menu.open',
    ]);
    expect(usages('menu.open')).toEqual(['components/test/Runner.vue:1']);
  });

  it('ignores translation files, also for glob patterns', async () => {
    const { get } = await search(
      {
        'apps/web/texts/en.ts': "export default { title: 'menu.open' }",
        'locales/de.json': '{"menu.open": "menu.open"}',
      },
      ['menu.open'],
      { translationsDirs: ['apps/*/texts'] },
    );
    expect(get('menu.open').missing?.reason).toBe('not-found');
  });

  it('names the extension that is missing in the search', async () => {
    const { get } = await search({ 'a.ts': 'x', 'b.php': "<?= t('menu.open') ?>" }, ['menu.open'], {
      extensions: ['.ts'],
    });
    expect(get('menu.open')).toEqual({
      usages: [],
      isDynamic: false,
      missing: { reason: 'other-extension', extension: '.php' },
    });
  });
});

it('ranks translation calls first and spreads usages over files', async () => {
  const { usages } = await search(
    {
      'a.ts': "const route = 'menu.open';\nt('menu.open');\nt('menu.open');",
      'b.ts': "t('menu.open');",
    },
    ['menu.open'],
  );
  const found = usages('menu.open');
  expect(found.slice(0, 2).sort()).toEqual(['a.ts:2', 'b.ts:1']);
  expect(found.slice(2)).toEqual(['a.ts:3', 'a.ts:1']);
});
