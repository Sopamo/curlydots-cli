import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTranslationsInitialImport } from '../../src/commands/translations/initial-import';
import { runTranslationsPush } from '../../src/commands/translations/push';
import { runTranslationsSync } from '../../src/commands/translations/sync';
import { fakeSourceServer } from '../support/source-server';

const commands = {
  push: (args: string[]) => runTranslationsPush(['--project', 'p', '-d', 'locales', ...args]),
  'push --update-changed': (args: string[]) =>
    runTranslationsPush(['--project', 'p', '-d', 'locales', '--update-changed', ...args]),
  'partial sync': (args: string[]) =>
    runTranslationsSync(['--team', 't', '--project', 'p', '-d', 'locales', ...args]),
  'full sync': (args: string[]) => runTranslationsSync(['--team', 't', '--project', 'p', ...args]),
  'initial-import': (args: string[]) =>
    runTranslationsInitialImport(['--project', 'p', '-d', 'locales', ...args]),
};

describe('integration/source-language', () => {
  const originalFetch = globalThis.fetch;
  let repo = '';
  let output = '';
  let spies: Array<{ mockRestore: () => void }> = [];

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'curlydots-language-'));
    await mkdir(join(repo, 'locales'));
    output = '';
    spies = (['log', 'warn', 'error'] as const).map((name) =>
      spyOn(console, name).mockImplementation((...parts: unknown[]) => {
        output += `${parts.join(' ')}\n`;
      }),
    );
    process.exitCode = 0;
  });

  afterEach(async () => {
    for (const spy of spies) spy.mockRestore();
    globalThis.fetch = originalFetch;
    process.exitCode = 0;
    await rm(repo, { recursive: true, force: true });
  });

  const run = (command: keyof typeof commands, server: { fetch: typeof fetch }, args: string[]) => {
    globalThis.fetch = server.fetch;
    return commands[command]([
      ...['--repo', repo, '-p', 'json', '--api-token', 'token'],
      ...['--api-host', 'https://curlydots.com/api', ...args],
    ]);
  };

  for (const command of Object.keys(commands) as Array<keyof typeof commands>) {
    it(`${command} fails for the former source language, even without any key`, async () => {
      await writeFile(join(repo, 'locales/en.json'), '{}');
      const server = fakeSourceServer({
        configuration: { source_language: 'de', source_paths: ['locales'] },
      });

      await run(command, server, ['--source', 'en']);

      expect(process.exitCode).toBe(1);
      expect(output).toContain('declared as en, but the source language of this project is de');
      expect(server.requests).toHaveLength(1);
      expect(server.wrote()).toBe(false);
    });

    it(`${command} declares the formality apart from the folder`, async () => {
      await writeFile(join(repo, 'locales/de.json'), '{ "save": "Speichern Sie" }');
      const server = fakeSourceServer({
        configuration: { source_language: 'de', source_paths: ['locales'] },
        reply: ({ url }) =>
          url.endsWith('/initial-import') ? Response.json({ data: {} }) : undefined,
      });

      await run(command, server, ['--source', 'de', '--source-formality', 'formal']);

      expect(new URL(server.requests[0]?.url ?? '').searchParams.get('source_formality')).toBe(
        'formal',
      );
      const write = server.requests.find(({ method }) => method === 'POST');
      expect(JSON.parse(write?.body ?? '{}')).toMatchObject({
        source_language: 'de',
        source_formality: 'formal',
      });
    });

    it(`${command} refuses an empty or unknown formality without a request`, async () => {
      const server = fakeSourceServer();

      await run(command, server, ['--source', 'de', '--source-formality', '']);
      expect(process.exitCode).toBe(1);
      await run(command, server, ['--source', 'de', '--source-formality', 'polite']);

      expect(output).toContain('--source-formality must be formal, informal or neutral');
      expect(server.requests).toEqual([]);
    });
  }
});
