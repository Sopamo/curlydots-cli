import { loadCliConfig } from '../../config/cli-config';
import { getCurrentProject } from '../../config/project-config';
import {
  resolveAuthToken,
  type TranslateKeysResult,
  translateTranslationKeys,
} from '../../services/api/translation-keys';
import { HttpClient, HttpClientError } from '../../services/http/client';
import { globalLogger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import {
  parseTranslateKeysArgs,
  printTranslateKeysHelp,
  validateTranslateKeysArgs,
} from './translate-args';

export interface TranslateKeysCommandDeps {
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

export function formatTranslateKeysSummary(result: TranslateKeysResult): string {
  const notes: string[] = [];
  if (result.skipped_already_in_progress > 0) {
    notes.push(`${result.skipped_already_in_progress} already in progress`);
  }
  if (result.skipped_existing > 0) {
    notes.push(`${result.skipped_existing} skipped`);
  }
  if (result.skipped_missing_source > 0) {
    notes.push(
      `${result.skipped_missing_source} ${plural(result.skipped_missing_source, 'key')} missing source text`,
    );
  }

  const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';

  if (result.queued_translations === 0) {
    return `No translations queued${suffix}.`;
  }

  return `Queued ${result.queued_translations} ${plural(result.queued_translations, 'translation')} across ${result.queued_keys} ${plural(result.queued_keys, 'key')}${suffix}.`;
}

export async function runTranslationsTranslate(
  args: string[],
  deps: TranslateKeysCommandDeps = {},
): Promise<void> {
  const parsedArgs = parseTranslateKeysArgs(args);

  if (parsedArgs.help) {
    printTranslateKeysHelp();
    return;
  }

  const errors = validateTranslateKeysArgs(parsedArgs);
  if (errors.length > 0) {
    for (const error of errors) {
      globalLogger.error(error);
    }
    globalLogger.info('Run "curlydots translations translate --help" for usage information.');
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
    const result = await translateTranslationKeys(client, projectUuid, token, {
      keys: parsedArgs.keys.length > 0 ? parsedArgs.keys : undefined,
      keyIds: parsedArgs.keyIds.length > 0 ? parsedArgs.keyIds : undefined,
      languages: parsedArgs.languages.length > 0 ? parsedArgs.languages : undefined,
      mode: parsedArgs.mode,
    });

    if (parsedArgs.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      globalLogger.info(formatTranslateKeysSummary(result));
    }
  } catch (error) {
    if (error instanceof HttpClientError) {
      globalLogger.error(error.message);
    } else {
      const message = error instanceof Error ? error.message : String(error);
      globalLogger.error(`Failed to queue translations: ${message}`);
    }
    process.exitCode = 1;
  }
}
