import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { CliAuthConfig } from '../../src/config/auth-config';
import * as authConfigModule from '../../src/config/auth-config';
import * as authServiceModule from '../../src/services/auth/service';
import { HttpClient, type HttpRequestOptions } from '../../src/services/http/client';
import type { TranslationKeyPayload } from '../../src/types/translation-keys';

const loadCliAuthConfigMock = mock<() => CliAuthConfig>(() => ({
  authMethod: 'browser' as const,
  tokenStorage: 'keychain' as const,
  token: undefined as string | undefined,
}));
const getCliAccessTokenMock = mock(async () => 'browser-token');
const originalAuthConfig = { ...authConfigModule };
const originalAuthService = { ...authServiceModule };

class FakeClient extends HttpClient {
  public getCalls: Array<{ path: string; token?: string }> = [];
  public postCalls: Array<{ path: string; token?: string; retry?: boolean; body?: unknown }> = [];
  public deleteCalls: Array<{ path: string; token?: string; retry?: boolean }> = [];
  public nextPostResponse: unknown = undefined;
  public nextDeleteResponse: unknown = undefined;

  constructor() {
    super({ baseUrl: 'https://curlydots.com', timeout: 1000, retries: 0 });
  }

  override async get<T>(path: string, options?: { token?: string }): Promise<T> {
    this.getCalls.push({ path, token: options?.token });
    return { data: { keys: ['alpha', 'beta'] } } as T;
  }

  override async post<T, B = unknown>(
    path: string,
    body?: B,
    options?: HttpRequestOptions,
  ): Promise<T> {
    this.postCalls.push({
      path,
      token: options?.token,
      ...(options?.retry !== undefined ? { retry: options.retry } : {}),
      body,
    });
    return this.nextPostResponse as T;
  }

  override async delete<T>(path: string, options?: HttpRequestOptions): Promise<T> {
    this.deleteCalls.push({
      path,
      token: options?.token,
      ...(options?.retry !== undefined ? { retry: options.retry } : {}),
    });
    return this.nextDeleteResponse as T;
  }
}

