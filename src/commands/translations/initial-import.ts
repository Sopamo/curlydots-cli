import { readdirSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { Glob } from 'bun';
import chalk from 'chalk';
import { loadCliConfig } from '../../config/cli-config';
import { findCommonAncestorDirectory } from '../../config/config-paths';
import { getCurrentProject } from '../../config/project-config';
import { getParser } from '../../parsers';
import { loadParserFromFile } from '../../parsers/parser-file-loader';
import { fetchSourceConfiguration } from '../../services/api/source-ingestion';
import {
  type InitialImportEntryPayload,
  resolveAuthToken,
  uploadInitialImport,
} from '../../services/api/translation-keys';
import { findContextForKeys } from '../../services/context-finder';
import { HttpClient, HttpClientError } from '../../services/http/client';
import { readSourceRevision } from '../../services/source-upload/revision';
import { loadLanguageKeysFromTranslationsDir } from '../../services/translation-directory';
import { buildTranslationKeyPayloads } from '../../services/translation-keys/payload-builder';
import { configStore } from '../../stores';
import { globalLogger } from '../../utils/logger';
import { plural } from '../../utils/plural';
import {
  parseInitialImportArgs,
  printInitialImportHelp,
  validateInitialImportArgs,
} from './initial-import-args';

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

function discoverTargetLanguages(
  repoPath: string,
  resolvedDirs: string[],
  sourceLanguage: string,
): string[] {
  const discovered = new Set<string>();
  const sourceLower = sourceLanguage.toLowerCase();

  for (const dir of resolvedDirs) {
    const fullDir = join(repoPath, dir);
    try {
      for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) {
          continue;
        }

        const candidate = entry.isDirectory()
          ? entry.name
          : entry.name.slice(0, entry.name.length - extname(entry.name).length);

        if (!candidate || candidate.toLowerCase() === sourceLower) {
          continue;
        }

        discovered.add(candidate);
      }
    } catch {
      // Directory read errors are handled during parsing below.
    }
  }

  return Array.from(discovered).sort();
}

