import type { ExistingKeysResponse, TranslationKeyPayload } from '../../types/translation-keys';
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
    `/api/projects/${projectUuid}/translation-keys?includeSourceKeys=1&includeSourceValues=1`,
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

export type TranslateKeysMode = 'missing_only' | 'overwrite_ai';

export interface TranslateKeysRequest {
  keys?: string[];
  keyIds?: string[];
  languages?: string[];
  mode?: TranslateKeysMode;
}

export interface TranslateKeysResult {
  queued_translations: number;
  queued_keys: number;
  languages: string[];
  skipped_already_in_progress: number;
  skipped_existing: number;
  skipped_missing_source: number;
}

export interface TranslateKeysResponse {
  data: TranslateKeysResult;
}

export interface DeleteTranslationKeyResult {
  id: string;
  key: string;
  deleted: boolean;
}

export interface DeleteTranslationKeyResponse {
  data: DeleteTranslationKeyResult;
}

export async function translateTranslationKeys(
  client: HttpClient,
  projectUuid: string,
  token: string,
  request: TranslateKeysRequest,
): Promise<TranslateKeysResult> {
  const payload: Record<string, unknown> = {};
  if (request.keys && request.keys.length > 0) {
    payload.keys = request.keys;
  }
  if (request.keyIds && request.keyIds.length > 0) {
    payload.key_ids = request.keyIds;
  }
  if (request.languages && request.languages.length > 0) {
    payload.languages = request.languages;
  }
  if (request.mode) {
    payload.mode = request.mode;
  }

  const response = await client.post<TranslateKeysResponse>(
    `/api/projects/${encodeURIComponent(projectUuid)}/translation-keys/translate`,
    payload,
    { token, retry: false },
  );

  return response.data;
}

export async function deleteTranslationKey(
  client: HttpClient,
  projectUuid: string,
  token: string,
  target: { key?: string; keyId?: string },
): Promise<DeleteTranslationKeyResult> {
  const params = new URLSearchParams();
  if (target.keyId) {
    params.set('key_id', target.keyId);
  } else if (target.key) {
    params.set('key', target.key);
  }

  const response = await client.delete<DeleteTranslationKeyResponse>(
    `/api/projects/${encodeURIComponent(projectUuid)}/translation-keys?${params.toString()}`,
    { token, retry: false },
  );

  return response.data;
}

import type { CliConfig } from '../../config/cli-config';
