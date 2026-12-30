import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TEST_REPO = join(import.meta.dir, '../fixtures/sample-repo');
type FetchArgs = Parameters<typeof fetch>;

describe('integration/push-translations', () => {
  const originalFetch = globalThis.fetch;
  const fetchCalls: Array<{ input: FetchArgs[0]; init?: FetchArgs[1] }> = [];
  let tempDir = '';
  const fetchMock = mock(async (...args: FetchArgs) => {
    const [input, init] = args;
    fetchCalls.push({ input, init });
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      return new Response(JSON.stringify({ data: { keys: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({}), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  beforeEach(() => {
    fetchCalls.length = 0;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    process.exitCode = 0;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    process.exitCode = 0;
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = '';
    }
  });

  it('pushes translation keys with context payload', async () => {
    const { runTranslationsPush } = await import('../../src/commands/translations/push');

    await runTranslationsPush([
      '--project',
      'project-123',
      '--repo',
      TEST_REPO,
      '--translations-dir',
      'translations',
      '--source',
      'en',
      '--parser',
      'node-module',
      '--api-host',
      'https://curlydots.com/api',
      '--api-token',
      'token-abc',
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [getCall, postCall] = fetchCalls;
    expect(getCall?.input.toString()).toContain('/api/projects/project-123/translation-keys');
    expect(postCall?.input.toString()).toContain('/api/projects/project-123/translation-keys');
    const body = JSON.parse((postCall?.init?.body as string) ?? '{}') as {
      entries?: Array<Record<string, unknown>>;
      current_batch?: number;
      total_batch?: number;
    };

    expect(Array.isArray(body.entries)).toBe(true);
    expect(body.entries?.length).toBeGreaterThan(0);
    expect(body.current_batch).toBe(1);
    expect(body.total_batch).toBe(1);

    const first = body.entries?.[0] as Record<string, unknown> | undefined;
    expect(first?.translationKey).toBeDefined();
    expect(first?.sourceValue).toBeDefined();
    expect(first?.sourceLanguage).toBe('en');
    expect(Array.isArray(first?.codeContext)).toBe(true);
  });

  it.each([
    ['falls back to existing keys on older servers', undefined, false, false],
    ['uploads target-only keys', ['generic.back'], false, true],
    ['uploads all source values when sourceKeys is empty', [], true, true],
  ] as const)('%s', async (_description, sourceKeys, uploadBack, uploadSave) => {
    const { runTranslationsPush } = await import('../../src/commands/translations/push');

    fetchMock.mockImplementationOnce(async (...args: FetchArgs) => {
      const [input, init] = args;
      fetchCalls.push({ input, init });
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        return new Response(
          JSON.stringify({ data: { keys: ['generic.back', 'generic.save'], sourceKeys } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await runTranslationsPush([
      '--project',
      'project-123',
      '--repo',
      TEST_REPO,
      '--translations-dir',
      'translations',
      '--source',
      'en',
      '--parser',
      'node-module',
      '--api-host',
      'https://curlydots.com/api',
      '--api-token',
      'token-abc',
    ]);

    const postCall = fetchCalls.find((call) => (call.init?.method ?? 'GET') !== 'GET');
    const body = JSON.parse((postCall?.init?.body as string) ?? '{}') as {
      entries?: Array<Record<string, unknown>>;
    };

    expect(body.entries?.some((key) => key.translationKey === 'generic.back')).toBe(uploadBack);
    expect(body.entries?.some((key) => key.translationKey === 'generic.save')).toBe(uploadSave);
  });

  describe('changed source texts', () => {
    const push = async (sourceValues: Record<string, string> | undefined, flags: string[] = []) => {
      const { runTranslationsPush } = await import('../../src/commands/translations/push');
      fetchMock.mockImplementationOnce(async (...args: FetchArgs) => {
        fetchCalls.push({ input: args[0], init: args[1] });
        return Response.json({ data: { keys: ['generic.back', 'generic.save'], sourceValues } });
      });
      const log = spyOn(console, 'log').mockImplementation(() => {});
      const warn = spyOn(console, 'warn').mockImplementation(() => {});
      const error = spyOn(console, 'error').mockImplementation(() => {});
      await runTranslationsPush([
        ...['--project', 'project-123', '--repo', TEST_REPO, '--translations-dir', 'translations'],
        ...[
          '--source',
          'en',
          '--api-host',
          'https://curlydots.com/api',
          '--api-token',
          'token-abc',
        ],
        ...flags,
      ]);
      const output = [log, warn, error].flatMap((spy) => spy.mock.calls.flat()).join('\n');
      for (const spy of [log, warn, error]) spy.mockRestore();
      const entries = fetchCalls
        .filter((call) => call.init?.method === 'POST')
        .flatMap((call) => JSON.parse(call.init?.body as string).entries);
      return { output, keys: entries.map((entry) => entry.translationKey) as string[] };
    };

    it('reports them without uploading them by default', async () => {
      const { output, keys } = await push({ 'generic.back': 'Go back', 'generic.save': ' Save ' });

      expect(keys).not.toContain('generic.back');
      expect(keys).not.toContain('generic.save');
      expect(keys.length).toBeGreaterThan(0);
      expect(output).toContain('source text changed, not updated');
      expect(output).toContain('--update-changed');
    });

    it('uploads only the changed ones and new keys with --update-changed', async () => {
      const { output, keys } = await push({ 'generic.back': 'Go back', 'generic.save': ' Save ' }, [
        '--update-changed',
      ]);

      expect(keys).toContain('generic.back');
      expect(keys).not.toContain('generic.save');
      expect(output).not.toContain('not updated');
    });

    it('uploads the first source text of a key that only has translations', async () => {
      expect((await push({ 'generic.save': 'Save' })).keys).toContain('generic.back');
    });

    it('refuses --update-changed when the server returns no source texts', async () => {
      const { output, keys } = await push(undefined, ['--update-changed']);

      expect(keys).toEqual([]);
      expect(output).toContain('the server did not return them');
      expect(process.exitCode).toBe(1);
    });
  });

  describe('missing code usages', () => {
    const SOURCES = {
      'generic.back': 'Back',
      'generic.save': 'Save',
      'generic.cancel': 'Cancel',
      'generic.welcome': 'Welcome',
      'generic.settings.title': 'Settings',
      'generic.settings.notifications': 'Notifications',
      'generic.errors.notFound': 'Not found',
      'generic.errors.serverError': 'Server error',
    };
    const push = async (
      server: {
        sourceValues: Record<string, string>;
        keysMissingUsages?: string[];
        refusesUsages?: boolean;
      },
      flags: string[] = [],
      repo = TEST_REPO,
    ) => {
      const { runTranslationsPush } = await import('../../src/commands/translations/push');
      globalThis.fetch = (async (...args: FetchArgs) => {
        fetchCalls.push({ input: args[0], init: args[1] });
        if ((args[1]?.method ?? 'GET') === 'GET') {
          return Response.json({ data: { keys: Object.keys(server.sourceValues), ...server } });
        }
        if (server.refusesUsages && String(args[0]).endsWith('/usages')) {
          return Response.json({ message: 'Not today' }, { status: 422 });
        }
        const added = JSON.parse(args[1]?.body as string).entries.length;
        return Response.json({ data: { added } });
      }) as unknown as typeof fetch;
      const log = spyOn(console, 'log').mockImplementation(() => {});
      await runTranslationsPush([
        ...['--project', 'project-123', '--repo', repo, '--translations-dir', 'translations'],
        ...['--source', 'en', '--extensions', '.vue,.ts'],
        ...['--api-host', 'https://curlydots.com/api', '--api-token', 'token-abc'],
        ...flags,
      ]);
      const output = log.mock.calls.flat().join('\n');
      log.mockRestore();
      const posts = fetchCalls
        .filter((call) => call.init?.method === 'POST')
        .map((call) => ({
          isUsageOnly: call.input.toString().endsWith('/translation-keys/usages'),
          entries: JSON.parse(call.init?.body as string).entries as Array<Record<string, unknown>>,
        }));
      const keysOf = (isUsageOnly: boolean) =>
        posts
          .filter((post) => post.isUsageOnly === isUsageOnly)
          .flatMap((post) => post.entries.map((entry) => entry.translationKey))
          .sort();
      return { output, posts, uploaded: keysOf(false), backfilled: keysOf(true) };
    };

    it.each([[[]], [['--update-changed']]])(
      'fills them when there is nothing else to upload (%p)',
      async (flags) => {
        const { output, posts, uploaded, backfilled } = await push(
          {
            sourceValues: SOURCES,
            keysMissingUsages: ['generic.save', 'generic.back', 'other.key'],
          },
          flags,
        );

        expect(uploaded).toEqual([]);
        expect(backfilled).toEqual(['generic.back', 'generic.save']);
        expect(posts[0]?.entries[0]).not.toHaveProperty('sourceLanguage');
        expect(output).toContain('Usages added: 2');
        expect(JSON.stringify(posts)).not.toContain(TEST_REPO);
      },
    );

    it('keeps them apart from new keys and never uploads the text of a stored key', async () => {
      const { 'generic.welcome': _new, ...stored } = SOURCES;
      const { uploaded, backfilled } = await push({
        sourceValues: stored,
        keysMissingUsages: ['generic.save'],
      });

      expect(uploaded).toEqual(['generic.welcome']);
      expect(backfilled).toEqual(['generic.save']);
    });

    it('does not take usages of a changed text for the stored one', async () => {
      const server = {
        sourceValues: { ...SOURCES, 'generic.save': 'Store' },
        keysMissingUsages: ['generic.save', 'generic.back'],
      };
      expect((await push(server)).backfilled).toEqual(['generic.back']);

      fetchCalls.length = 0;
      const updated = await push(server, ['--update-changed']);
      expect(updated.uploaded).toEqual(['generic.save']);
      expect(updated.backfilled).toEqual(['generic.back']);
    });

    it('still succeeds when the server refuses the usages', async () => {
      const { uploaded } = await push({
        sourceValues: { 'generic.back': 'Back' },
        keysMissingUsages: ['generic.back'],
        refusesUsages: true,
      });

      expect(uploaded).toContain('generic.save');
      expect(process.exitCode).toBe(0);
    });

    it('sends nothing for keys without a usage or for a server that cannot add them', async () => {
      const unused = { ...SOURCES, 'generic.unused': 'Unused' };
      tempDir = await mkdtemp(join(tmpdir(), 'push-usages-'));
      await mkdir(join(tempDir, 'translations', 'en'), { recursive: true });
      await writeFile(
        join(tempDir, 'translations', 'en', 'generic.js'),
        'module.exports = { unused: "Unused" };\n',
      );
      expect(
        (await push({ sourceValues: unused, keysMissingUsages: ['generic.unused'] }, [], tempDir))
          .posts,
      ).toEqual([]);

      const old = await push({ sourceValues: SOURCES });
      expect(old.posts).toEqual([]);
      expect(process.exitCode).toBe(0);
    });
  });

  it('merges translation keys across multiple translation directories', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'push-translations-multi-dir-'));
    await mkdir(join(tempDir, 'translations-a', 'en'), { recursive: true });
    await mkdir(join(tempDir, 'translations-b', 'en'), { recursive: true });
    await writeFile(
      join(tempDir, 'translations-a', 'en', 'common.js'),
      'module.exports = { save: "Save" };\n',
      'utf8',
    );
    await writeFile(
      join(tempDir, 'translations-b', 'en', 'admin.js'),
      'module.exports = { publish: "Publish" };\n',
      'utf8',
    );
    await writeFile(
      join(tempDir, 'usage.ts'),
      ["const save = t('common.save');", "const publish = t('admin.publish');"].join('\n'),
      'utf8',
    );

    const { runTranslationsPush } = await import('../../src/commands/translations/push');

    await runTranslationsPush([
      '--project',
      'project-123',
      '--repo',
      tempDir,
      '--translations-dir',
      'translations-a',
      '--translations-dir',
      'translations-b',
      '--source',
      'en',
      '--parser',
      'node-module',
      '--api-host',
      'https://curlydots.com/api',
      '--api-token',
      'token-abc',
      '--extensions',
      '.ts',
    ]);

    const postCall = fetchCalls.find((call) => (call.init?.method ?? 'GET') !== 'GET');
    const body = JSON.parse((postCall?.init?.body as string) ?? '{}') as {
      entries?: Array<Record<string, unknown>>;
    };

    expect(body.entries?.some((key) => key.translationKey === 'common.save')).toBe(true);
    expect(body.entries?.some((key) => key.translationKey === 'admin.publish')).toBe(true);
  });
});
