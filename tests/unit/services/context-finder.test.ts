import { beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findContextForKeys, findKeyUsages } from '../../../src/services/context-finder';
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

it('keeps the contexts of a key below the size of the database column', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'context-finder-size-'));
  try {
    const filler = `// ${'ü/'.repeat(120)}\n`.repeat(15);
    for (let i = 0; i < 10; i++) {
      await writeFile(join(tempDir, `f${i}.ts`), `${filler}t('common.save');\n${filler}`);
    }
    configStore.getState().setConfig({ repoPath: tempDir, extensions: ['.ts'] });

    const usages = await findKeyUsages('common.save', tempDir);

    expect(usages.length).toBeGreaterThan(1);
    expect(usages.length).toBeLessThan(10);
    const stored = JSON.stringify(usages).replaceAll('/', '\\/').replaceAll('ü', '\\u00fc');
    expect(Buffer.byteLength(stored)).toBeLessThan(65_535);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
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

it('reports progress without any file to search', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'context-finder-empty-'));
  try {
    const progress: number[] = [];
    await findContextForKeys([{ key: 'menu.open', sourceValue: 'Open' }], tempDir, {
      onProgress: ({ current }) => progress.push(current),
    });
    expect(progress.every(Number.isFinite)).toBe(true);
    expect(progress.at(-1)).toBe(1);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
