import type {
  ExistingKeysResponse,
  TranslationKeyPayload,
  TranslationKeyUsagesPayload,
} from '../../types/translation-keys';
import type { HttpClient } from '../http/client';

export interface TranslationKeysClientOptions {
  baseDir?: string;
  config?: CliConfig;
  client: HttpClient;
  token?: string;
  batchSize?: number;
  loadToken?: () => Promise<{ accessToken: string } | null>;
}

export interface UploadResult {
  uploaded: number;
  batches: number;
}

export async function resolveAuthToken(
  options: TranslationKeysClientOptions,
): Promise<string | null> {
  if (options.token) return options.token;
  if (options.loadToken) {
    const { loadCliAuthConfig } = await import('../../config/auth-config');
    const configuredToken = loadCliAuthConfig(options.baseDir).token;
    if (configuredToken) return configuredToken;
    const stored = await options.loadToken();
    return stored?.accessToken ?? null;
  }
  const { getCliAccessToken } = await import('../auth/service');
  return getCliAccessToken(options.baseDir, options.config);
}

export async function fetchExistingTranslationKeys(
  client: HttpClient,
  projectUuid: string,
  token: string,
): Promise<ExistingKeysResponse> {
  return client.get<ExistingKeysResponse>(
    `/api/projects/${projectUuid}/translation-keys?includeSourceKeys=1&includeSourceValues=1&includeKeysMissingUsages=1`,
    { token },
  );
}

export type UploadProgressCallback = (info: {
  batch: number;
  totalBatches: number;
  uploaded: number;
  total: number;
}) => void;

function deduplicatePayloadsByTranslationKey(
  keys: TranslationKeyPayload[],
): TranslationKeyPayload[] {
  const seenKeys = new Set<string>();
  const uniquePayloads: TranslationKeyPayload[] = [];

  for (const key of keys) {
    // Multiple translation directories can produce the same final translationKey; the server stores keys at project level.
    if (seenKeys.has(key.translationKey)) {
      continue;
    }

    seenKeys.add(key.translationKey);
    uniquePayloads.push(key);
  }

  return uniquePayloads;
}

export async function uploadTranslationKeys(
  client: HttpClient,
  projectUuid: string,
  token: string,
  keys: TranslationKeyPayload[],
  batchSize = 100,
  onProgress?: UploadProgressCallback,
): Promise<UploadResult> {
  const uniqueKeys = deduplicatePayloadsByTranslationKey(keys);
  let uploaded = 0;
  let batches = 0;
  const totalBatch = uniqueKeys.length === 0 ? 0 : Math.ceil(uniqueKeys.length / batchSize);

  for (let i = 0; i < uniqueKeys.length; i += batchSize) {
    const batch = uniqueKeys.slice(i, i + batchSize);
    const currentBatch = batches + 1;
    await client.post(
      `/api/projects/${projectUuid}/translation-keys`,
      { entries: batch, current_batch: currentBatch, total_batch: totalBatch },
      { token },
    );
    uploaded += batch.length;
    batches += 1;
    onProgress?.({
      batch: currentBatch,
      totalBatches: totalBatch,
      uploaded,
      total: uniqueKeys.length,
    });
  }

  return { uploaded, batches };
}

const MAX_USAGE_BATCH_SIZE = 500;

/**
 * Adds usages to stored keys that have none. The server changes no texts and starts no
 * translations, so sending the same usages again is safe.
 * @returns how many keys got usages
 */
export async function uploadTranslationKeyUsages(
  client: HttpClient,
  projectUuid: string,
  token: string,
  keys: TranslationKeyUsagesPayload[],
  batchSize = 100,
  unreadableFiles = 0,
): Promise<number> {
  const size = Math.min(batchSize, MAX_USAGE_BATCH_SIZE);
  let added = 0;

  for (let i = 0; i < Math.max(keys.length, unreadableFiles > 0 ? 1 : 0); i += size) {
    const response = await client.post<{ data: { added: number } }>(
      `/api/projects/${projectUuid}/translation-keys/usages`,
      {
        entries: keys.slice(i, i + size),
        // Counted once, however many batches follow.
        ...(i === 0 && unreadableFiles > 0 ? { unreadable_files: unreadableFiles } : {}),
      },
      { token },
    );
    added += response.data.added;
  }

  return added;
}

export interface InitialImportEntryPayload {
  translationKey: string;
  sourceValue: string;
  codeContext?: TranslationKeyPayload['codeContext'];
  translations?: Record<string, string>;
}

export interface InitialImportBatchResponse {
  data: {
    accepted_keys: number;
    skipped_keys: number;
    imported_translations: number;
    skipped_translations: number;
    missing_translations: number;
    ignored_languages?: string[];
    analysis_dispatched: boolean;
  };
}

export interface InitialImportResult {
  uploaded: number;
  batches: number;
  acceptedKeys: number;
  skippedKeys: number;
  importedTranslations: number;
  skippedTranslations: number;
  missingTranslations: number;
  ignoredLanguages: string[];
  analysisDispatched: boolean;
}

export async function uploadInitialImport(
  client: HttpClient,
  projectUuid: string,
  token: string,
  sourceLanguage: string,
  entries: InitialImportEntryPayload[],
  batchSize = 100,
  onProgress?: UploadProgressCallback,
): Promise<InitialImportResult> {
  const seenKeys = new Set<string>();
  const uniqueEntries: InitialImportEntryPayload[] = [];
  for (const entry of entries) {
    if (seenKeys.has(entry.translationKey)) {
      continue;
    }
    seenKeys.add(entry.translationKey);
    uniqueEntries.push(entry);
  }

  let uploaded = 0;
  let batches = 0;
  let acceptedKeys = 0;
  let skippedKeys = 0;
  let importedTranslations = 0;
  let skippedTranslations = 0;
  let missingTranslations = 0;
  const ignoredLanguages = new Set<string>();
  let analysisDispatched = false;
  const importId = crypto.randomUUID();
  const totalBatch = uniqueEntries.length === 0 ? 0 : Math.ceil(uniqueEntries.length / batchSize);

  for (let i = 0; i < uniqueEntries.length; i += batchSize) {
    const batch = uniqueEntries.slice(i, i + batchSize);
    const currentBatch = batches + 1;
    const response = await client.post<InitialImportBatchResponse>(
      `/api/projects/${projectUuid}/translations/initial-import`,
      {
        source_language: sourceLanguage,
        entries: batch,
        current_batch: currentBatch,
        total_batch: totalBatch,
        import_id: importId,
      },
      { token },
    );

    acceptedKeys += response.data.accepted_keys;
    skippedKeys += response.data.skipped_keys;
    importedTranslations += response.data.imported_translations;
    skippedTranslations += response.data.skipped_translations;
    missingTranslations += response.data.missing_translations;
    for (const lang of response.data.ignored_languages ?? []) {
      ignoredLanguages.add(lang);
    }
    analysisDispatched = analysisDispatched || response.data.analysis_dispatched;

    uploaded += batch.length;
    batches += 1;
    onProgress?.({
      batch: currentBatch,
      totalBatches: totalBatch,
      uploaded,
      total: uniqueEntries.length,
    });
  }

  return {
    uploaded,
    batches,
    acceptedKeys,
    skippedKeys,
    importedTranslations,
    skippedTranslations,
    missingTranslations,
    ignoredLanguages: Array.from(ignoredLanguages).sort(),
    analysisDispatched,
  };
}

import type { CliConfig } from '../../config/cli-config';
