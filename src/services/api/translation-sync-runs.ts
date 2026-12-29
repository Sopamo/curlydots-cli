import { z } from 'zod';
import type {
  TranslationSyncKeyPayload,
  TranslationSyncRunResponse,
} from '../../types/translation-sync';
import type { HttpClient } from '../http/client';

const translationSyncRunResponseSchema = z.object({
  data: z.object({
    run_id: z.string().min(1),
    status: z.string().min(1),
    imported_keys_count: z.number().int().nonnegative(),
    queued_batches_count: z.number().int().nonnegative(),
  }),
});

export async function startTranslationSyncRun(
  client: HttpClient,
  teamSlug: string,
  projectSlug: string,
  token: string,
  sourceLanguage: string,
  keys: TranslationSyncKeyPayload[],
  idempotencyKey: string,
): Promise<TranslationSyncRunResponse['data']> {
  const response = await client.post<unknown>(
    `/api/teams/${encodeURIComponent(teamSlug)}/projects/${encodeURIComponent(projectSlug)}/translation-sync-runs`,
    { source_language: sourceLanguage, keys },
    {
      token,
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
    },
  );

  const parsed = translationSyncRunResponseSchema.safeParse(response);
  if (!parsed.success) {
    throw new Error('Invalid translation sync run response from server.');
  }

  return parsed.data.data;
}