describe('contract/translation-keys', () => {
  beforeEach(() => {
    loadCliAuthConfigMock.mockClear();
    getCliAccessTokenMock.mockClear();
    mock.module('../../src/config/auth-config', () => ({
      ...originalAuthConfig,
      loadCliAuthConfig: loadCliAuthConfigMock,
    }));
    mock.module('../../src/services/auth/service', () => ({
      ...originalAuthService,
      getCliAccessToken: getCliAccessTokenMock,
    }));
  });

  afterEach(() => {
    mock.clearAllMocks();
    mock.restore();
    mock.module('../../src/config/auth-config', () => ({ ...originalAuthConfig }));
    mock.module('../../src/services/auth/service', () => ({ ...originalAuthService }));
  });

  it('fetches existing keys using project endpoint + auth token', async () => {
    const { fetchExistingTranslationKeys } = await import(
      '../../src/services/api/translation-keys'
    );
    const client = new FakeClient();

    const response = await fetchExistingTranslationKeys(client, 'project-123', 'token-abc');

    expect(response.data.keys).toEqual(['alpha', 'beta']);
    expect(client.getCalls).toEqual([
      {
        path: '/api/projects/project-123/translation-keys?includeSourceKeys=1&includeSourceValues=1',
        token: 'token-abc',
      },
    ]);
  });

  it('uploads keys in batches to the translation keys endpoint', async () => {
    const { uploadTranslationKeys } = await import('../../src/services/api/translation-keys');
    const client = new FakeClient();
    const payload: TranslationKeyPayload[] = [
      { translationKey: 'a', sourceValue: 'A', sourceLanguage: 'en', codeContext: [] },
      { translationKey: 'b', sourceValue: 'B', sourceLanguage: 'en', codeContext: [] },
      { translationKey: 'c', sourceValue: 'C', sourceLanguage: 'en', codeContext: [] },
    ];

    const result = await uploadTranslationKeys(client, 'project-123', 'token-abc', payload, 2);

    expect(result).toEqual({ uploaded: 3, batches: 2 });
    expect(client.postCalls).toEqual([
      {
        path: '/api/projects/project-123/translation-keys',
        token: 'token-abc',
        body: { entries: payload.slice(0, 2), current_batch: 1, total_batch: 2 },
      },
      {
        path: '/api/projects/project-123/translation-keys',
        token: 'token-abc',
        body: { entries: payload.slice(2, 3), current_batch: 2, total_batch: 2 },
      },
    ]);
  });

  it('deduplicates translation keys before batching and upload', async () => {
    const { uploadTranslationKeys } = await import('../../src/services/api/translation-keys');
    const client = new FakeClient();
    const payload: TranslationKeyPayload[] = [
      { translationKey: 'a', sourceValue: 'A', sourceLanguage: 'en', codeContext: [] },
      { translationKey: 'b', sourceValue: 'B', sourceLanguage: 'en', codeContext: [] },
      { translationKey: 'a', sourceValue: 'A newer', sourceLanguage: 'en', codeContext: [] },
      { translationKey: 'c', sourceValue: 'C', sourceLanguage: 'en', codeContext: [] },
    ];

    const result = await uploadTranslationKeys(client, 'project-123', 'token-abc', payload, 2);

    expect(result).toEqual({ uploaded: 3, batches: 2 });
    expect(client.postCalls).toEqual([
      {
        path: '/api/projects/project-123/translation-keys',
        token: 'token-abc',
        body: { entries: payload.slice(0, 2), current_batch: 1, total_batch: 2 },
      },
      {
        path: '/api/projects/project-123/translation-keys',
        token: 'token-abc',
        body: {
          entries: [
            { translationKey: 'c', sourceValue: 'C', sourceLanguage: 'en', codeContext: [] },
          ],
          current_batch: 2,
          total_batch: 2,
        },
      },
    ]);
  });

  it('resolves auth token from provided override or stored token', async () => {
    const { resolveAuthToken } = await import('../../src/services/api/translation-keys');
    loadCliAuthConfigMock.mockReturnValueOnce({
      authMethod: 'api_key',
      tokenStorage: 'environment',
      token: 'config-token',
    });

    const configured = await resolveAuthToken({
      client: new FakeClient(),
      loadToken: async () => ({ accessToken: 'stored-token' }),
    });

    const stored = await resolveAuthToken({
      client: new FakeClient(),
      loadToken: async () => ({ accessToken: 'stored-token' }),
    });
    const override = await resolveAuthToken({ client: new FakeClient(), token: 'override' });

    expect(configured).toBe('config-token');
    expect(stored).toBe('stored-token');
    expect(override).toBe('override');
  });

  it('delegates to the shared CLI access token resolver for real command auth', async () => {
    const { resolveAuthToken } = await import('../../src/services/api/translation-keys');
    getCliAccessTokenMock.mockResolvedValueOnce('shared-token');

    const config = {
      apiEndpoint: 'https://selected-backend.example/api',
      frontendUrl: 'https://selected-frontend.example',
      timeout: 1000,
      retries: 0,
      debug: false,
    };
    const token = await resolveAuthToken({
      baseDir: '/tmp/project',
      config,
      client: new FakeClient(),
    });

    expect(token).toBe('shared-token');
    expect(getCliAccessTokenMock).toHaveBeenCalledWith('/tmp/project', config);
  });

  it('queues AI translations for selected keys via the translate endpoint', async () => {
    const { translateTranslationKeys } = await import('../../src/services/api/translation-keys');
    const client = new FakeClient();
    client.nextPostResponse = {
      data: {
        queued_translations: 2,
        queued_keys: 1,
        languages: ['de', 'fr'],
        skipped_already_in_progress: 0,
        skipped_existing: 0,
        skipped_missing_source: 0,
      },
    };

    const result = await translateTranslationKeys(client, 'project-123', 'token-abc', {
      keys: ['nav.home'],
      languages: ['de', 'fr'],
      mode: 'overwrite_ai',
    });

    expect(result.queued_translations).toBe(2);
    expect(client.postCalls).toEqual([
      {
        path: '/api/projects/project-123/translation-keys/translate',
        token: 'token-abc',
        retry: false,
        body: {
          keys: ['nav.home'],
          languages: ['de', 'fr'],
          mode: 'overwrite_ai',
        },
      },
    ]);
  });

  it('deletes a translation key using URL-encoded query parameters without automatic retries', async () => {
    const { deleteTranslationKey } = await import('../../src/services/api/translation-keys');
    const client = new FakeClient();
    client.nextDeleteResponse = {
      data: {
        id: 'key-uuid-1',
        key: 'pages/home.title',
        deleted: true,
      },
    };

    const result = await deleteTranslationKey(client, 'project-123', 'token-abc', {
      key: 'pages/home.title',
    });

    expect(result).toEqual({
      id: 'key-uuid-1',
      key: 'pages/home.title',
      deleted: true,
    });
    expect(client.deleteCalls).toEqual([
      {
        path: '/api/projects/project-123/translation-keys?key=pages%2Fhome.title',
        token: 'token-abc',
        retry: false,
      },
    ]);
  });
});
