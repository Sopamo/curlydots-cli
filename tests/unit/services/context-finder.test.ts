import { beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extractContext,
  findContextForKeys,
  findKeyUsages,
} from '../../../src/services/context-finder';
import { configStore } from '../../../src/stores';
import type { UsageContext } from '../../../src/types';

const FIXTURES_PATH = join(import.meta.dir, '../../fixtures/sample-repo');

function initGitRepo(repoPath: string): void {
  execFileSync('git', ['init'], { cwd: repoPath, stdio: 'ignore' });
}

function addFileToGit(repoPath: string, filePath: string): void {
  execFileSync('git', ['add', filePath], { cwd: repoPath, stdio: 'ignore' });
}

describe('context-finder', () => {
  beforeEach(() => {
    configStore.getState().reset();
    configStore.getState().setConfig({
      repoPath: FIXTURES_PATH,
      extensions: ['.vue', '.js', '.ts'],
    });
  });

  describe('findKeyUsages', () => {
    it('should find key usages in Vue file', async () => {
      const usages = await findKeyUsages('generic.welcome', FIXTURES_PATH);

      expect(usages.length).toBeGreaterThan(0);
      expect(usages[0]?.filePath).toContain('App.vue');
    });

    it('should find multiple usages of same key', async () => {
      const usages = await findKeyUsages('generic.back', FIXTURES_PATH);

      expect(usages.length).toBeGreaterThan(0);
    });

    it('should find repeated key usages across multiple lines in the same file', async () => {
      const tempDir = await mkdtemp(join(tmpdir(), 'context-finder-'));

      try {
        await mkdir(join(tempDir, 'src'), { recursive: true });
        initGitRepo(tempDir);
        await writeFile(
          join(tempDir, 'src', 'repeat.ts'),
          [
            "const a = t('common.save');",
            "const b = t('common.save');",
            "const c = 'common.save';",
          ].join('\n'),
          'utf8',
        );

        configStore.getState().setConfig({
          repoPath: tempDir,
          extensions: ['.ts'],
        });

        const usages = await findKeyUsages('common.save', tempDir);

        expect(usages).toHaveLength(3);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it('should ignore files excluded by .gitignore', async () => {
      const tempDir = await mkdtemp(join(tmpdir(), 'context-finder-ignore-'));

      try {
        await mkdir(join(tempDir, 'src'), { recursive: true });
        initGitRepo(tempDir);
        await writeFile(join(tempDir, '.gitignore'), 'src/ignored.ts\n', 'utf8');
        await writeFile(
          join(tempDir, 'src', 'tracked.ts'),
          "const tracked = t('common.save');\n",
          'utf8',
        );
        await writeFile(
          join(tempDir, 'src', 'ignored.ts'),
          "const ignored = t('common.save');\n",
          'utf8',
        );

        configStore.getState().setConfig({
          repoPath: tempDir,
          extensions: ['.ts'],
        });

        const usages = await findKeyUsages('common.save', tempDir);

        expect(usages).toHaveLength(1);
        expect(usages[0]?.filePath).toContain('tracked.ts');
        expect(usages.some((usage) => usage.filePath.includes('ignored.ts'))).toBe(false);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it('should ignore tracked files that match .gitignore', async () => {
      const tempDir = await mkdtemp(join(tmpdir(), 'context-finder-tracked-ignore-'));

      try {
        await mkdir(join(tempDir, 'src'), { recursive: true });
        initGitRepo(tempDir);
        await writeFile(
          join(tempDir, 'src', 'tracked.ts'),
          "const tracked = t('common.save');\n",
          'utf8',
        );
        await writeFile(
          join(tempDir, 'src', 'visible.ts'),
          "const visible = t('common.save');\n",
          'utf8',
        );
        addFileToGit(tempDir, 'src/tracked.ts');
        await writeFile(join(tempDir, '.gitignore'), 'src/tracked.ts\n', 'utf8');

        configStore.getState().setConfig({
          repoPath: tempDir,
          extensions: ['.ts'],
        });

        const usages = await findKeyUsages('common.save', tempDir);

        expect(usages).toHaveLength(1);
        expect(usages[0]?.filePath).toContain('visible.ts');
        expect(usages.some((usage) => usage.filePath.includes('tracked.ts'))).toBe(false);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it('should return empty array for unused key', async () => {
      const usages = await findKeyUsages('nonexistent.key.that.does.not.exist', FIXTURES_PATH);

      expect(usages.length).toBe(0);
    });

    it('should skip generated bundle-shaped files during context search', async () => {
      const tempDir = await mkdtemp(join(tmpdir(), 'context-finder-generated-'));

      try {
        await mkdir(join(tempDir, 'src'), { recursive: true });
        initGitRepo(tempDir);
        await writeFile(
          join(tempDir, 'src', 'page.js'),
          "const label = t('common.save');\n",
          'utf8',
        );
        await writeFile(
          join(tempDir, 'src', 'bundle.js'),
          `const bundle='${'x'.repeat(600)}';const label=t('common.save');`,
          'utf8',
        );

        configStore.getState().setConfig({
          repoPath: tempDir,
          extensions: ['.js'],
        });

        const usages = await findKeyUsages('common.save', tempDir);

        expect(usages).toHaveLength(1);
        expect(usages[0]?.filePath).toContain('page.js');
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it('should limit results to 10 usages', async () => {
      // Our fixture doesn't have 10+ usages, but test the limit logic
      const usages = await findKeyUsages('generic.back', FIXTURES_PATH);

      expect(usages.length).toBeLessThanOrEqual(10);
    });
  });

  describe('extractContext', () => {
    it('should extract ±15 lines around match', async () => {
      const usages = await findKeyUsages('generic.welcome', FIXTURES_PATH);

      expect(usages.length).toBeGreaterThan(0);
      const context = usages[0];

      // Should have snippet with multiple lines
      expect(context?.snippet).toBeDefined();
      expect(context?.snippet.split('\n').length).toBeGreaterThan(1);
    });

    it('should include line number in context', async () => {
      const usages = await findKeyUsages('generic.welcome', FIXTURES_PATH);

      expect(usages.length).toBeGreaterThan(0);
      expect(usages[0]?.lineNumber).toBeGreaterThan(0);
    });

    it('should include file path in context', async () => {
      const usages = await findKeyUsages('generic.welcome', FIXTURES_PATH);

      expect(usages.length).toBeGreaterThan(0);
      expect(usages[0]?.filePath).toBeDefined();
      expect(usages[0]?.filePath.length).toBeGreaterThan(0);
    });
  });

  describe('findContextForKeys', () => {
    it('should find context for multiple missing keys', async () => {
      const missingKeys = [
        { key: 'generic.welcome', sourceValue: 'Welcome' },
        { key: 'generic.settings.notifications', sourceValue: 'Notifications' },
      ];

      const results = await findContextForKeys(missingKeys, FIXTURES_PATH);

      expect(results.length).toBe(2);
      expect(results[0]?.contexts.length).toBeGreaterThan(0);
    });

    it('should handle keys with no usages', async () => {
      const missingKeys = [{ key: 'nonexistent.key', sourceValue: 'Value' }];

      const results = await findContextForKeys(missingKeys, FIXTURES_PATH);

      expect(results.length).toBe(1);
      expect(results[0]?.contexts.length).toBe(0);
    });
  });

  describe('multi-file search', () => {
    it('should find usages across multiple Vue files', async () => {
      // generic.welcome is used in both App.vue and Header.vue
      const usages = await findKeyUsages('generic.welcome', FIXTURES_PATH);

      // Should find at least 2 usages (App.vue and Header.vue)
      expect(usages.length).toBeGreaterThanOrEqual(2);

      const filePaths = usages.map((u: UsageContext) => u.filePath);
      const hasAppVue = filePaths.some((p: string) => p.includes('App.vue'));
      const hasHeaderVue = filePaths.some((p: string) => p.includes('Header.vue'));

      expect(hasAppVue).toBe(true);
      expect(hasHeaderVue).toBe(true);
    });

    it('should find usages in TypeScript files', async () => {
      // generic.save is used in helpers.ts
      const usages = await findKeyUsages('generic.save', FIXTURES_PATH);

      const hasTs = usages.some((u: UsageContext) => u.filePath.includes('helpers.ts'));
      expect(hasTs).toBe(true);
    });

    it('should NOT find usages in non-matching extensions (json)', async () => {
      // config.json contains "generic.errors.notFound" but should not be found
      // because .json is not in default extensions
      const usages = await findKeyUsages('generic.errors.notFound', FIXTURES_PATH);

      const hasJson = usages.some((u: UsageContext) => u.filePath.includes('.json'));
      expect(hasJson).toBe(false);
    });
  });
});

it('never includes project credential files as uploaded context', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'curlydots-private-context-'));
  try {
    initGitRepo(directory);
    await mkdir(join(directory, '.curlydots'));
    await writeFile(join(directory, '.curlydots/auth.json'), '{"token":"private-access-token"}');
    await writeFile(join(directory, '.curlydots/tokens.json'), '{"token":"private-session"}');
    await writeFile(join(directory, 'app.ts'), 'const token = t("token");');
    configStore.getState().setConfig({ repoPath: directory, extensions: [] });
    const contexts = await findKeyUsages('token', directory);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.filePath).toEndWith('app.ts');
    expect(JSON.stringify(contexts)).not.toContain('private-access-token');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('which text counts as a usage', () => {
  const search = async (
    files: Record<string, string>,
    keys: string[],
    config: { translationsDirs?: string[]; sourceLanguage?: string } = {},
  ) => {
    const directory = await mkdtemp(join(tmpdir(), 'context-finder-usage-'));
    try {
      initGitRepo(directory);
      for (const [path, content] of Object.entries(files)) {
        await mkdir(join(directory, path, '..'), { recursive: true });
        await writeFile(join(directory, path), content);
      }
      configStore.getState().setConfig({ repoPath: directory, extensions: [], ...config });
      const found = await findContextForKeys(
        keys.map((key) => ({ key, sourceValue: '' })),
        directory,
      );
      return Object.fromEntries(
        found.map(({ key, contexts }) => [
          key,
          contexts.map((context) => `${context.filePath}:${context.lineNumber}`),
        ]),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };

  it.each([
    ["t('common.save')", 'common.save', true],
    ['<Button label="common.save" />', 'common.save', true],
    ['<T>common.save</T>', 'common.save', true],
    ["t('app:common.save')", 'common.save', true],
    ['"{\\"key\\":\\"common.save\\"}"', 'common.save', true],
    ["cond ? 'common.save' : 'common.cancel'", 'common.save', true],
    ['R.string.common_save', 'common_save', true],
    ['t("Save changes")', 'Save changes', true],
    ["t('common.save.title')", 'common.save', false],
    ["t('uncommon.save')", 'common.save', false],
    ["t('app.common.save')", 'common.save', false],
    ['return user.name', 'user.name', false],
    ['const token = 1', 'token', false],
    ['<b>token</b>', 'token', false],
    ["  'common.save': 'Save',", 'common.save', false],
    ['{"common.save":"Save"}', 'common.save', false],
    ["  'common.save' => 'Save',", 'common.save', false],
  ])('%s for the key %s: %p', async (line, key, isUsage) => {
    expect((await search({ 'app.ts': `\n${line}\n` }, [key]))[key]).toEqual(
      isUsage ? ['app.ts:2'] : [],
    );
  });

  it('leaves out the files of every language but not code next to them', async () => {
    const found = await search(
      {
        'src/en.json': '["common.save"]',
        'src/de-AT.json': '["common.save"]',
        'src/bin/run.ts': "t('common.save')",
        'src/lib/page.ts': "t('common.save')",
        'other/messages.po': 'msgid "common.save"',
      },
      ['common.save'],
      { translationsDirs: ['src'], sourceLanguage: 'en' },
    );

    expect(found['common.save']).toEqual(['src/bin/run.ts:1', 'src/lib/page.ts:1']);
  });

  it('reads each file once for any number of keys and gives paths inside the repository', async () => {
    const read = spyOn(Bun, 'file');
    const keys = Array.from({ length: 200 }, (_, index) => `section.key${index}`);
    try {
      const found = await search(
        {
          'src/a.ts': keys.map((key) => `t('${key}')`).join('\n'),
          'src/b.ts': "t('section.key7')",
        },
        keys,
      );
      expect(read).toHaveBeenCalledTimes(2);
      expect(found['section.key7']).toEqual(['src/a.ts:8', 'src/b.ts:1']);
      expect(found['section.key199']).toEqual(['src/a.ts:200']);
    } finally {
      read.mockRestore();
    }
  });

  it('keeps the matching line when a snippet is too long', () => {
    const lines = Array.from({ length: 31 }, (_, index) =>
      index === 20 ? "t('common.save')" : 'x'.repeat(400),
    );
    const context = extractContext(lines, 20, 'app.ts');

    expect(context.snippet.length).toBeLessThanOrEqual(5000);
    expect(context.snippet.split('\n')[20 - (context.snippetStartLine - 1)]).toBe(
      "t('common.save')",
    );

    const oneLine = `${'y'.repeat(9000)}t('common.save')${'y'.repeat(9000)}`;
    expect(extractContext([oneLine], 0, 'app.ts', 9003).snippet).toContain('common.save');
  });

  it('reports a file it cannot read and still searches the others', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'context-finder-unreadable-'));
    const read = spyOn(Bun, 'file');
    try {
      await writeFile(join(directory, 'a.ts'), "t('common.save')");
      await writeFile(join(directory, 'b.ts'), "t('common.save')");
      read.mockImplementation(((path: string) => {
        if (path.endsWith('a.ts')) throw new Error('EACCES');
        return new Response(Bun.spawnSync(['cat', path]).stdout);
      }) as unknown as typeof Bun.file);
      configStore.getState().setConfig({ repoPath: directory, extensions: ['.ts'] });
      const unreadable: string[] = [];
      const [entry] = await findContextForKeys(
        [{ key: 'common.save', sourceValue: 'Save' }],
        directory,
        undefined,
        (filePath) => unreadable.push(filePath),
      );

      expect(unreadable).toEqual(['a.ts']);
      expect(entry?.contexts.map((context) => context.filePath)).toEqual(['b.ts']);
    } finally {
      read.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
