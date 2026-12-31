import { z } from 'zod';
import { type HttpClient, HttpClientError } from '../http/client';

const PROTOCOL_VERSION = 1;

/** The language an upload is declared to be in, which has to be the source language of the project. */
export interface DeclaredSource {
  /** Also the name of the language folder or file in the repository. */
  language: string;
  formality?: string;
}

export type SourceCommand = 'push' | 'push_update_changed' | 'sync_partial' | 'sync_full';

const configurationSchema = z.object({
  data: z.object({
    protocol_version: z.number(),
    project_id: z.string().min(1),
    source_language: z.string(),
    source_branch: z.string().nullable(),
    source_paths: z.array(z.string()),
    parser: z.string(),
    parser_file: z.string(),
    extensions: z.array(z.string()),
    configuration_revision: z.string(),
    ingestion_revision: z.number().int(),
    latest_key_id: z.number().int(),
    last_synced_commit: z.string().nullable(),
  }),
});

const operationSchema = z.object({
  data: z.object({
    operation_id: z.string(),
    status: z.enum(['staging', 'assessing', 'committed']),
    missing_chunks: z.array(z.number().int()),
    result: z
      .object({
        counts: z.record(z.string(), z.number()),
        warnings: z.array(z.object({ type: z.string(), key: z.string(), message: z.string() })),
      })
      .nullable(),
    sync_run: z
      .object({ id: z.string(), status: z.string(), queued_batches_count: z.number().int() })
      .nullable(),
  }),
});

export type SourceConfiguration = z.infer<typeof configurationSchema>['data'];
export type SourceOperation = z.infer<typeof operationSchema>['data'];

/** The body that starts an upload. A retry has to send exactly the same content again. */
export interface SourceOperationRequest {
  operation_id: string;
  command: SourceCommand;
  source_language: string;
  source_formality?: string;
  configuration_revision: string;
  ingestion_revision: number;
  latest_key_id: number;
  source: {
    checkout_branch: string | null;
    ci_branch: string | null;
    commit: string | null;
    contains_last_commit: boolean | null;
  };
  paths: Array<{ path: string; files: string[] }>;
  errors: Array<{ file: string; reason: string }>;
  usage_scan: { extensions: string[]; failed_files: string[] };
  /** SHA-256 of every chunk body. */
  chunks: string[];
}

function parse<T>(schema: z.ZodType<T>, response: unknown): T {
  const parsed = schema.safeParse(response);
  if (!parsed.success) {
    throw new Error(
      'The CurlyDots server sent an answer this version of the CLI does not understand.',
    );
  }
  return parsed.data;
}

/**
 * Reads what an upload is checked against. Has to happen before the scan, so that the server notices
 * changes made since, and refuses a wrong source language even when there is nothing to upload.
 *
 * @param projectPath "/api/projects/<uuid>" or "/api/teams/<slug>/projects/<slug>"
 */
export async function fetchSourceConfiguration(
  client: HttpClient,
  projectPath: string,
  token: string,
  source: DeclaredSource,
): Promise<SourceConfiguration> {
  const query = new URLSearchParams({ source_language: source.language });
  if (source.formality) query.set('source_formality', source.formality);

  let response: unknown;
  try {
    response = await client.get(`${projectPath}/source-ingestion?${query}`, { token });
  } catch (error) {
    if (error instanceof HttpClientError && error.meta.status === 404) {
      // Laravel names the route when it does not have one, unlike for a missing project.
      throw new Error(
        /route .* could not be found/i.test(error.message)
          ? 'This CurlyDots server is too old for this version of the CLI. Nothing was written. Update the server first, or use CLI 0.1.26 until then.'
          : 'This project does not exist, or your token has no access to it. Nothing was written.',
      );
    }
    throw error;
  }

  const version = (response as { data?: { protocol_version?: unknown } } | undefined)?.data
    ?.protocol_version;
  if (typeof version === 'number' && version !== PROTOCOL_VERSION) {
    throw new Error(
      'This CurlyDots server needs a newer version of the CLI. Nothing was written. Update it with "npm install -g @curlydots/cli@latest".',
    );
  }

  return parse(configurationSchema, response).data;
}

function operationsPath(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/source-ingestion/operations`;
}

export async function startSourceOperation(
  client: HttpClient,
  projectId: string,
  token: string,
  request: SourceOperationRequest,
): Promise<SourceOperation> {
  return parse(operationSchema, await client.post(operationsPath(projectId), request, { token }))
    .data;
}

export async function uploadSourceChunk(
  client: HttpClient,
  projectId: string,
  token: string,
  operationId: string,
  position: number,
  body: string,
): Promise<void> {
  await client.putRaw(`${operationsPath(projectId)}/${operationId}/chunks/${position}`, body, {
    token,
  });
}

export async function commitSourceOperation(
  client: HttpClient,
  projectId: string,
  token: string,
  operationId: string,
): Promise<SourceOperation> {
  return parse(
    operationSchema,
    await client.post(`${operationsPath(projectId)}/${operationId}/commit`, undefined, { token }),
  ).data;
}
