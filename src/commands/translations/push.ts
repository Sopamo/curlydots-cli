import { resolve } from 'node:path';
import { Glob } from 'bun';
import chalk from 'chalk';
import { loadCliConfig } from '../../config/cli-config';
import { findCommonAncestorDirectory } from '../../config/config-paths';
import { getCurrentProject } from '../../config/project-config';
import { getParser } from '../../parsers';
import { loadParserFromFile } from '../../parsers/parser-file-loader';
import {
  fetchExistingTranslationKeys,
  resolveAuthToken,
  uploadTranslationKeys,
} from '../../services/api/translation-keys';
import { createContextReport } from '../../services/code-context/report';
import { findContextForKeys } from '../../services/context-finder';
import { HttpClient, HttpClientError } from '../../services/http/client';
import { loadLanguageKeysFromTranslationsDir } from '../../services/translation-directory';
import { buildTranslationKeyPayloads } from '../../services/translation-keys/payload-builder';
import { configStore } from '../../stores';
import { formatPushSummary } from '../../ui/output';
import { globalLogger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import { parsePushArgs, printPushHelp, validatePushArgs } from './push-args';

function renderProgressBar(current: number, total: number, width = 30): string {
  const ratio = total === 0 ? 1 : current / total;
  const filled = Math.round(width * ratio);
  const empty = width - filled;
  const bar = chalk.green('█'.repeat(filled)) + chalk.gray('░'.repeat(empty));
  const pct = Math.round(ratio * 100);
  return `${bar} ${pct}% (${current}/${total})`;
}

async function resolveTranslationDirectories(
  repoPath: string,
  translationsDirs: string[],
): Promise<string[]> {
  const resolvedDirs = new Set<string>();

  for (const dir of translationsDirs) {
    if (dir.includes('*')) {
      const glob = new Glob(dir);
      let matched = false;
      for await (const match of glob.scan({ cwd: repoPath, absolute: false, onlyFiles: false })) {
        matched = true;
        resolvedDirs.add(match);
      }
      if (!matched) {
        globalLogger.warn(`No translation directories matched pattern: ${chalk.dim(dir)}`);
      }
      continue;
    }

    resolvedDirs.add(dir);
  }

  return Array.from(resolvedDirs);
}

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
  let parser = getParser(parsedArgs.parser);
  if (parsedArgs.parserFile) {
    try {
      parser = await loadParserFromFile(parsedArgs.parserFile);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      globalLogger.error(message);
      process.exitCode = 1;
      return;
    }
  }

  if (!parser) {
    globalLogger.error(`Unknown parser: ${parsedArgs.parser}`);
    process.exitCode = 1;
    return;
  }

  const resolvedTranslationDirs = await resolveTranslationDirectories(
    resolvedPath,
    parsedArgs.translationsDirs,
  );

  if (resolvedTranslationDirs.length === 0) {
    globalLogger.error('No translation directories found after resolving glob patterns');
    process.exitCode = 1;
    return;
  }

  const configBaseDir =
    findCommonAncestorDirectory(resolvedTranslationDirs.map((dir) => resolve(resolvedPath, dir))) ??
    resolvedPath;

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

  configStore.getState().setConfig({
    repoPath: resolvedPath,
    translationsDirs: parsedArgs.translationsDirs,
    sourceLanguage: parsedArgs.source,
    targetLanguage: '',
    parser: parser.name,
    extensions: parsedArgs.extensions,
    outputPath: '',
  });

  try {
    // Step 2: Parse source translation keys from all directories
    globalLogger.info(
      `Parsing ${chalk.cyan(parsedArgs.source)} translation keys using ${chalk.cyan(parser.name)} parser from ${chalk.bold(resolvedTranslationDirs.length)} ${plural(resolvedTranslationDirs.length, 'location')}...`,
    );
    const sourceKeys = new Map<string, string>();
    let parsedDirsCount = 0;
    let failedDirsCount = 0;

    for (const dir of resolvedTranslationDirs) {
      try {
        const keys = await loadLanguageKeysFromTranslationsDir(
          parser,
          resolvedPath,
          dir,
          parsedArgs.source,
        );
        const dirLabel = chalk.dim(dir);
        globalLogger.info(`  ${dirLabel} → ${keys.size} ${plural(keys.size, 'key')}`);
        if (keys.size === 0) {
          globalLogger.warn(
            `  ${dirLabel} → no translations found for source language ${chalk.cyan(parsedArgs.source)}`,
          );
        }
        parsedDirsCount += 1;
        for (const [key, value] of keys) {
          sourceKeys.set(key, value);
        }
      } catch (error) {
        failedDirsCount += 1;
        const message = error instanceof Error ? error.message : String(error);
        globalLogger.warn(`  ${chalk.dim(dir)} → skipped (${message})`);
      }
    }

    if (parsedDirsCount === 0 && failedDirsCount > 0) {
      globalLogger.error('Failed to parse translations from all resolved directories');
      process.exitCode = 1;
      return;
    }

    const allEntries = Array.from(sourceKeys.entries()).map(([key, sourceValue]) => ({
      key,
      sourceValue,
    }));
    const entries = allEntries.filter((e) => e.sourceValue.trim() !== '');
    const emptyCount = allEntries.length - entries.length;
    if (emptyCount > 0) {
      globalLogger.warn(
        `Skipping ${chalk.yellow(String(emptyCount))} ${plural(emptyCount, 'key')} with empty source values`,
      );
    }
    globalLogger.success(
      `Found ${chalk.bold(entries.length)} translation ${plural(entries.length, 'key')} total`,
    );

    if (entries.length === 0) {
      globalLogger.info('No translation keys found to upload');
      console.log('');
      console.log(
        formatPushSummary({ scanned: 0, skipped: 0, uploaded: 0, failed: 0, batches: 0 }),
      );
      return;
    }

    // Step 3: Fetch existing keys from server (before context search to skip known keys)
    globalLogger.info(
      `Fetching existing keys from project ${chalk.cyan(projectUuid.slice(0, 8))}...`,
    );
    const existing = await fetchExistingTranslationKeys(client, projectUuid, token);
    const existingCount = existing.data?.keys?.length ?? 0;
    globalLogger.success(
      `Server has ${chalk.bold(existingCount)} existing ${plural(existingCount, 'key')}`,
    );

    // Step 4: Keep new keys, and changed source texts when requested
    const serverSourceValues = existing.data?.sourceValues;
    if (
      serverSourceValues !== undefined &&
      (serverSourceValues === null ||
        typeof serverSourceValues !== 'object' ||
        Object.values(serverSourceValues).some((value) => typeof value !== 'string'))
    ) {
      throw new Error('Invalid existing translation keys response.');
    }
    if (parsedArgs.updateChanged && serverSourceValues === undefined) {
      throw new Error(
        '--update-changed needs the current source texts, but the server did not return them. Set the default language in Project Settings, or update your CurlyDots server.',
      );
    }
    const sourceValues = new Map(Object.entries(serverSourceValues ?? {}));
    const serverSourceKeys =
      existing.data?.sourceKeys === undefined && serverSourceValues !== undefined
        ? [...sourceValues.keys()]
        : existing.data?.sourceKeys;
    const knownKeys = serverSourceKeys === undefined ? existing.data?.keys : serverSourceKeys;
    if (!Array.isArray(knownKeys) || knownKeys.some((key) => typeof key !== 'string')) {
      throw new Error('Invalid existing translation keys response.');
    }
    const existingSet = new Set(knownKeys);
    // The server may trim stored texts, so outer whitespace does not count as a change.
    const isChanged = (entry: { key: string; sourceValue: string }): boolean => {
      const stored = sourceValues.get(entry.key);
      return stored !== undefined && stored.trim() !== entry.sourceValue.trim();
    };
    const changedCount = entries.filter(isChanged).length;
    const uploadEntries = entries.filter(
      (e) => !existingSet.has(e.key) || (parsedArgs.updateChanged && isChanged(e)),
    );
    const uploadLabel = parsedArgs.updateChanged ? 'new or changed' : 'new';
    const skipped = entries.length - uploadEntries.length;

    if (skipped > 0) {
      globalLogger.info(
        `Skipping ${chalk.yellow(String(skipped))} ${plural(skipped, 'key')} that already exist`,
      );
    }

    if (changedCount > 0 && !parsedArgs.updateChanged) {
      globalLogger.warn(
        `${chalk.yellow(String(changedCount))} source ${plural(changedCount, 'text')} changed, not updated. To update them and their translations, run this command with ${chalk.cyan('--update-changed')} on your main branch.`,
      );
    }

    if (uploadEntries.length === 0) {
      globalLogger.success(
        changedCount > 0
          ? 'No new keys to upload'
          : 'All keys already exist on server — nothing to upload',
      );
      console.log('');
      console.log(
        formatPushSummary({ scanned: entries.length, skipped, uploaded: 0, failed: 0, batches: 0 }),
      );
      return;
    }

    // Step 5: Collect code context (only for uploaded keys)
    globalLogger.info(
      `Collecting code context for ${chalk.bold(uploadEntries.length)} ${uploadLabel} ${plural(uploadEntries.length, 'key')}...`,
    );
    const withContext = await findContextForKeys(uploadEntries, resolvedPath, {
      knownKeys: entries.map((entry) => entry.key),
      onProgress: ({ current, total }) => {
        const progress = renderProgressBar(current, total);
        process.stdout.write(`  ${progress}\r`);
      },
    });
    process.stdout.write('\n');
    const contextReport = createContextReport(withContext);
    globalLogger.success(contextReport.summary);
    for (const detail of contextReport.details) {
      globalLogger.info(`  ${chalk.dim(detail)}`);
    }

    // Step 6: Build payloads
    const payloads = buildTranslationKeyPayloads(withContext, parsedArgs.source, resolvedPath);

    // Step 7: Upload keys with progress bar
    const totalBatches = Math.ceil(payloads.length / parsedArgs.batchSize);
    globalLogger.info(
      `Uploading ${chalk.bold(payloads.length)} ${uploadLabel} ${plural(payloads.length, 'key')} in ${chalk.bold(totalBatches)} ${plural(totalBatches, 'batch')}...`,
    );

    const result = await uploadTranslationKeys(
      client,
      projectUuid,
      token,
      payloads,
      parsedArgs.batchSize,
      ({ batch, totalBatches: total, uploaded, total: totalKeys }) => {
        const progress = renderProgressBar(uploaded, totalKeys);
        process.stdout.write(`  ${progress}  Batch ${batch}/${total}\r`);
      },
    );

    // Clear the progress line and print completion
    process.stdout.write('\n');
    globalLogger.success(
      `Uploaded ${chalk.bold(result.uploaded)} ${plural(result.uploaded, 'key')} successfully`,
    );

    console.log('');
    console.log(
      formatPushSummary({
        scanned: entries.length,
        skipped,
        uploaded: result.uploaded,
        failed: 0,
        batches: result.batches,
      }),
    );
  } catch (error) {
    if (error instanceof HttpClientError) {
      const prefix =
        error.meta.category === 'authentication'
          ? 'Authentication failed'
          : error.meta.category === 'transient'
            ? 'Temporary network error'
            : error.meta.category === 'system'
              ? 'System error'
              : 'Request failed';
      globalLogger.error(`${prefix}: ${error.message}`);
      if (error.meta.category === 'authentication') {
        globalLogger.info('Run "curlydots auth login" or pass --api-token to authenticate.');
      }
      process.exitCode = 1;
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    globalLogger.error(`Push failed: ${message}`);
    process.exitCode = 1;
  }
}
