// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the searched code contains templates
import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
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
async function search(
  files: Record<string, string>,
  keys: string[],
  options: Options = {},
  prepare?: (directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'code-context-'));
  directories.push(directory);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  await prepare?.(directory);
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
    ['tagged template', 'a.ts', 't`Save changes`', 'Save changes'],
    ['tagged template with values', 'a.ts', 't`Hello ${user.name}!`', 'Hello {name}!'],
    ['namespace option', 'a.ts', "t('open', { ns: 'menu' })", 'menu.open'],
    ['selector function', 'a.ts', 't($ => $.menu.open)', 'menu.open'],
    ['joined strings in C', 'a.cpp', 'tr("Save all "\n   "changes")', 'Save all changes'],
    ['concatenated text', 'a.ts', "t('Save all ' +\n  'changes')", 'Save all changes'],
    ['unicode escape', 'a.ts', "t('Loading file\\u2026')", 'Loading file…'],
    ['Android code', 'a.kt', 'getString(R.string.menu_open)', 'menu_open'],
    ['Android code in a chain', 'a.kt', 'text(R.string.menu_open).format(1)', 'menu_open'],
    ['Android layout', 'a.xml', '<Button android:text="@string/menu_open" />', 'menu_open'],
    ['Eclipse manifest', 'plugin.xml', '<view name="%menu.open" />', 'menu.open'],
    ['marker in a template', 'a.html', '<b>%LANG:menu_open%</b>', 'menu_open'],
    [
      'text in a component',
      'a.tsx',
      '<Trans>Save <b>all</b> files</Trans>',
      'Save <0>all</0> files',
    ],
    ['text in a Handlebars block', 'a.hbs', '{{#tr}}Save all files{{/tr}}', 'Save all files'],
    ['multi-line helper', 'a.hbs', '{{t "Save all\n    files"}}', 'Save all files'],
    [
      'form of a plural message',
      'a.hbs',
      '{{t "{count, plural, one {# new file} other {# new files}}"}}',
      '{count, plural, one {# new file} other {# new files}}',
    ],
    ['apostrophe in a comment', 'a.ts', "// don't\nt('menu.open') // isn't", 'menu.open'],
    ['parameter in the key', 'a.dart', "t('menu.open')", 'menu(rich).open'],
    [
      'Blade template with a color',
      'a.blade.php',
      `<td style="color: #333;">{{ __('menu.open') }}</td>`,
      'menu.open',
    ],
    ['shell argument', 'a.sh', 'echo "$(translate menu.open.now)"', 'menu.open.now'],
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

describe('helpers and variables for a part of the catalog', () => {
  it('follows a helper that adds the start of the key', async () => {
    const { usages } = await search(
      { 'a.ts': "const say = (key) => t(`alerts.${key}`);\nsay('saved');\nsay('failed');" },
      ['alerts.saved', 'alerts.failed'],
    );
    expect(usages('alerts.saved')[0]).toBe('a.ts:2');
    expect(usages('alerts.failed')[0]).toBe('a.ts:3');
  });

  it('follows an exported helper into other files', async () => {
    const { usages } = await search(
      {
        'say.ts': 'export function say(key) { return t(`alerts.${key}`); }',
        'a.ts': "import { say } from './say';\nsay('saved');\nsay('failed');",
      },
      ['alerts.saved', 'alerts.failed'],
    );
    expect(usages('alerts.saved')[0]).toBe('a.ts:2');
  });

  it('follows a variable for a part of a typed catalog', async () => {
    const { usages } = await search(
      { 'a.tsx': 'const copy = i18n.t.menu.file;\ncopy.open;\ncopy.saveAs;' },
      ['menu.file.open', 'menu.file.saveAs'],
    );
    expect(usages('menu.file.open')).toEqual(['a.tsx:2']);
    expect(usages('menu.file.saveAs')).toEqual(['a.tsx:3']);
  });
});

