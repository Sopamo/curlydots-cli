import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runTranslationsSync } from '../../src/commands/translations/sync';
import * as translationKeys from '../../src/services/api/translation-keys';
import { uploadSource } from '../../src/services/source-upload/upload';
import { fakeSourceServer } from '../support/source-server';

const environmentNames = [
  'CURLYDOTS_TOKEN',
  'CURLYDOTS_CONFIGURATION_REVISION',
  'CURLYDOTS_SOURCE_BRANCH',
  'GITHUB_ACTIONS',
  'GITHUB_HEAD_REF',
];

describe('integration/sync-translations', () => {
  const originalFetch = globalThis.fetch;
  const originalEnvironment = Object.fromEntries(
    environmentNames.map((name) => [name, process.env[name]]),
  );
  let repo = '';
  let output = '';
  let spies: Array<{ mockRestore: () => void }> = [];

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'curlydots-sync-'));
    output = '';
    const record = (...parts: unknown[]) => {
      output += `${parts.join(' ')}\n`;
    };
    spies = (['log', 'warn', 'error'] as const).map((name) =>
      spyOn(console, name).mockImplementation(record),
    );
    for (const name of environmentNames) Reflect.deleteProperty(process.env, name);
    process.exitCode = 0;
  });

  afterEach(async () => {
    for (const spy of spies) spy.mockRestore();
    globalThis.fetch = originalFetch;
    for (const [name, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
    process.exitCode = 0;
    await rm(repo, { recursive: true, force: true });
  });

  async function write(file: string, content: string): Promise<void> {
    await mkdir(dirname(join(repo, file)), { recursive: true });
    await writeFile(join(repo, file), content);
  }

  async function sync(server: ReturnType<typeof fakeSourceServer>, ...flags: string[]) {
    globalThis.fetch = server.fetch;
    await runTranslationsSync([
      ...['--team', 'team-a', '--project', 'project-a', '--repo', repo, '--source', 'en'],
      ...['--api-host', 'https://curlydots.com/api', ...flags],
    ]);
  }

  const saved = (configuration: Record<string, unknown> = {}) => ({
    configuration: {
      source_paths: ['app/locales', 'admin/locales'],
      parser: 'json',
      ...configuration,
    },
  });

  it('reads the saved paths with the saved parser in a full sync', async () => {
    await write('app/locales/en.json', '{ "a": "A" }');
    await write('admin/locales/en.json', '{ "b": "B" }');
    await write('elsewhere/en.json', '{ "c": "C" }');
    await write('app/view.vue', '{{ $t("a") }}');
    await write('app/view.ts', "t('a')");
    const server = fakeSourceServer(saved({ extensions: ['.vue'] }));

    await sync(server, '--api-token', 'token-abc');

    expect(new URL(server.requests[0]?.url ?? '').pathname).toBe(
      '/api/teams/team-a/projects/project-a/source-ingestion',
    );
    expect(server.starts[0]).toMatchObject({
      command: 'sync_full',
      paths: [
        { path: 'app/locales', files: ['app/locales/en.json'] },
        { path: 'admin/locales', files: ['admin/locales/en.json'] },
      ],
      usage_scan: { extensions: ['.vue'], failed_files: [] },
    });
    expect(server.texts()).toEqual({ a: 'A', b: 'B' });
    expect(server.entries()[0]?.usages?.map(({ file }) => file)).toEqual(['app/view.vue']);
    expect(output).toContain('Keys missing there are archived');
    expect(process.exitCode).toBe(0);
  });

  it('stays partial for any selection, even one of every saved path', async () => {
    await write('app/locales/en.json', '{ "a": "A" }');
    await write('admin/locales/en.json', '{ "b": "B" }');
    const server = fakeSourceServer(saved());

    await sync(
      server,
      '--api-token',
      't',
      '-p',
      'json',
      '-d',
      'app/locales',
      '-d',
      'admin/locales',
    );

    expect(server.starts[0]?.command).toBe('sync_partial');
    expect(output).not.toContain('archived');
  });

  it.each([
    ['an empty selection', ['--translations-dir', ''], '--translations-dir'],
    ['an unknown flag', ['--typo'], '--typo'],
    ['a missing value', ['--idempotency-key', '--help'], '--idempotency-key'],
  ])('refuses %s without a request', async (_name, flags, message) => {
    const server = fakeSourceServer(saved());

    await sync(server, '--api-token', 't', ...flags);

    expect(server.requests).toEqual([]);
    expect(output).toContain(message);
    expect(process.exitCode).toBe(1);
  });

  it('needs saved paths for a full sync', async () => {
    const server = fakeSourceServer();

    await sync(server, '--api-token', 't');

    expect(server.wrote()).toBe(false);
    expect(output).toContain('no saved source paths');
    expect(process.exitCode).toBe(1);
  });

  it('sends an empty catalog, blank texts and an empty path, which the server judges', async () => {
    await write('app/locales/en.json', '{ "a": "", "b": " " }');
    await write('admin/locales/en.json', '{}');
    const server = fakeSourceServer(saved());

    await sync(server, '--api-token', 't');

    expect(server.texts()).toEqual({ a: '', b: ' ' });
    expect(server.starts[0]?.paths[1]?.files).toEqual(['admin/locales/en.json']);

    const empty = fakeSourceServer(saved({ source_paths: ['modules'], parser: 'node-module' }));
    await mkdir(join(repo, 'modules/en'), { recursive: true });
    await sync(empty, '--api-token', 't');
    expect(empty.starts[0]).toMatchObject({ paths: [{ path: 'modules', files: [] }], chunks: [] });
  });

  it('refuses a full sync with a parser that does not name its files', async () => {
    await write('app/locales/en.txt', 'a=A');
    await write(
      'tools/parser.mjs',
      `export default { name: 'old', export: async () => new Map([['a', 'A']]), import: async () => ({}) };`,
    );
    const configuration = saved({ source_paths: ['app/locales'], parser_file: 'tools/parser.mjs' });
    const full = fakeSourceServer(configuration);
    await sync(full, '--api-token', 't');
    expect(full.wrote()).toBe(false);
    expect(output).toContain('options.onFile');
    expect(process.exitCode).toBe(1);

    const partial = fakeSourceServer(configuration);
    await sync(
      partial,
      '--api-token',
      't',
      '-d',
      'app/locales',
      '--parser-file',
      join(repo, 'tools/parser.mjs'),
    );
    expect(partial.texts()).toEqual({ a: 'A' });
  });

  it('repeats a CI job under the same operation ID, and a changed one under another', async () => {
    await write('app/locales/en.json', '{ "a": "A" }');
    const git = (...args: string[]) =>
      Bun.spawnSync([
        'git',
        '-C',
        repo,
        '-c',
        'user.name=T',
        '-c',
        'user.email=t@example.com',
        ...args,
      ]);
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-qm', 'one');
    const run = async (configuration: Record<string, unknown> = {}) => {
      const server = fakeSourceServer(
        saved({ source_paths: ['app/locales'], source_branch: 'main', ...configuration }),
      );
      await sync(server, '--api-token', 't');
      return server.starts[0]?.operation_id;
    };

    const first = await run();
    expect(await run({ ingestion_revision: 8, last_synced_commit: 'f'.repeat(40) })).toBe(
      first as string,
    );
    git('checkout', '-q', '--detach');
    process.env.CURLYDOTS_SOURCE_BRANCH = 'main';
    expect(await run()).toBe(first as string);

    git('commit', '-q', '--allow-empty', '-m', 'two');
    const second = await run();
    expect(second).not.toBe(first);
    expect(second).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    // Nothing orders the uploads of a CDN project.
    expect(await run({ source_branch: null })).not.toBe(await run({ source_branch: null }));
  });

  it('stops when the settings changed since the sandbox ran the parser', async () => {
    await write('app/locales/en.json', '{ "a": "A" }');
    const revision = 'c'.repeat(64);
    const server = fakeSourceServer(
      saved({ source_paths: ['app/locales'], configuration_revision: revision }),
    );

    process.env.CURLYDOTS_CONFIGURATION_REVISION = 'f'.repeat(64);
    await sync(server, '--api-token', 't');
    expect(process.exitCode).toBe(1);
    expect(output).toContain('The project settings changed since this run started.');
    expect(server.starts).toEqual([]);

    process.exitCode = 0;
    process.env.CURLYDOTS_CONFIGURATION_REVISION = revision;
    await sync(server, '--api-token', 't');
    expect(process.exitCode).toBe(0);
    expect(server.starts).toHaveLength(1);
  });

  it('takes an operation ID or any other key to repeat an upload', async () => {
    await write('app/locales/en.json', '{ "a": "A" }');
    const run = async (key: string) => {
      const server = fakeSourceServer(saved({ source_paths: ['app/locales'] }));
      await sync(server, '--api-token', 't', '--idempotency-key', key);
      return server.starts[0]?.operation_id;
    };

    expect(await run('12de834a-8bd7-4fa2-92ed-2a59e27e1f98')).toBe(
      '12de834a-8bd7-4fa2-92ed-2a59e27e1f98',
    );
    expect(await run('delivery-1')).toBe((await run('delivery-1')) as string);
    expect(await run('delivery-1')).not.toBe(await run('delivery-2'));
  });

  it('sends only missing chunks and waits while texts are compared', async () => {
    await write('locales/en.json', '{ "a": "A", "b": "B", "c": "C" }');
    let commits = 0;
    const server = fakeSourceServer({
      reply: ({ url }) => {
        const data = { operation_id: 'x', missing_chunks: [1], result: null, sync_run: null };
        if (url.endsWith('/operations'))
          return Response.json({ data: { ...data, status: 'staging' } });
        if (url.includes('/chunks/')) return new Response(null, { status: 204 });
        if (url.endsWith('/commit')) {
          commits += 1;
          const status = commits < 3 ? 'assessing' : 'committed';
          return Response.json({ data: { ...data, status } }, { status: commits < 3 ? 202 : 200 });
        }
        return undefined;
      },
    });
    const { fetchSourceConfiguration } = await import('../../src/services/api/source-ingestion');
    const { HttpClient } = await import('../../src/services/http/client');
    const { getParser } = await import('../../src/parsers');
    const client = new HttpClient({
      baseUrl: 'https://curlydots.com/api',
      timeout: 1000,
      retries: 0,
      fetcher: server.fetch,
    });
    const parser = getParser('json');
    if (!parser) throw new Error('Unknown parser');
    let waits = 0;

    const operation = await uploadSource({
      client,
      token: 't',
      configuration: await fetchSourceConfiguration(client, '/api/projects/project-123', 't', {
        language: 'en',
      }),
      revision: { checkoutBranch: null, ciBranch: null, commit: null },
      command: 'sync_partial',
      parser,
      repoPath: repo,
      paths: ['locales'],
      language: 'en',
      extensions: [],
      batchSize: 1,
      pollIntervalMs: 1,
      onAssessing: () => {
        waits += 1;
      },
    });

    const chunks = server.requests.filter(({ method }) => method === 'PUT');
    expect(chunks.map(({ url }) => url.split('/').at(-1))).toEqual(['1']);
    expect(JSON.parse(chunks[0]?.body ?? '[]')[0].key).toBe('b');
    expect([commits, waits, operation.status]).toEqual([3, 1, 'committed']);
  });

  it('explains how to repeat an upload whose answer was lost', async () => {
    await write('app/locales/en.json', '{ "a": "A" }');
    await write('.curlydots/config.json', '{ "schemaVersion": 1 }');
    const server = fakeSourceServer({
      ...saved({ source_paths: ['app/locales'] }),
      reply: ({ url }) =>
        url.endsWith('/commit')
          ? Response.json({ message: 'Bad gateway' }, { status: 502 })
          : undefined,
    });
    const timers = await import('node:timers/promises');
    const delay = spyOn(timers, 'setTimeout').mockResolvedValue(undefined);
    try {
      await sync(server, '--api-token', 't');
    } finally {
      delay.mockRestore();
    }

    expect(output).toContain('--idempotency-key');
    expect(process.exitCode).toBe(1);
  });

  it('uses CURLYDOTS_TOKEN, and stops without any token', async () => {
    await write('app/locales/en.json', '{ "a": "A" }');
    process.env.CURLYDOTS_TOKEN = 'env-token-abc';
    const server = fakeSourceServer(saved({ source_paths: ['app/locales'] }));
    await sync(server);
    expect(server.requests.map(({ headers }) => headers.get('Authorization'))).toEqual(
      server.requests.map(() => 'Bearer env-token-abc'),
    );

    const resolve = spyOn(translationKeys, 'resolveAuthToken').mockResolvedValue(null);
    const unauthenticated = fakeSourceServer(saved());
    await sync(unauthenticated);
    resolve.mockRestore();
    expect(unauthenticated.requests).toEqual([]);
    expect(output).toContain('Missing API token');
    expect(process.exitCode).toBe(1);
  });

  it.each(['--help', '-h'])('shows help with %s without a request', async (flag) => {
    const server = fakeSourceServer();
    globalThis.fetch = server.fetch;

    await runTranslationsSync([flag]);

    expect(output).toContain('WARNING: A full sync also archives');
    expect(server.requests).toEqual([]);
    expect(process.exitCode).toBe(0);
  });
});
