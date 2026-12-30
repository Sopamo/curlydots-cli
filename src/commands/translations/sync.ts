import { resolve } from 'node:path';
import { loadCliConfig } from '../../config/cli-config';
import { resolveAuthToken } from '../../services/api/translation-keys';
import { HttpClient } from '../../services/http/client';
import { globalLogger } from '../../utils/logger';
import { reportSourceError, runSourceCommand } from './source-command';
import { parseSyncArgs, printSyncHelp, type SyncArgs, validateSyncArgs } from './sync-args';

export async function runTranslationsSync(args: string[]): Promise<void> {
  let parsedArgs: SyncArgs;
  try {
    parsedArgs = parseSyncArgs(args);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    globalLogger.error(message);
    globalLogger.info('Run "curlydots translations sync --help" for usage information.');
    process.exitCode = 1;
    return;
  }

  if (parsedArgs.help) {
    printSyncHelp();
    return;
  }

  const errors = validateSyncArgs(parsedArgs);
  if (errors.length > 0) {
    globalLogger.error(errors[0] ?? 'Invalid arguments');
    for (const error of errors.slice(1)) {
      globalLogger.error(error);
    }
    globalLogger.info('Run "curlydots translations sync --help" for usage information.');
    process.exitCode = 1;
    return;
  }

  const resolvedPath = resolve(parsedArgs.repoPath);

  try {
    const config = loadCliConfig(resolvedPath);
    const overrideEndpoint = parsedArgs.apiHost ? new URL(parsedArgs.apiHost) : undefined;
    if (overrideEndpoint?.pathname === '/') {
      overrideEndpoint.pathname = '/api';
    }
    const requestConfig = {
      ...config,
      apiEndpoint: overrideEndpoint?.toString() ?? config.apiEndpoint,
    };
    const client = HttpClient.fromConfig(requestConfig);

    const token = await resolveAuthToken({
      baseDir: resolvedPath,
      config: requestConfig,
      client,
      token: parsedArgs.apiToken?.trim() ? parsedArgs.apiToken : undefined,
    });
    if (!token) {
      globalLogger.error('Missing API token. Run "curlydots auth login" or pass --api-token.');
      process.exitCode = 1;
      return;
    }

    await runSourceCommand({
      client,
      token,
      projectPath: `/api/teams/${encodeURIComponent(parsedArgs.teamSlug)}/projects/${encodeURIComponent(parsedArgs.projectSlug)}`,
      command: 'sync_partial',
      repoPath: resolvedPath,
      selection: parsedArgs.translationsDirs,
      language: parsedArgs.source,
      formality: parsedArgs.sourceFormality,
      parser: parsedArgs.parser,
      parserFile: parsedArgs.parserFile,
      extensions: parsedArgs.extensions,
      idempotencyKey: parsedArgs.idempotencyKey,
    });
  } catch (error) {
    reportSourceError('Sync', error);
  }
}