describe('scopes end', () => {
  const keys = ['shop.title', 'bank.title', 'title'];

  it('ignores declarations that are commented out', async () => {
    const code =
      "const t = useTranslations('shop');\n// const t = useTranslations('bank');\nt('title');";
    const { get, usages } = await search({ 'a.ts': code }, keys);
    expect(usages('shop.title')).toEqual(['a.ts:3']);
    expect(get('bank.title').usages).toHaveLength(0);
  });

  it('with a declaration without namespace', async () => {
    const code = [
      'function A() {',
      "  const t = useTranslations('shop');",
      "  return t('title');",
      '}',
      'function B() {',
      '  const t = useTranslations();',
      "  return t('title');",
      '}',
    ].join('\n');
    const { usages } = await search({ 'a.ts': code }, keys);
    expect(usages('shop.title')).toEqual(['a.ts:3']);
    expect(usages('title')).toEqual(['a.ts:7']);
  });

  it('with the block of the declaration', async () => {
    const code = [
      'function A() {',
      "  const t = useTranslations('shop');",
      "  return t('title');",
      '}',
      "const B = () => t('title');",
    ].join('\n');
    const { usages } = await search({ 'a.ts': code }, keys);
    expect(usages('shop.title')).toEqual(['a.ts:3']);
    expect(usages('title')).toEqual(['a.ts:5']);
  });

  it('a helper does not change functions with the same name elsewhere', async () => {
    const { usages } = await search(
      {
        'say.ts': "export function say(key) { return t(`alerts.${key}`); }\nsay('saved');",
        'b.ts': "function say(x) { console.log(x); }\nsay('saved');\nsay('failed');",
      },
      ['alerts.saved', 'alerts.failed'],
    );
    expect(usages('alerts.saved')).toEqual(['say.ts:2']);
    expect(usages('alerts.failed')).toEqual(['say.ts:1']);
  });

  it('the named namespace wins over the one of the function', async () => {
    const keys = ['shop.errors.failed', 'bank.errors.failed', 'errors.failed'];
    const scope = "const t = useTranslations('shop');\n";
    const option = await search(
      { 'a.ts': `${scope}t(\`errors.${'${code}'}\`, { ns: 'bank' });` },
      keys,
    );
    expect(keys.filter((key) => option.usages(key).length > 0)).toEqual(['bank.errors.failed']);
    const selector = await search(
      { 'a.ts': `${scope}t($ => $.errors.failed, { ns: 'bank' });` },
      keys,
    );
    expect(keys.filter((key) => selector.usages(key).length > 0)).toEqual(['bank.errors.failed']);
    const constant = await search(
      { 'a.ts': `${scope}const SECTION = 'errors';\nt(\`${'${SECTION}'}.failed\`);` },
      keys,
    );
    expect(keys.filter((key) => constant.usages(key).length > 0)).toEqual(['shop.errors.failed']);
  });

  it('the namespace wins for keys assembled at runtime', async () => {
    for (const call of ['t(`errors.${code}`)', "t('errors.' + code)"]) {
      const { get } = await search({ 'a.ts': `const t = useTranslations('shop');\n${call};` }, [
        'shop.errors.failed',
        'errors.failed',
      ]);
      expect(get('shop.errors.failed').usages).toHaveLength(1);
      expect(get('errors.failed').usages).toHaveLength(0);
    }
  });
});

it('does not take paths for namespaces', async () => {
  const code = "const file = join('docs', name);\nfile.startsWith(`${directory}${separator}`);";
  const { get } = await search({ 'a.ts': code }, ['docs.title', 'docs.intro']);
  expect(get('docs.title').usages).toHaveLength(0);
});

describe('spellings learned from the project', () => {
  const actions = ['open.file', 'close.file', 'save.file', 'print.page', 'undo.step'];
  const calls = actions.map((action) => `t('${action}');`).join('\n');

  it('learns the start of the keys that the code leaves out', async () => {
    const { usages } = await search(
      { 'a.ts': calls },
      actions.map((action) => `translation.${action}`),
    );
    expect(usages('translation.save.file')).toEqual(['a.ts:3']);
  });

  it('learns nothing from a single text', async () => {
    const { get } = await search({ 'a.ts': "log('open.file')" }, ['translation.open.file']);
    expect(get('translation.open.file').usages).toHaveLength(0);
  });

  it('tells equal endings apart by names in the file', async () => {
    const namespaces = ['users', 'groups', 'teams', 'roles', 'files'];
    const files = Object.fromEntries(
      namespaces.map((name) => [
        `${name}/page.ts`,
        `t('${name}.only.text');\nt('${name}.more.text');\nt('${name}.last.text');\nt('page.title');`,
      ]),
    );
    const endings = ['only.text', 'more.text', 'last.text'];
    const { usages } = await search(files, [
      ...namespaces.flatMap((name) => endings.map((ending) => `app.${name}.${ending}`)),
      ...namespaces.map((name) => `app.${name}.page.title`),
    ]);
    expect(usages('app.users.only.text')).toEqual(['users/page.ts:1']);
  });

  const texts = Array.from({ length: 24 }, (_, i) => `Show the page number ${i}`);
  const sourceTexts = new Map(texts.map((text, i) => [`page_${i}`, text]));

  it('finds source texts when the code contains them instead of the keys', async () => {
    const { usages } = await search(
      { 'a.ts': texts.map((text) => `t('${text}');`).join('\n') },
      [...sourceTexts.keys()],
      { sourceTexts },
    );
    expect(usages('page_7')).toEqual(['a.ts:8']);
  });

  it('ignores source texts when the code contains the keys', async () => {
    const { usages } = await search(
      {
        'a.ts': [...sourceTexts.keys()].map((key) => `t('${key}');`).join('\n'),
        'b.ts': texts.map((text) => `t('${text}');`).join('\n'),
      },
      [...sourceTexts.keys()],
      { sourceTexts },
    );
    expect(usages('page_7')).toEqual(['a.ts:8']);
  });
});

