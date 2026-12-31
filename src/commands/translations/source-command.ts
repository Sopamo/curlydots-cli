import { resolve } from 'node:path';
import chalk from 'chalk';
import { getParser, type Parser } from '../../parsers';
import { loadParserFromFile } from '../../parsers/parser-file-loader';
import { fetchSourceConfiguration, type SourceCommand } from '../../services/api/source-ingestion';
import { type HttpClient, HttpClientError } from '../../services/http/client';
import { ensureSourceBranch, readSourceRevision } from '../../services/source-upload/revision';
import { uploadSource } from '../../services/source-upload/upload';
import { formatSourceResult } from '../../ui/output';
import { globalLogger } from '../../utils/logger';
import { plural } from '../../utils/plural';

const DEFAULT_PARSER = 'node-module';

export function validateIdempotencyKey(value: string | undefined): string[] {
  if (value === undefined) return [];

  const idempotencyKey = value.trim();
  if (!idempotencyKey) return ['Missing required value for --idempotency-key'];
  if (idempotencyKey.length > 255) return ['Idempotency key must not exceed 255 characters'];
  if (!/^[\x20-\x7E]+$/.test(idempotencyKey)) {
    return ['Idempotency key must contain only printable ASCII characters'];
  }
  return [];
}

export function validateSourceFormality(value: string | undefined): string[] {
  return value === undefined || ['formal', 'informal', 'neutral'].includes(value)
    ? []
    : ['--source-formality must be formal, informal or neutral'];
}

async function loadParser(name: string | undefined, file: string | undefined): Promise<Parser> {
  if (file) return loadParserFromFile(file);

  const parser = getParser(name ?? DEFAULT_PARSER);
  if (!parser) throw new Error(`Unknown parser: ${name}`);
  return parser;
}

export interface SourceCommandOptions {
  client: HttpClient;
  token: string;
  /** "/api/projects/<uuid>" or "/api/teams/<slug>/projects/<slug>" */
  projectPath: string;
  command: Exclude<SourceCommand, 'sync_full'>;
  repoPath: string;
  /** Empty for a full sync. */
  selection: string[];
  language: string;
  formality?: string;
  parser?: string;
  parserFile?: string;
  extensions: string[];
  batchSize?: number;
  idempotencyKey?: string;
}

/** Runs a push or sync and prints what it did. Errors are left to the caller. */
export async function runSourceCommand(options: SourceCommandOptions): Promise<void> {
  const { client, token, repoPath, selection, language, formality } = options;
  // Read before the scan, so the server notices everything that changes meanwhile.
  const configuration = await fetchSourceConfiguration(client, options.projectPath, token, {
    language,
    formality,
  });
  const isFull = selection.length === 0;

  // The sandbox runs the parser before the CLI, so its result can belong to former settings.
  const expectedRevision = process.env.CURLYDOTS_CONFIGURATION_REVISION;
  if (expectedRevision && expectedRevision !== configuration.configuration_revision) {
    throw new Error(
      'The project settings changed since this run started. Nothing was written. Run it again.',
    );
  }

  if (isFull && configuration.source_paths.length === 0) {
    throw new Error(
      'This project has no saved source paths, so a full sync cannot tell which keys are gone. Nothing was written. Save every translation directory under "Source files" in the project settings, or pass --translations-dir to sync only that selection.',
    );
  }

  const revision = readSourceRevision(repoPath);
  ensureSourceBranch(revision, configuration.source_branch);

  const savedParserFile = isFull && !options.parser ? configuration.parser_file : '';
  const parser = await loadParser(
    options.parser ?? (isFull ? configuration.parser : undefined),
    options.parserFile ?? (savedParserFile && resolve(repoPath, savedParserFile)),
  );
  const paths = isFull ? configuration.source_paths : selection;

  globalLogger.info(
    isFull
      ? `Scope: all saved source paths (${paths.join(', ')}). Keys missing there are archived.`
      : `Scope: only ${paths.join(', ')}. Keys missing there stay as they are.`,
  );

  const operation = await uploadSource({
    client,
    token,
    configuration,
    revision,
    command: isFull ? 'sync_full' : options.command,
    parser,
    repoPath,
    paths,
    language,
    formality,
    extensions:
      options.extensions.length > 0 || !isFull ? options.extensions : configuration.extensions,
    batchSize: options.batchSize ?? 100,
    operationId: options.idempotencyKey?.trim(),
    onScanned: (scan, keyCount) => {
      for (const { path, files } of scan.paths) {
        globalLogger.info(`  ${chalk.dim(path)} → ${files.length} ${plural(files.length, 'file')}`);
      }
      for (const directory of scan.skippedDirectories) {
        globalLogger.warn(`  ${chalk.dim(directory)} has no "${language}" source files, skipped`);
      }
      globalLogger.info(`Found ${chalk.bold(keyCount)} ${plural(keyCount, 'key')}`);
    },
    onUsageProgress: showProgress('Searching for usages'),
    onStart: (operationId) => globalLogger.info(`Operation: ${operationId}`),
    onUploaded: ({ uploaded, total }) => showProgress('Uploading')({ current: uploaded, total }),
    onAssessing: () =>
      globalLogger.info(
        'Some source texts differ from CurlyDots on their first sync. Waiting until their meaning is compared...',
      ),
  });

  for (const warning of operation.result?.warnings ?? []) {
    globalLogger.warn(warning.message);
  }
  if (operation.sync_run) {
    const { id, status, queued_batches_count: batches } = operation.sync_run;
    globalLogger.info(
      `Translation sync run: ${id} (${status}), ${batches} ${plural(batches, 'batch')} queued.`,
    );
  }
  globalLogger.success(isFull ? 'Full sync completed' : 'Upload completed');
  console.log('');
  console.log(formatSourceResult(operation.result?.counts ?? {}));
}

function showProgress(label: string): (progress: { current: number; total: number }) => void {
  return ({ current, total }) => {
    // Log files of a CI job would keep every single step.
    if (!process.stdout.isTTY) return;
    process.stdout.write(`  ${label} ${renderProgressBar(current, total)}\r`);
    if (current === total) process.stdout.write('\n');
  };
}

export function renderProgressBar(current: number, total: number, width = 30): string {
  const ratio = total === 0 ? 1 : current / total;
  const filled = Math.round(width * ratio);
  const bar = chalk.green('█'.repeat(filled)) + chalk.gray('░'.repeat(width - filled));
  return `${bar} ${Math.round(ratio * 100)}% (${current}/${total})`;
}

export function reportSourceError(action: string, error: unknown): void {
  process.exitCode = 1;

  if (!(error instanceof HttpClientError)) {
    globalLogger.error(
      `${action} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }

  const prefix = {
    authentication: 'Authentication failed',
    transient: 'Temporary network error',
    system: 'System error',
    permanent: 'Request failed',
  }[error.meta.category];
  globalLogger.error(`${prefix}: ${error.message}`);

  if (error.meta.category === 'authentication') {
    globalLogger.info('Run "curlydots auth login" or pass --api-token to authenticate.');
  }
  if (error.meta.category === 'transient') {
    globalLogger.info(
      'The upload may or may not have been completed. Repeat it with --idempotency-key and the operation ID above: a completed one only returns its result.',
    );
  }
}
