import { loadCliConfig } from '../../config/cli-config';
import { getCurrentProject } from '../../config/project-config';
import { deleteTranslationKey, resolveAuthToken } from '../../services/api/translation-keys';
import { HttpClient, HttpClientError } from '../../services/http/client';
import { globalLogger } from '../../utils/logger';
import { parseRemoveKeyArgs, printRemoveKeyHelp, validateRemoveKeyArgs } from './remove-args';

export interface RemoveKeyCommandDeps {
  cwd?: string;
  client?: HttpClient;
  resolveToken?: (options: {
    baseDir: string;
    config: ReturnType<typeof loadCliConfig>;
    client: HttpClient;
    token?: string;
  }) => Promise<string | null>;
  getProject?: (baseDir: string) => { projectId: string } | null;
}

export async function runTranslationsRemove(
  args: string[],
  deps: RemoveKeyCommandDeps = {},
): Promise<void> {
  const parsedArgs = parseRemoveKeyArgs(args);

  if (parsedArgs.help) {
    printRemoveKeyHelp();
    return;
  }

  const errors = validateRemoveKeyArgs(parsedArgs);
  if (errors.length > 0) {
    for (const error of errors) {
      globalLogger.error(error);
    }
    globalLogger.info('Run "curlydots translations remove --help" for usage information.');
    process.exitCode = 1;
    return;
  }

  const baseDir = deps.cwd ?? process.cwd();
  let projectUuid = parsedArgs.projectUuid;
  if (!projectUuid) {
    const currentProject = (deps.getProject ?? getCurrentProject)(baseDir);
    if (!currentProject) {
      globalLogger.error(
        'No project specified. Use --project or run "curlydots projects select" to choose a project.',
      );
      process.exitCode = 1;
      return;
    }
    projectUuid = currentProject.projectId;
  }

  const cliConfig = loadCliConfig(baseDir);
  if (parsedArgs.apiHost) {
    cliConfig.apiEndpoint = parsedArgs.apiHost;
  }

  const client = deps.client ?? HttpClient.fromConfig(cliConfig);
  const token = await (deps.resolveToken ?? resolveAuthToken)({
    baseDir,
    config: cliConfig,
    client,
    token: parsedArgs.apiToken,
  });

  if (!token) {
    globalLogger.error(
      'No authentication token available. Run "curlydots auth login" or pass --api-token.',
    );
    process.exitCode = 1;
    return;
  }

  try {
    const result = await deleteTranslationKey(client, projectUuid, token, {
      key: parsedArgs.key,
      keyId: parsedArgs.keyId,
    });

    if (parsedArgs.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      globalLogger.info(`Removed translation key "${result.key}" (${result.id}).`);
    }
  } catch (error) {
    if (error instanceof HttpClientError) {
      globalLogger.error(error.message);
    } else {
      const message = error instanceof Error ? error.message : String(error);
      globalLogger.error(`Failed to remove translation key: ${message}`);
    }
    process.exitCode = 1;
  }
}