describe('keys assembled at runtime', () => {
  const keys = ['errors.timeout', 'errors.offline'];
  const cases: Array<[name: string, code: string]> = [
    ['template literal', 't(`errors.${code}`)'],
    ['concatenation', "t('errors.' + code)"],
    ['namespace option', "t(`${code}`, { ns: 'errors' })"],
    ['namespace of the function', "const t = useTranslations('errors'); t(`${code}`)"],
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

  it('matches every part of a longer concatenation', async () => {
    const { get } = await search({ 'a.ts': "t('steps.' + type + '.title.' + size)" }, [
      'steps.belt.title.small',
      'steps.belt.hint.small',
    ]);
    expect(get('steps.belt.title.small').usages).toHaveLength(1);
    expect(get('steps.belt.hint.small').usages).toHaveLength(0);
  });

  it('understands the string formats of other languages', async () => {
    const { get } = await search(
      {
        'a.swift': 'let a = t("errors.\\(code)")',
        'b.rs': 'let b = t(&format!("steps.{name}.title"));',
        'c.py': 'c = t(f"states.{name}")',
      },
      ['errors.timeout', 'steps.belt.title', 'states.open'],
    );
    expect(get('errors.timeout').usages).toHaveLength(1);
    expect(get('steps.belt.title').usages).toHaveLength(1);
    expect(get('states.open').usages).toHaveLength(1);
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

describe('unusual input', () => {
  it('stays fast with many values in a row', async () => {
    const keys = Array.from({ length: 50 }, (_, i) => `errors.${'a'.repeat(35)}${i}`);
    const start = performance.now();
    const { get } = await search({ 'a.ts': `t(\`errors.${'${x}'.repeat(11)}zzz\`)` }, keys);
    expect(get(keys[0] ?? '').usages).toHaveLength(0);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('stays fast with long names and chains', async () => {
    const start = performance.now();
    const long = ['a', 'a.', 'a-', ' ', '(', '{', '${', '<a '].map((part) =>
      part.repeat(50_000 / part.length),
    );
    const files = Object.fromEntries(
      long.flatMap((text, i) =>
        ['ts', 'html', 'sh'].map((extension) => [
          `${i}.${extension}`,
          `t('menu.open')\n${text}\n${'\n'.repeat(200)}`,
        ]),
      ),
    );
    await search(files, ['menu.open']);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('does not read a dollar sign in a plain string as a value', async () => {
    const { get, usages } = await search({ 'a.ts': 't("price.$USD")' }, [
      'price.$USD',
      'price.tax',
    ]);
    expect(usages('price.$USD')).toEqual(['a.ts:1']);
    expect(get('price.tax').usages).toHaveLength(0);
  });

  it('reports the line of the text in markup', async () => {
    const { usages } = await search({ 'a.tsx': '<Trans>\r\n  Save all files\r\n</Trans>' }, [
      'Save all files',
    ]);
    expect(usages('Save all files')).toEqual(['a.tsx:2']);
  });

  it('does not take jQuery and Go templates for selector functions', async () => {
    const { get } = await search(
      { 'a.js': "$.post('/api'); $.isArray(x);", 'b.tmpl': '{{if $.IsMirror}}{{$.Mirror}}{{end}}' },
      ['post', 'is_array', 'filter.is_mirror', 'mirror'],
    );
    for (const key of ['post', 'is_array', 'filter.is_mirror', 'mirror']) {
      expect(get(key).usages).toHaveLength(0);
    }
  });

  it('accepts a word in front of the key only in translation calls', async () => {
    const names = ['name', 'password', 'host', 'port', 'email', 'role'].map(
      (name) => `user.${name}`,
    );
    const { get, usages } = await search(
      {
        'a.ts': "config.get('database.user.name');\nt('plugin.order.created');",
        'b.ts': names.map((name) => `config.get('database.${name}');`).join('\n'),
      },
      [...names, 'order.created'],
    );
    for (const name of names) expect(get(name).usages).toHaveLength(0);
    expect(usages('order.created')).toEqual(['a.ts:2']);
  });

  it('accepts names of object properties as keys', async () => {
    const keys = ['constructor', '__proto__', 'toString.valueOf'];
    const { usages } = await search({ 'a.ts': keys.map((key) => `t('${key}');`).join('\n') }, keys);
    expect(keys.map((key) => usages(key))).toEqual([['a.ts:1'], ['a.ts:2'], ['a.ts:3']]);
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
  it('never reads files with secrets or links', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'outside-'));
    directories.push(outside);
    await writeFile(join(outside, 'secret.ts'), "t('menu.open')");
    const line = "t('menu.open')";
    const files = {
      '.env': line,
      '.env.local': line,
      'config/prod.env': line,
      'config/secrets.yml': line,
      'deploy/server.pem': line,
      '.dev.vars': line,
      '.env-production': line,
      'env.local': line,
      'app.secret': line,
      'terraform.tfvars.json': line,
      '.envrc.local': line,
      'auth.json': line,
      'config/secrets.jsonc': line,
      'config/database.yml': line,
      'a.ts': "import './link';",
    };
    for (const extensions of [[], ['.ts', '.env', '.yml', '.pem']]) {
      const { get } = await search(files, ['menu.open'], { extensions }, async (directory) => {
        await symlink(join(outside, 'secret.ts'), join(directory, 'link.ts'));
      });
      expect(get('menu.open').usages).toHaveLength(0);
    }
  });

  it('does not take permissions in settings that are code for keys', async () => {
    const files = Object.fromEntries(
      [
        'settings.py',
        'config/production.js',
        'config/services.php',
        'config/secrets.ts',
        'src/a.ts',
      ].map((path) => [
        path,
        "SECRET = 'abc'\nSCOPE = 'user:read'\nNAMES = ['user|read', 'x.user.read']",
      ]),
    );
    const { get } = await search(files, ['user.read']);
    expect(get('user.read').usages).toHaveLength(0);
    const markup = await search({ 'settings.xml': '<scope>user:read</scope>' }, ['user.read']);
    expect(markup.get('user.read').usages).toHaveLength(0);
    const metric = await search(
      { 'appsettings.json': '{"Metric": "users.count"}', 'settings.py': "METRIC = 'users.count'" },
      ['users.count_one', 'users.count_other'],
    );
    expect(metric.get('users.count_other').usages).toHaveLength(0);
  });

  it.each([
    ['settings.py', "SCOPE = 'user:' + 'read'"],
    ['settings.py', "SCOPE = 'user.' 'read'"],
    ['settings.py', "METRIC = 'users.count'"],
    ['settings.py', "SCOPE = f'user.{name}'"],
    ['config/secrets.ts', "const resource = 'user';\nconst scope = `${resource}:read`;"],
    ['config/secrets.ts', "const resource = 'user';\nconst scope = `${resource}.read`;"],
    ['config/secrets.ts', "const scope = 'user.' + name;"],
    ['appsettings.json', '{"Metric": "%users.count%"}'],
    ['deploy.sh', "METRIC='%users.count%'"],
    ['deploy.sh', "SCOPE='user:' 'read'"],
    ['client.go', 'scope := "user:" + "read"'],
    ...['config.production.ts', 'config/production/metrics.ts', 'src/env.server.mjs'].map(
      (path) => [path, "const resource = 'user';\nconst a = [`${resource}:read`, 'users.count'];"],
    ),
    ['settings.py', "METRICS = ['users.count', 'users.count_other_regions']"],
    ['settings.py', "METRICS = ['users.count', 'all-users.count_other']"],
    ['plugin.xml', '<scope name="user." + name />'],
    ['settings.xml.dist', '<metric>users.count</metric>'],
  ])('needs the key itself in settings: %s with %s', async (path, line) => {
    const { get } = await search(
      { [path]: `token: abc\n${line}` },
      ['user.read', 'users.count_other'],
      {
        knownKeys: ['user.read', 'user.write', 'users.count', 'users.count_other'],
      },
    );
    expect(get('user.read').usages).toHaveLength(0);
    expect(get('users.count_other').usages).toHaveLength(0);
  });

  it('does not transfer what it learned from other files to settings', async () => {
    const names = ['home', 'team', 'bills', 'help', 'about', 'search'];
    const list = (write: (name: string) => string) => names.map(write).join('\n');
    const code = `const x = 'user';\nexport const metrics = { name: 'users.count', scope: \`\${x}:read\` };
      check('users.count'); check('user:read'); check('user.' + id); scope: 'user.' + id;`;
    const { usages } = await search(
      {
        'src/navigation.ts': list((name) => `{ name: 'nav.${name}', scope: 'nav.${name}' },`),
        'src/calls.ts': list((name) => `check('nav.${name}');`),
        'config/production/metrics.ts': code,
      },
      ['user.read', 'users.count_other'],
      { knownKeys: names.map((name) => `nav.${name}`) },
    );
    expect(usages('user.read')).toEqual([]);
    expect(usages('users.count_other')).toEqual([]);
  });

  it('finds keys of a menu in the settings', async () => {
    const { usages } = await search(
      {
        'config/menu.ts':
          "export default [{ labelKey: 'common:menu.open' }, { text: 'menu.close' }];",
      },
      ['menu.open', 'menu.close'],
    );
    expect(usages('menu.open')).toEqual(['config/menu.ts:1']);
    expect(usages('menu.close')).toEqual(['config/menu.ts:1']);
  });

  it('does not take permissions in settings for keys', async () => {
    const { get, usages } = await search(
      {
        'config/app.yml': 'token: abc\nscope: "user:read"',
        'deploy.conf': 'scope = "user|read"',
        'a.ts': "t('user:read')",
        'theme.json': '{"title": "theme.dark.title"}',
      },
      ['user.read', 'theme.dark.title'],
    );
    expect(usages('user.read')).toEqual(['a.ts:1']);
    expect(get('theme.dark.title').usages).toHaveLength(1);
  });

  it('reads code whose name sounds like a secret', async () => {
    const { usages } = await search({ 'pages/secrets.tsx': "t('menu.open')" }, ['menu.open']);
    expect(usages('menu.open')).toEqual(['pages/secrets.tsx:1']);
  });

  it('returns the same usages every time', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`${String(i).padStart(2, '0')}.ts`, "t('menu.open')"]),
    );
    const { usages } = await search(files, ['menu.open']);
    expect(usages('menu.open')).toEqual(
      Object.keys(files)
        .sort()
        .map((name) => `${name}:1`),
    );
  });

  it('understands all glob patterns for translation directories', async () => {
    const { get } = await search(
      { 'apps/web/texts/en.ts': "export default { title: 'menu.open' }" },
      ['menu.open'],
      { translationsDirs: ['apps/*/{texts,copy}'] },
    );
    expect(get('menu.open').missing?.reason).toBe('not-found');
  });

  it('understands absolute translation directories', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'code-context-'));
    directories.push(directory);
    await mkdir(join(directory, 'texts'));
    await writeFile(join(directory, 'texts/en.ts'), "t('menu.open')");
    const results = await searchCodeContext({
      keys: ['menu.open'],
      searchDir: directory,
      extensions: [],
      translationsDirs: [join(directory, 'texts')],
    });
    expect(results.get('menu.open')?.usages).toHaveLength(0);
  });

  it('finds translation files in the root, and code next to languages', async () => {
    const { usages } = await search(
      { 'en.ts': "t('menu.open')", 'src/a.ts': "t('menu.open')", 'ui.ts': "t('menu.open')" },
      ['menu.open'],
      { translationsDirs: ['.'] },
    );
    expect(usages('menu.open')).toEqual(['src/a.ts:1', 'ui.ts:1']);
    const nested = await search(
      { 'web/en.ts': "t('menu.open')", 'web/src/a.ts': "t('menu.open')" },
      ['menu.open'],
      { translationsDirs: ['web'] },
    );
    expect(nested.usages('menu.open')).toEqual(['web/src/a.ts:1']);
  });

  it('ignores generated code also with --extensions', async () => {
    const { get } = await search({ 'a.generated.ts': "t('menu.open')" }, ['menu.open'], {
      extensions: ['.ts'],
    });
    expect(get('menu.open').usages).toHaveLength(0);
  });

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

  it('ignores generated code', async () => {
    const { get } = await search({ 'routes.gen.ts': "t('menu.open')" }, ['menu.open']);
    expect(get('menu.open').usages).toHaveLength(0);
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
