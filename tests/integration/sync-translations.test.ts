import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { globalLogger } from '../../src/utils/logger';

const TEST_REPO = join(import.meta.dir, '../fixtures/sample-repo');
type FetchArgs = Parameters<typeof fetch>;

describe('integration/sync-translations', () => {
  const originalFetch = globalThis.fetch;
  const originalCurlydotsToken = process.env.CURLYDOTS_TOKEN;
  const fetchCalls: Array<{ input: FetchArgs[0]; init?: FetchArgs[1] }> = [];
  const fetchMock = mock(async (...args: FetchArgs) => {
    const [input, init] = args;
    fetchCalls.push({ input, init });

    return new Response(
      JSON.stringify({
        data: {
          run_id: 'run-123',
          status: 'processing',
          imported_keys_count: 4,
          queued_batches_count: 2,
        },
      }),
      {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  });

  beforeEach(() => {
    fetchCalls.length = 0;
    fetchMock.mockClear();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    Reflect.deleteProperty(process.env, 'CURLYDOTS_TOKEN');
    process.exitCode = 0;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalCurlydotsToken === undefined) {
      Reflect.deleteProperty(process.env, 'CURLYDOTS_TOKEN');
    } else {
      process.env.CURLYDOTS_TOKEN = originalCurlydotsToken;
    }
    process.exitCode = 0;
    mock.restore();
  });

  it('syncs the full default-language key set with an explicit idempotency key', async () => {
    const { runTranslationsSync } = await import('../../src/commands/translations/sync');
    const infoSpy = spyOn(globalLogger, 'info').mockImplementation(() => {});

    await runTranslationsSync([
      '--team',
      'team-a',
      '--project',
      'project-a',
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
      '--idempotency-key',
      '12de834a-8bd7-4fa2-92ed-2a59e27e1f98',
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [postCall] = fetchCalls;
    expect(postCall?.input.toString()).toContain(
      '/api/teams/team-a/projects/project-a/translation-sync-runs',
    );
    expect(postCall?.init?.method).toBe('POST');
    expect(
      (postCall?.init?.headers as Record<string, string> | undefined)?.['Idempotency-Key'],
    ).toBe('12de834a-8bd7-4fa2-92ed-2a59e27e1f98');

    const body = JSON.parse((postCall?.init?.body as string) ?? '{}') as {
      source_language?: string;
      keys?: Array<Record<string, unknown>>;
    };

    expect(body.source_language).toBe('en');
    expect(Array.isArray(body.keys)).toBe(true);
    expect(body.keys?.length).toBeGreaterThan(0);
    expect(body.keys?.some((key) => key.key === 'generic.back')).toBe(true);
    expect(body.keys?.some((key) => key.key === 'generic.save')).toBe(true);

    const saveKey = body.keys?.find((key) => key.key === 'generic.save');
    expect(saveKey?.default_value).toBe('Save');
    expect(typeof saveKey?.context).toBe('string');
    expect(infoSpy).toHaveBeenCalledWith(
      'Translation sync started: run-123 (processing). Imported 4 keys, queued 2 batches.',
    );
    expect(process.exitCode).toBe(0);
  });

  it('removes stored usages only after a full scan that found some', async () => {
    const { buildTranslationSyncPayloads } = await import(
      '../../src/services/translation-sync/payload-builder'
    );
    const usage = {
      filePath: 'src/App.vue',
      lineNumber: 1,
      snippet: "t('used')",
      snippetStartLine: 1,
      snippetEndLine: 1,
    };
    const used = { key: 'used', sourceValue: 'Used', contexts: [usage] };
    const unused = { key: 'unused', sourceValue: 'Unused', contexts: [] };
    const contexts = (keys: Array<typeof used>, failed = false, partial = false) =>
      buildTranslationSyncPayloads(keys, { failed, partial }).map((key) => key.context?.length);

    expect(contexts([used, unused])).toEqual([expect.any(Number), 0]);
    expect(contexts([used, unused], true)).toEqual([undefined, undefined]);
    expect(contexts([used, unused], false, true)).toEqual([expect.any(Number), undefined]);
    expect(contexts([unused])).toEqual([undefined]);
  });

  it('sends relative usages and an empty context for a key without a usage', async () => {
    const repo = await mkdtemp(join(tmpdir(), 'sync-usages-'));
    await mkdir(join(repo, 'src/i18n'), { recursive: true });
    await writeFile(
      join(repo, 'src/i18n/en.json'),
      '{"used": {"key": "Used"}, "unused": "Unused"}',
    );
    await writeFile(join(repo, 'src/App.vue'), "<p>{{ t('used.key') }}</p>\n");
    const { runTranslationsSync } = await import('../../src/commands/translations/sync');
    spyOn(globalLogger, 'info').mockImplementation(() => {});

    await runTranslationsSync([
      ...['--team', 'team-a', '--project', 'project-a', '--repo', repo, '-d', 'src/i18n'],
      ...['--source', 'en', '--parser', 'json', '--api-host', 'https://curlydots.com/api'],
      ...['--api-token', 'token-abc'],
    ]);
    await rm(repo, { recursive: true, force: true });

    expect(JSON.parse(fetchCalls[0]?.init?.body as string).keys).toEqual([
      {
        key: 'used.key',
        default_value: 'Used',
        context:
          "File: src/App.vue\nLine: 1\nSnippet lines: 1-2\nSnippet:\n<p>{{ t('used.key') }}</p>\n",
      },
      { key: 'unused', default_value: 'Unused', context: '' },
    ]);
  });

  for (const { name, suffix, option } of [
    {
      name: 'rejects an idempotency key missing before help without making a request',
      suffix: ['--idempotency-key', '--help'],
      option: '--idempotency-key',
    },
    {
      name: 'rejects an idempotency key missing before another option without making a request',
      suffix: ['--idempotency-key', '--api-host', 'https://example.invalid'],
      option: '--idempotency-key',
    },
    {
      name: 'rejects unknown flags without making a request',
      suffix: ['--typo'],
      option: '--typo',
    },
  ]) {
    it(name, async () => {
      const { runTranslationsSync } = await import('../../src/commands/translations/sync');
      const errorSpy = spyOn(globalLogger, 'error').mockImplementation(() => {});
      const infoSpy = spyOn(globalLogger, 'info').mockImplementation(() => {});

      await expect(
        runTranslationsSync([
          '--team',
          'team-a',
          '--project',
          'project-a',
          '--repo',
          TEST_REPO,
          '--translations-dir',
          'translations',
          '--source',
          'en',
          '--api-host',
          'https://curlydots.com/api',
          '--api-token',
          'token-abc',
          ...suffix,
        ]),
      ).resolves.toBeUndefined();

      expect(process.exitCode).toBe(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(option));
      expect(infoSpy).toHaveBeenCalledWith(
        'Run "curlydots translations sync --help" for usage information.',
      );
    });
  }

  it.each(['--help', '-h'])(
    'shows standalone help with %s without making a request',
    async (flag) => {
      const { runTranslationsSync } = await import('../../src/commands/translations/sync');
      const logSpy = spyOn(console, 'log').mockImplementation(() => {});
      const errorSpy = spyOn(globalLogger, 'error').mockImplementation(() => {});

      await runTranslationsSync([flag]);

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('curlydots translations sync'));
      expect(errorSpy).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
    },
  );

  describe('empty source values', () => {
    let tempRepo: string;

    async function syncTempRepo(translations: string): Promise<void> {
      tempRepo = await mkdtemp(join(tmpdir(), 'curlydots-sync-empty-'));
      await mkdir(join(tempRepo, 'translations/en'), { recursive: true });
      await writeFile(join(tempRepo, 'translations/en/generic.js'), translations);

      const { runTranslationsSync } = await import('../../src/commands/translations/sync');
      await runTranslationsSync([
        '--team',
        'team-a',
        '--project',
        'project-a',
        '--repo',
        tempRepo,
        '--translations-dir',
        'translations',
        '--source',
        'en',
        '--api-host',
        'https://curlydots.com/api',
        '--api-token',
        'token-abc',
      ]);
    }

    afterEach(async () => {
      await rm(tempRepo, { recursive: true, force: true });
    });

    it('skips blank values with a warning and syncs the remaining keys', async () => {
      const warnSpy = spyOn(globalLogger, 'warn').mockImplementation(() => {});
      spyOn(globalLogger, 'info').mockImplementation(() => {});

      await syncTempRepo(
        `module.exports = { save: 'Save', empty: '', spaces: '  ', nested: { blank: '', ok: ' Ok ' } };`,
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = JSON.parse((fetchCalls[0]?.init?.body as string) ?? '{}') as {
        keys?: Array<{ key: string; default_value: string }>;
      };
      expect(body.keys?.map(({ key, default_value }) => [key, default_value])).toEqual([
        ['generic.save', 'Save'],
        ['generic.nested.ok', ' Ok '],
      ]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(': generic.empty, generic.spaces, generic.nested.blank'),
      );
      expect(process.exitCode).toBe(0);
    });

    it('does not send a request when every value is blank', async () => {
      const warnSpy = spyOn(globalLogger, 'warn').mockImplementation(() => {});
      const infoSpy = spyOn(globalLogger, 'info').mockImplementation(() => {});

      await syncTempRepo(`module.exports = { empty: '', spaces: ' ' };`);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining(': generic.empty, generic.spaces'),
      );
      expect(warnSpy).toHaveBeenCalledWith('No translation keys with a non-empty value to sync.');
      expect(infoSpy).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(0);
    });
  });

  it('uses CURLYDOTS_TOKEN when api token is not passed', async () => {
    process.env.CURLYDOTS_TOKEN = 'env-token-abc';
    const { runTranslationsSync } = await import('../../src/commands/translations/sync');

    await runTranslationsSync([
      '--team',
      'team-a',
      '--project',
      'project-a',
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
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [postCall] = fetchCalls;
    expect((postCall?.init?.headers as Record<string, string> | undefined)?.Authorization).toBe(
      'Bearer env-token-abc',
    );
    expect(
      (postCall?.init?.headers as Record<string, string> | undefined)?.['Idempotency-Key'],
    ).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('syncs a JSON catalog with --parser json', async () => {
    const tempRepo = await mkdtemp(join(tmpdir(), 'curlydots-sync-json-'));
    try {
      await mkdir(join(tempRepo, 'locales'), { recursive: true });
      await writeFile(
        join(tempRepo, 'locales/en.json'),
        JSON.stringify({ greeting: { hello: 'Hello' }, save: 'Save' }),
      );

      const { runTranslationsSync } = await import('../../src/commands/translations/sync');
      spyOn(globalLogger, 'info').mockImplementation(() => {});

      await runTranslationsSync([
        '--team',
        'team-a',
        '--project',
        'project-a',
        '--repo',
        tempRepo,
        '--translations-dir',
        'locales',
        '--source',
        'en',
        '--parser',
        'json',
        '--api-host',
        'https://curlydots.com/api',
        '--api-token',
        'token-abc',
      ]);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = JSON.parse((fetchCalls[0]?.init?.body as string) ?? '{}') as {
        keys?: Array<{ key: string; default_value: string }>;
      };
      expect(body.keys?.map(({ key, default_value }) => [key, default_value])).toEqual([
        ['greeting.hello', 'Hello'],
        ['save', 'Save'],
      ]);
      expect(process.exitCode).toBe(0);
    } finally {
      await rm(tempRepo, { recursive: true, force: true });
    }
  });

  it('syncs valid files and exits non-zero when a node-module file fails to parse', async () => {
    const tempRepo = await mkdtemp(join(tmpdir(), 'curlydots-sync-partial-'));
    try {
      await mkdir(join(tempRepo, 'translations/en'), { recursive: true });
      await writeFile(join(tempRepo, 'translations/en/good.js'), `module.exports = { ok: 'OK' };`);
      await writeFile(
        join(tempRepo, 'translations/en/broken.js'),
        `module.exports = { bad: unclosed( ;`,
      );

      const { runTranslationsSync } = await import('../../src/commands/translations/sync');
      const errorSpy = spyOn(globalLogger, 'error').mockImplementation(() => {});
      const infoSpy = spyOn(globalLogger, 'info').mockImplementation(() => {});
      spyOn(console, 'error').mockImplementation(() => {});

      await runTranslationsSync([
        '--team',
        'team-a',
        '--project',
        'project-a',
        '--repo',
        tempRepo,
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

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = JSON.parse((fetchCalls[0]?.init?.body as string) ?? '{}') as {
        keys?: Array<{ key: string; default_value: string }>;
      };
      expect(body.keys?.map(({ key, default_value }) => [key, default_value])).toEqual([
        ['good.ok', 'OK'],
      ]);
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('Translation sync started:'));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('broken.js'));
      expect(process.exitCode).toBe(1);
    } finally {
      await rm(tempRepo, { recursive: true, force: true });
    }
  });

  it('fails with exit code 1 when a JSON catalog is malformed', async () => {
    const tempRepo = await mkdtemp(join(tmpdir(), 'curlydots-sync-bad-json-'));
    try {
      await mkdir(join(tempRepo, 'locales'), { recursive: true });
      await writeFile(join(tempRepo, 'locales/en.json'), '{ invalid json');

      const { runTranslationsSync } = await import('../../src/commands/translations/sync');
      const errorSpy = spyOn(globalLogger, 'error').mockImplementation(() => {});

      await runTranslationsSync([
        '--team',
        'team-a',
        '--project',
        'project-a',
        '--repo',
        tempRepo,
        '--translations-dir',
        'locales',
        '--source',
        'en',
        '--parser',
        'json',
        '--api-host',
        'https://curlydots.com/api',
        '--api-token',
        'token-abc',
      ]);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Sync failed:'));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('en.json'));
      expect(process.exitCode).toBe(1);
    } finally {
      await rm(tempRepo, { recursive: true, force: true });
    }
  });

  it('fails with exit code 1 when credentials are missing', async () => {
    const { runTranslationsSync } = await import('../../src/commands/translations/sync');
    const translationKeysModule = await import('../../src/services/api/translation-keys');
    spyOn(translationKeysModule, 'resolveAuthToken').mockResolvedValue(null);
    const errorSpy = spyOn(globalLogger, 'error').mockImplementation(() => {});

    await runTranslationsSync([
      '--team',
      'team-a',
      '--project',
      'project-a',
      '--repo',
      TEST_REPO,
      '--translations-dir',
      'translations',
      '--source',
      'en',
      '--api-host',
      'https://curlydots.com/api',
    ]);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      'Missing API token. Run "curlydots auth login" or pass --api-token.',
    );
    expect(process.exitCode).toBe(1);
  });

  it('reports authentication failure on HTTP 401', async () => {
    globalThis.fetch = mock(async () => {
      return new Response(JSON.stringify({ message: 'Unauthenticated.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const { runTranslationsSync } = await import('../../src/commands/translations/sync');
    const errorSpy = spyOn(globalLogger, 'error').mockImplementation(() => {});
    const infoSpy = spyOn(globalLogger, 'info').mockImplementation(() => {});

    await runTranslationsSync([
      '--team',
      'team-a',
      '--project',
      'project-a',
      '--repo',
      TEST_REPO,
      '--translations-dir',
      'translations',
      '--source',
      'en',
      '--api-host',
      'https://curlydots.com/api',
      '--api-token',
      'invalid-token',
    ]);

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Authentication failed:'));
    expect(infoSpy).toHaveBeenCalledWith(
      'Run "curlydots auth login" or pass --api-token to authenticate.',
    );
    expect(process.exitCode).toBe(1);
  });

  it('reports request failure on HTTP 409 idempotency conflict', async () => {
    globalThis.fetch = mock(async () => {
      return new Response(
        JSON.stringify({ message: 'Idempotency key was already used with a different payload.' }),
        {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }) as unknown as typeof fetch;

    const { runTranslationsSync } = await import('../../src/commands/translations/sync');
    const errorSpy = spyOn(globalLogger, 'error').mockImplementation(() => {});

    await runTranslationsSync([
      '--team',
      'team-a',
      '--project',
      'project-a',
      '--repo',
      TEST_REPO,
      '--translations-dir',
      'translations',
      '--source',
      'en',
      '--api-host',
      'https://curlydots.com/api',
      '--api-token',
      'token-abc',
      '--idempotency-key',
      'conflict-key-123',
    ]);

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Request failed:'));
    expect(process.exitCode).toBe(1);
  });
});
