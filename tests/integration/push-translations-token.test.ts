import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { join } from 'node:path';
import * as authConfigModule from '../../src/config/auth-config';
import * as tokenManagerModule from '../../src/services/auth/token-manager';
import { fakeSourceServer } from '../support/source-server';

const TEST_REPO = join(import.meta.dir, '../fixtures/sample-repo');
const originalAuthConfig = { ...authConfigModule };
const originalTokenManager = { ...tokenManagerModule };

mock.module('../../src/config/cli-config', () => ({
  loadCliConfig: () => ({
    apiEndpoint: 'https://curlydots.com/api',
    frontendUrl: 'https://curlydots.com',
    timeout: 500,
    retries: 0,
    debug: false,
    defaultLocale: undefined,
  }),
}));

describe('integration/push-translations-token', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.exitCode = 0;
    mock.restore();
    mock.module('../../src/config/auth-config', () => ({ ...originalAuthConfig }));
    mock.module('../../src/services/auth/token-manager', () => ({ ...originalTokenManager }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.exitCode = 0;
    mock.restore();
    mock.module('../../src/config/auth-config', () => ({ ...originalAuthConfig }));
    mock.module('../../src/services/auth/token-manager', () => ({ ...originalTokenManager }));
  });

  it('renews an expired stored token before fetching translation keys', async () => {
    const server = fakeSourceServer();
    globalThis.fetch = server.fetch;

    mock.module('../../src/config/auth-config', () => ({
      ...originalAuthConfig,
      loadCliAuthConfig: () => ({
        authMethod: 'browser',
        tokenStorage: 'keychain',
        token: undefined,
      }),
    }));

    const getValidTokenMock = mock(async () => 'renewed-token');
    mock.module('../../src/services/auth/token-manager', () => ({
      ...originalTokenManager,
      loadAuthToken: async () => ({
        accessToken: 'expired-token',
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      }),
      isTokenExpired: () => true,
      getValidToken: getValidTokenMock,
    }));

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
      'https://curlydots.com',
    ]);

    expect(getValidTokenMock).toHaveBeenCalledTimes(1);
    expect(getValidTokenMock).toHaveBeenCalledWith({
      config: expect.objectContaining({ apiEndpoint: 'https://curlydots.com/api' }),
    });
    expect(new Set(server.requests.map(({ headers }) => headers.get('Authorization')))).toEqual(
      new Set(['Bearer renewed-token']),
    );
    expect(process.exitCode).toBe(0);
  });
});
