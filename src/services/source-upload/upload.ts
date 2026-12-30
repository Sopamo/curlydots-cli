import { createHash, randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { configStore } from '../../stores';
import type { Parser, UsageContext } from '../../types';
import {
  commitSourceOperation,
  type SourceCommand,
  type SourceConfiguration,
  type SourceOperation,
  type SourceOperationRequest,
  startSourceOperation,
  uploadSourceChunk,
} from '../api/source-ingestion';
import { fetchExistingTranslationKeys } from '../api/translation-keys';
import { type ContextProgressCallback, findContextForKeys } from '../context-finder';
import { type HttpClient, HttpClientError } from '../http/client';
import { containsCommit, type SourceRevision } from './revision';
import {
  catalogFileMatcher,
  type SourceDefinition,
  type SourceScan,
  scanSource,
  toRepositoryPath,
} from './scan';

/** A key with many long usages must not push a request over the body limit of a proxy. */
const MAX_CHUNK_BYTES = 1_000_000;

const POLL_INTERVAL_MS = 2_000;

/** The server gives up on comparing texts after ten minutes without progress. */
const MAX_COMMIT_WAIT_MS = 30 * 60_000;

interface SourceUsage {
  file: string;
  line: number;
  snippet: string;
}

interface SourceEntry {
  key: string;
  definitions: Array<Omit<SourceDefinition, 'key'>>;
  usages?: SourceUsage[];
}

export interface SourceUploadOptions {
  client: HttpClient;
  token: string;
  configuration: SourceConfiguration;
  revision: SourceRevision;
  command: SourceCommand;
  parser: Parser;
  repoPath: string;
  /** Directories, files or patterns. For a full sync the saved ones. */
  paths: string[];
  language: string;
  formality?: string;
  extensions: string[];
  batchSize: number;
  operationId?: string;
  onScanned?: (scan: SourceScan, keyCount: number) => void;
  onUsageProgress?: ContextProgressCallback;
  onStart?: (operationId: string) => void;
  onUploaded?: (progress: { uploaded: number; total: number }) => void;
  onAssessing?: () => void;
  pollIntervalMs?: number;
}

/**
 * Runs one push or sync: scan, stage the result in chunks, commit once. Until the commit the server
 * changes nothing, and every request can be repeated.
 */
export async function uploadSource(options: SourceUploadOptions): Promise<SourceOperation> {
  const { client, token, configuration, command, language } = options;
  const projectId = configuration.project_id;
  const scan = await scanSource({
    parser: options.parser,
    repoPath: options.repoPath,
    paths: options.paths,
    language,
  });

  if (command === 'sync_full' && scan.errors.length === 0 && !scan.reportsFiles) {
    throw new Error(
      `The parser "${options.parser.name}" does not name the files it reads, so a full sync cannot tell which keys are gone. Nothing was written. Call options.onFile and options.onDefinition in the parser, or pass --translations-dir to sync only a selection.`,
    );
  }

  const entries = groupByKey(scan.definitions);
  options.onScanned?.(scan, entries.length);

  // The server refuses a scan with errors and answers with them, so nothing else has to be collected.
  const hasErrors = scan.errors.length > 0;
  const usageScan = hasErrors
    ? { extensions: options.extensions, failed_files: [] }
    : await addUsages(entries, options);
  const chunks = hasErrors ? [] : toChunks(entries, options.batchSize);

  const content = {
    command,
    source_language: language,
    ...(options.formality ? { source_formality: options.formality } : {}),
    configuration_revision: configuration.configuration_revision,
    source: {
      checkout_branch: options.revision.checkoutBranch,
      ci_branch: options.revision.ciBranch,
      commit: options.revision.commit,
    },
    paths: scan.paths,
    usage_scan: usageScan,
    chunks: chunks.map((chunk) => createHash('sha256').update(chunk).digest('hex')),
  };
  const operationId = resolveOperationId(options, content);
  const request: SourceOperationRequest = {
    ...content,
    operation_id: operationId,
    ingestion_revision: configuration.ingestion_revision,
    latest_key_id: configuration.latest_key_id,
    source: {
      ...content.source,
      contains_last_commit: containsCommit(options.repoPath, configuration.last_synced_commit),
    },
    errors: scan.errors,
  };

  options.onStart?.(operationId);
  let operation: SourceOperation;
  try {
    operation = await startSourceOperation(client, projectId, token, request);
  } catch (error) {
    // Without an answer from the server the reasons are known only here.
    if (hasErrors && !(error instanceof HttpClientError && error.meta.category === 'permanent')) {
      const reasons = scan.errors.map(({ file, reason }) => `\n  ${file}: ${reason}`).join('');
      throw new Error(
        `These source files could not be read:${reasons}\nThe server could not be told: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    throw error;
  }

  let uploaded = chunks.length - operation.missing_chunks.length;
  for (const position of operation.missing_chunks) {
    const chunk = chunks[position];
    if (chunk === undefined) throw new Error('The server asked for a part that does not exist.');
    await uploadSourceChunk(client, projectId, token, operationId, position, chunk);
    uploaded += 1;
    options.onUploaded?.({ uploaded, total: chunks.length });
  }

  return commit(options, operationId);
}

async function commit(options: SourceUploadOptions, operationId: string): Promise<SourceOperation> {
  const { client, token, configuration } = options;
  const deadline = Date.now() + MAX_COMMIT_WAIT_MS;
  let isWaiting = false;

  while (true) {
    const operation = await commitSourceOperation(
      client,
      configuration.project_id,
      token,
      operationId,
    );
    if (operation.status === 'committed') return operation;

    if (Date.now() > deadline) {
      throw new Error(
        'The server is still comparing texts. Nothing was written yet. Run the command again later.',
      );
    }
    if (!isWaiting) {
      isWaiting = true;
      options.onAssessing?.();
    }
    await delay(options.pollIntervalMs ?? POLL_INTERVAL_MS);
  }
}

/** Keeps every definition of a key together, so repeated and contradicting ones reach the server. */
function groupByKey(definitions: SourceDefinition[]): SourceEntry[] {
  const entries = new Map<string, SourceEntry>();
  for (const { key, ...definition } of definitions) {
    const entry = entries.get(key) ?? { key, definitions: [] };
    entry.definitions.push(definition);
    entries.set(key, entry);
  }
  return [...entries.values()];
}

function textOf(entry: SourceEntry): string | undefined {
  return (
    entry.definitions.find(({ value }) => value !== null && value.trim() !== '')?.value ?? undefined
  );
}

/** Searches the application for the keys whose usages this command stores. */
async function addUsages(
  entries: SourceEntry[],
  options: SourceUploadOptions,
): Promise<SourceOperationRequest['usage_scan']> {
  const root = realpathSync(options.repoPath);
  const failedFiles = new Set<string>();
  const isCatalogFile = catalogFileMatcher(
    entries.flatMap(({ definitions }) => definitions),
    options.language,
  );
  const searched = new Map(
    (await keysToSearch(entries, options)).map((entry) => [entry.key, entry]),
  );

  configStore.getState().setConfig({ extensions: options.extensions });
  const found = await findContextForKeys(
    [...searched.values()].map((entry) => ({ key: entry.key, sourceValue: textOf(entry) ?? '' })),
    root,
    options.onUsageProgress,
    {
      isExcluded: (file) => isCatalogFile(toRepositoryPath(root, file)),
      onUnreadableFile: (file) => failedFiles.add(toRepositoryPath(root, file)),
    },
  );
  for (const { key, contexts } of found) {
    const entry = searched.get(key);
    if (entry) entry.usages = contexts.map((context) => toUsage(root, context));
  }

  return { extensions: options.extensions, failed_files: [...failedFiles].sort() };
}

/**
 * A plain push stores usages only for new keys, so searching for all others wastes time. The other
 * commands search for every key: what they send must not depend on the server, or repeating a CI job
 * would no longer be the same operation.
 */
async function keysToSearch(
  entries: SourceEntry[],
  { client, token, configuration, command }: SourceUploadOptions,
): Promise<SourceEntry[]> {
  const usable = entries.filter((entry) => textOf(entry) !== undefined);
  if (command !== 'push' || usable.length === 0) return usable;

  const { data } = await fetchExistingTranslationKeys(client, configuration.project_id, token);
  const existing = new Set(data.keys);

  return usable.filter((entry) => !existing.has(entry.key));
}

function toUsage(root: string, context: UsageContext): SourceUsage {
  return {
    file: toRepositoryPath(root, resolve(root, context.filePath)),
    line: context.lineNumber,
    snippet: context.snippet,
  };
}

function toChunks(entries: SourceEntry[], batchSize: number): string[] {
  const chunks: string[] = [];
  let items: string[] = [];
  let bytes = 0;
  const close = () => {
    if (items.length > 0) chunks.push(`[${items.join(',')}]`);
    items = [];
    bytes = 0;
  };

  for (const entry of entries) {
    const item = JSON.stringify(entry);
    const size = Buffer.byteLength(item);
    if (items.length >= batchSize || bytes + size > MAX_CHUNK_BYTES) close();
    items.push(item);
    bytes += size;
  }
  close();

  return chunks;
}

/**
 * In GitHub mode the ID follows from the content, so repeating a CI job repeats the same operation and
 * gets its stored result. Without a commit nothing orders two uploads, so each gets its own ID.
 */
function resolveOperationId(
  { configuration, operationId, revision }: SourceUploadOptions,
  content: object,
): string {
  if (operationId !== undefined) {
    return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(operationId)
      ? operationId.toLowerCase()
      : uuidFrom([configuration.project_id, operationId]);
  }
  if (configuration.source_branch === null || revision.commit === null) return randomUUID();

  // The commit counts, not whether the checkout or the CI service named its branch.
  return uuidFrom([configuration.project_id, { ...content, source: revision.commit }]);
}

function uuidFrom(content: unknown): string {
  const hash = createHash('sha256').update(JSON.stringify(content)).digest('hex');
  // Version 8 marks an ID with content of our own choice.
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `8${hash.slice(13, 16)}`,
    `8${hash.slice(17, 20)}`,
    hash.slice(20, 32),
  ].join('-');
}
