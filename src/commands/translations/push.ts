import { resolve } from 'node:path';
import { loadCliConfig } from '../../config/cli-config';
import { findCommonAncestorDirectory } from '../../config/config-paths';
import { getCurrentProject } from '../../config/project-config';
import { resolveAuthToken } from '../../services/api/translation-keys';
import { HttpClient } from '../../services/http/client';
import { resolveTranslationDirectories } from '../../services/source-upload/scan';
import { globalLogger } from '../../utils/logger';
import { parsePushArgs, printPushHelp, validatePushArgs } from './push-args';
import { reportSourceError, runSourceCommand } from './source-command';

export async function runTranslationsPush(args: string[]): Promise<void> {
  const parsedArgs = parsePushArgs(args);

  if (parsedArgs.help) {
    printPushHelp();
    return;
  }

  const errors = validatePushArgs(parsedArgs);
  if (errors.length > 0) {
    globalLogger.error(errors[0] ?? 'Invalid arguments');
    for (const error of errors.slice(1)) {
      globalLogger.error(error);
    }
    globalLogger.info('Run "curlydots translations push --help" for usage information.');
    process.exitCode = 1;
    return;
  }

  const resolvedPath = resolve(parsedArgs.repoPath);
  const configBaseDir =
    findCommonAncestorDirectory(
      await resolveTranslationDirectories(
        resolvedPath,
        parsedArgs.translationsDirs,
        parsedArgs.source,
      ),
    ) ?? resolvedPath;

  // Resolve project UUID from override or fallback to selected project
  let projectUuid = parsedArgs.projectUuid;
  if (!projectUuid) {
    const currentProject = getCurrentProject(configBaseDir);
    if (!currentProject) {
      globalLogger.error(
        'No project specified. Use --project or run "curlydots projects select" to choose a project.',
      );
      process.exitCode = 1;
      return;
    }
    projectUuid = currentProject.projectId;
  }

  const config = loadCliConfig(configBaseDir);
  const overrideEndpoint = parsedArgs.apiHost ? new URL(parsedArgs.apiHost) : undefined;
  if (overrideEndpoint && (overrideEndpoint.pathname === '/' || overrideEndpoint.pathname === '')) {
    overrideEndpoint.pathname = '/api';
  }
  const requestConfig = {
    ...config,
    apiEndpoint: overrideEndpoint?.toString() ?? config.apiEndpoint,
  };
  const client = new HttpClient({
    baseUrl: requestConfig.apiEndpoint,
    timeout: config.timeout,
    retries: config.retries,
    debug: config.debug,
  });

  const token = await resolveAuthToken({
    baseDir: configBaseDir,
    config: requestConfig,
    client,
    token: parsedArgs.apiToken,
  });
  if (!token) {
    globalLogger.error('Missing API token. Run "curlydots auth login" or pass --api-token.');
    process.exitCode = 1;
    return;
  }

  try {
    await runSourceCommand({
      client,
      token,
      projectPath: `/api/projects/${encodeURIComponent(projectUuid)}`,
      command: parsedArgs.updateChanged ? 'push_update_changed' : 'push',
      repoPath: resolvedPath,
      selection: parsedArgs.translationsDirs,
      language: parsedArgs.source,
      formality: parsedArgs.sourceFormality,
      parser: parsedArgs.parser,
      parserFile: parsedArgs.parserFile,
      extensions: parsedArgs.extensions,
      batchSize: parsedArgs.batchSize,
      idempotencyKey: parsedArgs.idempotencyKey,
    });
  } catch (error) {
    reportSourceError('Push', error);
  }
}
