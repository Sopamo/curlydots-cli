import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runTranslationsPush } from '../../src/commands/translations/push';
import { fakeSourceServer } from '../support/source-server';

const TEST_REPO = join(import.meta.dir, '../fixtures/sample-repo');

describe('integration/push-translations', () => {
  const originalFetch = globalThis.fetch;
  const originalGithubActions = process.env.GITHUB_ACTIONS;
  let tempDir = '';
  let output = '';
  let spies: Array<{ mockRestore: () => void }> = [];

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'curlydots-push-'));
    output = '';
    const record = (...parts: unknown[]) => {
      output += `${parts.join(' ')}\n`;
    };
    spies = (['log', 'warn', 'error'] as const).map((name) =>
      spyOn(console, name).mockImplementation(record),
    );
    process.exitCode = 0;
    // The checkouts here are not the one that CI runs these tests for.
    delete process.env.GITHUB_ACTIONS;
  });

  afterEach(async () => {
    if (originalGithubActions !== undefined) process.env.GITHUB_ACTIONS = originalGithubActions;
    for (const spy of spies) spy.mockRestore();
    globalThis.fetch = originalFetch;
    process.exitCode = 0;
    await rm(tempDir, { recursive: true, force: true });
  });

  async function write(file: string, content: string): Promise<void> {
    await mkdir(dirname(join(tempDir, file)), { recursive: true });
    await writeFile(join(tempDir, file), content);
  }

  async function push(
    server: ReturnType<typeof fakeSourceServer>,
    flags: string[],
    repo = tempDir,
  ): Promise<void> {
    globalThis.fetch = server.fetch;
    await runTranslationsPush([
      ...['--project', 'project-123', '--repo', repo, '--source', 'en'],
      ...['--api-host', 'https://curlydots.com/api', '--api-token', 'token-abc', ...flags],
    ]);
  }

  it('uploads definitions with their usages and commits once', async () => {
    const server = fakeSourceServer({ result: { counts: { added: 3 } } });

    await push(server, ['-d', 'translations'], TEST_REPO);

    expect(server.requests.map(({ method, url }) => [method, new URL(url).pathname])).toEqual([
      ['GET', '/api/projects/project-123/source-ingestion'],
      ['GET', '/api/projects/project-123/translation-keys'],
      ['POST', '/api/projects/project-123/source-ingestion/operations'],
      [
        'PUT',
        `/api/projects/project-123/source-ingestion/operations/${server.starts[0]?.operation_id}/chunks/0`,
      ],
      [
        'POST',
        `/api/projects/project-123/source-ingestion/operations/${server.starts[0]?.operation_id}/commit`,
      ],
    ]);
    expect(server.starts[0]).toMatchObject({
      command: 'push',
      source_language: 'en',
      configuration_revision: 'c'.repeat(64),
      ingestion_revision: 7,
      latest_key_id: 42,
      paths: [{ path: 'translations', files: ['translations/en/generic.js'] }],
      errors: [],
    });
    const save = server.entries().find(({ key }) => key === 'generic.save');
    expect(save?.definitions).toEqual([
      { file: 'translations/en/generic.js', line: null, value: 'Save' },
    ]);
    expect(save?.usages?.[0]?.file).toStartWith('src/');
    expect(output).toContain('Added: 3');
    expect(output).toContain(server.starts[0]?.operation_id as string);
    expect(process.exitCode).toBe(0);
  });

  it('searches usages only for new keys, but with --update-changed for all', async () => {
    await write('locales/en.json', '{ "old": "Old", "new": "New" }');
    await write('app.ts', "t('old'); t('new');");

    const plain = fakeSourceServer({ existingKeys: ['old'] });
    await push(plain, ['-d', 'locales', '-p', 'json']);
    expect(plain.entries().map(({ key, usages }) => [key, usages?.length])).toEqual([
      ['old', undefined],
      ['new', 1],
    ]);

    const update = fakeSourceServer({ existingKeys: ['old'] });
    await push(update, ['-d', 'locales', '-p', 'json', '--update-changed']);
    expect(update.starts[0]?.command).toBe('push_update_changed');
    expect(update.entries().map(({ usages }) => usages?.length)).toEqual([1, 1]);
  });

  it('does not count translation files as usages', async () => {
    await write('locales/en.json', '{ "save": "Save" }');
    await write('locales/de.json', '{ "save": "Speichern" }');
    const server = fakeSourceServer();

    await push(server, ['-d', 'locales', '-p', 'json']);

    expect(server.entries()[0]?.usages).toEqual([]);
  });

  it('sends the same key from several directories as one entry', async () => {
    await write('a/en.json', '{ "save": "Save" }');
    await write('b/en.json', '{ "save": "Store" }');
    const server = fakeSourceServer();

    await push(server, ['-d', 'a', '-d', 'b', '-p', 'json', '--batch-size', '1']);

    expect(server.entries().map(({ definitions }) => definitions)).toEqual([
      [
        { file: 'a/en.json', line: 1, value: 'Save' },
        { file: 'b/en.json', line: 1, value: 'Store' },
      ],
    ]);
  });

  it('prints warnings and reports what the server refuses', async () => {
    await write('locales/en.json', '{ "a": "Apricot" }');
    const message = '"a" changed to "Apricot" and was skipped.';

    await push(
      fakeSourceServer({ result: { warnings: [{ type: 'changed_skipped', key: 'a', message }] } }),
      ['-d', 'locales', '-p', 'json'],
    );
    expect(output).toContain(message);
    expect(process.exitCode).toBe(0);

    await push(
      fakeSourceServer({
        reply: ({ url }) =>
          url.endsWith('/commit')
            ? Response.json({ message: 'Another sync changed this project.' }, { status: 409 })
            : undefined,
      }),
      ['-d', 'locales', '-p', 'json'],
    );
    expect(output).toContain('Another sync changed this project.');
    expect(process.exitCode).toBe(1);
  });

  it('stops on the wrong branch before it scans or writes', async () => {
    await write('locales/en.json', '{ "a": "A" }');
    Bun.spawnSync(['git', 'init', '-q', '-b', 'feature', tempDir]);
    const server = fakeSourceServer({ configuration: { source_branch: 'main' } });

    await push(server, ['-d', 'locales', '-p', 'json']);

    expect(server.wrote()).toBe(false);
    expect(output).toContain('only accepts its source branch "main"');
    expect(process.exitCode).toBe(1);
  });

  it.each([
    [
      404,
      { message: 'The route api/projects/project-123/source-ingestion could not be found.' },
      'server is too old',
    ],
    [404, { message: 'Not found.' }, 'does not exist'],
    [200, { data: { protocol_version: 2 } }, 'needs a newer version of the CLI'],
    [401, { message: 'Unauthenticated.' }, 'curlydots auth login'],
    [422, { message: 'Open Project Settings and set Default Language.' }, 'set Default Language'],
  ])('writes nothing when the server answers %d %p', async (status, body, message) => {
    const server = fakeSourceServer({ reply: () => Response.json(body, { status }) });

    await push(server, ['-d', 'translations'], TEST_REPO);

    expect(server.requests).toHaveLength(1);
    expect(output).toContain(message);
    expect(process.exitCode).toBe(1);
  });

  it('sends unreadable files to the server, and names them itself when it is unreachable', async () => {
    await write('locales/en.json', '{ broken');
    const server = fakeSourceServer({
      reply: ({ url }) =>
        url.endsWith('/operations')
          ? Response.json({ message: 'Answer of the server.' }, { status: 422 })
          : undefined,
    });
    await push(server, ['-d', 'locales', '-p', 'json']);

    const sent = JSON.parse(server.requests.at(-1)?.body ?? '{}');
    expect(sent.chunks).toEqual([]);
    expect(sent.errors).toEqual([
      { file: 'locales/en', reason: expect.stringContaining('locales/en.json') },
    ]);
    expect(output).toContain('Answer of the server.');

    output = '';
    // A response that never comes would be retried for seconds.
    const unreachable = fakeSourceServer({
      reply: ({ url }) =>
        url.endsWith('/operations') ? new Response('<html>', { status: 200 }) : undefined,
    });
    await push(unreachable, ['-d', 'locales', '-p', 'json']);
    expect(output).toContain('locales/en: Failed to parse JSON catalog locales/en.json');
    expect(process.exitCode).toBe(1);
  });
});
