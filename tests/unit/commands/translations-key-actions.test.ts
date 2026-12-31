import { afterEach, describe, expect, it } from 'bun:test';
import { runTranslationsRemove } from '../../../src/commands/translations/remove';
import {
  parseRemoveKeyArgs,
  validateRemoveKeyArgs,
} from '../../../src/commands/translations/remove-args';
import {
  formatTranslateKeysSummary,
  runTranslationsTranslate,
} from '../../../src/commands/translations/translate';
import {
  parseTranslateKeysArgs,
  validateTranslateKeysArgs,
} from '../../../src/commands/translations/translate-args';
import { HttpClient, type HttpRequestOptions } from '../../../src/services/http/client';

class MockApiClient extends HttpClient {
  public postCalls: Array<{ path: string; body?: unknown; token?: string }> = [];
  public deleteCalls: Array<{ path: string; token?: string }> = [];
  public postResponse: unknown = {};
  public deleteResponse: unknown = {};

  constructor() {
    super({ baseUrl: 'https://api.curlydots.com', timeout: 1000, retries: 0 });
  }

  override async post<T, B = unknown>(
    path: string,
    body?: B,
    options?: HttpRequestOptions,
  ): Promise<T> {
    this.postCalls.push({ path, body, token: options?.token });
    return this.postResponse as T;
  }

  override async delete<T>(path: string, options?: HttpRequestOptions): Promise<T> {
    this.deleteCalls.push({ path, token: options?.token });
    return this.deleteResponse as T;
  }
}

describe('translations translate & remove CLI commands', () => {
  afterEach(() => {
    process.exitCode = 0;
  });

  it('parses and validates translate command arguments', () => {
    const parsed = parseTranslateKeysArgs([
      'nav.home',
      '--key',
      'nav.about',
      '-l',
      'de,fr',
      '--languages',
      'es',
      '--retranslate-ai',
      '--project',
      'proj-1',
    ]);

    expect(parsed.keys).toEqual(['nav.home', 'nav.about']);
    expect(parsed.languages).toEqual(['de', 'fr', 'es']);
    expect(parsed.mode).toBe('overwrite_ai');
    expect(parsed.projectUuid).toBe('proj-1');
    expect(validateTranslateKeysArgs(parsed)).toEqual([]);

    const invalid = parseTranslateKeysArgs(['--mode', 'overwrite_all', '--bogus']);
    expect(validateTranslateKeysArgs(invalid)).toEqual([
      'Unknown option: --bogus',
      'Invalid --mode value: overwrite_all (expected missing_only or overwrite_ai)',
      'Specify at least one translation key (positional <key>, --key, or --key-id).',
    ]);
  });

  it('parses and validates remove command arguments', () => {
    const byKey = parseRemoveKeyArgs(['pages/home.title', '--project', 'proj-1']);
    expect(byKey.key).toBe('pages/home.title');
    expect(validateRemoveKeyArgs(byKey)).toEqual([]);

    const conflict = parseRemoveKeyArgs(['nav.home', '--key-id', 'uuid-1']);
    expect(validateRemoveKeyArgs(conflict)).toEqual([
      'Specify either a key name or --key-id, not both.',
    ]);

    const extra = parseRemoveKeyArgs(['a', 'b']);
    expect(validateRemoveKeyArgs(extra)).toEqual([
      'Remove accepts only one translation key at a time.',
    ]);
  });

  it('runs translations translate against the project endpoint', async () => {
    const client = new MockApiClient();
    client.postResponse = {
      data: {
        queued_translations: 2,
        queued_keys: 1,
        languages: ['de', 'fr'],
        skipped_already_in_progress: 0,
        skipped_existing: 1,
        skipped_missing_source: 0,
      },
    };

    await runTranslationsTranslate(['cta.save', '--languages', 'de,fr', '--retranslate-ai'], {
      client,
      getProject: () => ({ projectId: 'proj-uuid-1' }),
      resolveToken: async () => 'cli-token-1',
    });

    expect(process.exitCode ?? 0).toBe(0);
    expect(client.postCalls).toEqual([
      {
        path: '/api/projects/proj-uuid-1/translation-keys/translate',
        token: 'cli-token-1',
        body: {
          keys: ['cta.save'],
          languages: ['de', 'fr'],
          mode: 'overwrite_ai',
        },
      },
    ]);
  });

  it('runs translations remove against the project endpoint', async () => {
    const client = new MockApiClient();
    client.deleteResponse = {
      data: {
        id: 'key-uuid-9',
        key: 'obsolete.key',
        deleted: true,
      },
    };

    await runTranslationsRemove(['obsolete.key'], {
      client,
      getProject: () => ({ projectId: 'proj-uuid-1' }),
      resolveToken: async () => 'cli-token-1',
    });

    expect(process.exitCode ?? 0).toBe(0);
    expect(client.deleteCalls).toEqual([
      {
        path: '/api/projects/proj-uuid-1/translation-keys?key=obsolete.key',
        token: 'cli-token-1',
      },
    ]);
  });

  it('rejects missing option values, repeated --key-id, and >100 keys', () => {
    const missingTranslateOpts = parseTranslateKeysArgs([
      'nav.home',
      '--project',
      '--languages',
      '--key',
      '--json',
    ]);
    expect(validateTranslateKeysArgs(missingTranslateOpts)).toEqual([
      'Missing value for option: --project',
      'Missing value for option: --languages',
      'Missing value for option: --key',
    ]);

    const missingRemoveProject = parseRemoveKeyArgs(['obsolete.key', '--project']);
    expect(validateRemoveKeyArgs(missingRemoveProject)).toEqual([
      'Missing value for option: --project',
    ]);

    const repeatedKeyIds = parseRemoveKeyArgs(['--key-id', 'uuid-1', '--key-id', 'uuid-2']);
    expect(validateRemoveKeyArgs(repeatedKeyIds)).toEqual([
      'Remove accepts only one translation key at a time.',
    ]);

    const tooManyKeys = parseTranslateKeysArgs(
      Array.from({ length: 101 }, (_, index) => `key.${index}`),
    );
    expect(validateTranslateKeysArgs(tooManyKeys)).toEqual([
      'You can translate at most 100 keys per request.',
    ]);
  });

  it('does not retry HttpClient requests when retry is false', async () => {
    let attempts = 0;
    const client = new HttpClient({
      baseUrl: 'https://api.curlydots.com',
      timeout: 1000,
      retries: 3,
      fetcher: (async () => {
        attempts += 1;
        return new Response(JSON.stringify({ message: 'Service Unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as unknown as typeof fetch,
    });

    await expect(
      client.delete('/api/projects/p1/translation-keys?key=nav.home', { retry: false }),
    ).rejects.toThrow('Service Unavailable');
    expect(attempts).toBe(1);
  });

  it('formats translate summaries cleanly', () => {
    expect(
      formatTranslateKeysSummary({
        queued_translations: 0,
        queued_keys: 0,
        languages: [],
        skipped_already_in_progress: 1,
        skipped_existing: 2,
        skipped_missing_source: 0,
      }),
    ).toBe('No translations queued (1 already in progress, 2 skipped).');
  });
});