export async function runTranslationsInitialImport(args: string[]): Promise<void> {
  const parsedArgs = parseInitialImportArgs(args);

  if (parsedArgs.help) {
    printInitialImportHelp();
    return;
  }

  const errors = validateInitialImportArgs(parsedArgs);
  if (errors.length > 0) {
    globalLogger.error(errors[0] ?? 'Invalid arguments');
    for (const error of errors.slice(1)) {
      globalLogger.error(error);
    }
    globalLogger.info('Run "curlydots translations initial-import --help" for usage information.');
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
    const declared = { language: parsedArgs.source, formality: parsedArgs.sourceFormality };
    await fetchSourceConfiguration(
      client,
      `/api/projects/${encodeURIComponent(projectUuid)}`,
      token,
      declared,
    );

    globalLogger.info(
      `Parsing ${chalk.cyan(parsedArgs.source)} source keys using ${chalk.cyan(parser.name)} parser from ${chalk.bold(resolvedTranslationDirs.length)} ${plural(resolvedTranslationDirs.length, 'location')}...`,
    );

    const sourceKeys = new Map<string, string>();
    let failedDirsCount = 0;

    for (const dir of resolvedTranslationDirs) {
      try {
        const keys = await loadLanguageKeysFromTranslationsDir(
          parser,
          resolvedPath,
          dir,
          parsedArgs.source,
        );
        globalLogger.info(`  ${chalk.dim(dir)} → ${keys.size} ${plural(keys.size, 'key')}`);
        for (const [key, value] of keys) {
          sourceKeys.set(key, value);
        }
      } catch (error) {
        failedDirsCount += 1;
        const message = error instanceof Error ? error.message : String(error);
        globalLogger.warn(`  ${chalk.dim(dir)} → skipped (${message})`);
      }
    }

    if (failedDirsCount > 0) {
      globalLogger.error('Failed to parse source translations from one or more directories');
      process.exitCode = 1;
      return;
    }

    const nonEmptySourceKeys = new Map<string, string>();
    let emptySourceCount = 0;
    for (const [key, value] of sourceKeys) {
      if (value.trim() === '') {
        emptySourceCount += 1;
        continue;
      }
      nonEmptySourceKeys.set(key, value);
    }

    if (emptySourceCount > 0) {
      globalLogger.warn(
        `Skipping ${emptySourceCount} ${plural(emptySourceCount, 'key')} with empty source text.`,
      );
    }

    if (nonEmptySourceKeys.size === 0) {
      globalLogger.warn('No non-empty source translation keys found.');
      return;
    }

    const targetLanguages = (
      parsedArgs.targets.length > 0
        ? parsedArgs.targets
        : discoverTargetLanguages(resolvedPath, resolvedTranslationDirs, parsedArgs.source)
    ).filter((language) => language.toLowerCase() !== parsedArgs.source.toLowerCase());

    const targetTranslations = new Map<string, Map<string, string>>();
    for (const targetLanguage of targetLanguages) {
      const languageMap = new Map<string, string>();
      for (const dir of resolvedTranslationDirs) {
        try {
          const keys = await loadLanguageKeysFromTranslationsDir(
            parser,
            resolvedPath,
            dir,
            targetLanguage,
          );
          for (const [key, value] of keys) {
            if (value.trim() !== '') {
              languageMap.set(key, value);
            }
          }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | null)?.code;
          if (code === 'ENOENT') {
            continue;
          }

          const message = error instanceof Error ? error.message : String(error);
          throw new Error(
            `Failed to parse target language "${targetLanguage}" in "${dir}": ${message}`,
          );
        }
      }

      if (languageMap.size > 0) {
        targetTranslations.set(targetLanguage, languageMap);
        globalLogger.info(
          `  Loaded ${chalk.cyan(targetLanguage)} → ${languageMap.size} existing ${plural(languageMap.size, 'translation')}`,
        );
      } else if (parsedArgs.targets.length > 0) {
        globalLogger.warn(
          `  Requested target language ${chalk.cyan(targetLanguage)} had 0 translations.`,
        );
      }
    }

    const sourceEntries = Array.from(nonEmptySourceKeys.entries()).map(([key, sourceValue]) => ({
      key,
      sourceValue,
    }));
    globalLogger.info(
      `Scanning repository for code context across ${chalk.bold(sourceEntries.length)} ${plural(sourceEntries.length, 'key')}...`,
    );
    const withContext = await findContextForKeys(
      sourceEntries,
      resolvedPath,
      ({ current, total }) => {
        if (process.stdout.isTTY) {
          process.stdout.write(`  ${renderProgressBar(current, total)}\r`);
        }
      },
    );
    if (process.stdout.isTTY) {
      process.stdout.write('\n');
    }

    const basePayloads = buildTranslationKeyPayloads(withContext, parsedArgs.source);
    const entries: InitialImportEntryPayload[] = basePayloads.map((payload) => {
      const translations: Record<string, string> = {};
      for (const [language, values] of targetTranslations) {
        const translatedValue = values.get(payload.translationKey);
        if (translatedValue !== undefined) {
          translations[language] = translatedValue;
        }
      }

      return {
        translationKey: payload.translationKey,
        sourceValue: payload.sourceValue,
        ...(payload.codeContext && payload.codeContext.length > 0
          ? { codeContext: payload.codeContext }
          : {}),
        ...(Object.keys(translations).length > 0 ? { translations } : {}),
      };
    });

    globalLogger.info(
      `Importing ${chalk.bold(entries.length)} ${plural(entries.length, 'key')} and ${chalk.bold(targetTranslations.size)} target ${plural(targetTranslations.size, 'language')}...`,
    );

    const revision = readSourceRevision(resolvedPath);
    const result = await uploadInitialImport(
      client,
      projectUuid,
      token,
      declared,
      entries,
      parsedArgs.batchSize,
      (progress) => {
        const line = `  Uploading ${renderProgressBar(progress.uploaded, progress.total)} (batch ${progress.batch}/${progress.totalBatches})`;
        if (process.stdout.isTTY) {
          process.stdout.write(`\r${line}`);
        } else {
          globalLogger.info(line);
        }
      },
      { checkout_branch: revision.checkoutBranch, ci_branch: revision.ciBranch },
    );

    if (process.stdout.isTTY) {
      process.stdout.write('\n');
    }

    globalLogger.info('');
    globalLogger.info(chalk.green('Initial import completed.'));
    globalLogger.info(`  Keys imported:          ${result.acceptedKeys}`);
    if (result.skippedKeys > 0) {
      globalLogger.info(`  Existing keys skipped:  ${result.skippedKeys}`);
    }
    globalLogger.info(`  Translations imported:  ${result.importedTranslations}`);
    if (result.skippedTranslations > 0) {
      globalLogger.info(`  Existing kept:          ${result.skippedTranslations}`);
    }
    if (result.missingTranslations > 0) {
      globalLogger.info(
        `  Missing translations:   ${result.missingTranslations} (queued for auto-translation)`,
      );
    }
    if (result.ignoredLanguages.length > 0) {
      globalLogger.warn(`  Ignored unconfigured languages: ${result.ignoredLanguages.join(', ')}`);
    }
    if (result.analysisDispatched) {
      globalLogger.info(
        `  Post-import analysis:   ${chalk.cyan('Glossary generation & quality checks queued')}`,
      );
    }
  } catch (error) {
    if (error instanceof HttpClientError) {
      globalLogger.error(
        `Initial import failed${error.meta.status ? ` (${error.meta.status})` : ''}: ${error.message}`,
      );
    } else {
      const message = error instanceof Error ? error.message : String(error);
      globalLogger.error(`Initial import failed: ${message}`);
    }
    process.exitCode = 1;
  }
}
