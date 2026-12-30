import { createHash } from 'node:crypto';
import type { SourceOperationRequest } from '../../src/services/api/source-ingestion';

export interface SentRequest {
  method: string;
  url: string;
  headers: Headers;
  body: string;
}

export interface SentEntry {
  key: string;
  definitions: Array<{ file: string; line: number | null; value: string | null }>;
  usages?: Array<{ file: string; line: number; snippet: string }>;
}

type Reply = (request: SentRequest) => Response | undefined | Promise<Response | undefined>;

/**
 * The upload API as the CLI sees it. It refuses chunks that were not announced, like the real one, and
 * remembers everything that was sent.
 */
export function fakeSourceServer(
  options: {
    configuration?: Record<string, unknown>;
    existingKeys?: string[];
    result?: { counts?: Record<string, number>; warnings?: Array<Record<string, string>> };
    /** Answers a request instead of the server when it returns a response. */
    reply?: Reply;
  } = {},
) {
  const requests: SentRequest[] = [];
  const starts: SourceOperationRequest[] = [];
  const chunks = new Map<number, string>();

  const operation = (status: string, extra: Record<string, unknown> = {}) =>
    Response.json({
      data: {
        operation_id: starts.at(-1)?.operation_id,
        command: starts.at(-1)?.command,
        status,
        missing_chunks: (starts.at(-1)?.chunks ?? []).map((_, position) => position),
        result: null,
        sync_run: null,
        ...extra,
      },
    });

  async function handle(sent: SentRequest): Promise<Response> {
    requests.push(sent);
    const custom = await options.reply?.(sent);
    if (custom) return custom;

    const { pathname, searchParams } = new URL(sent.url);
    if (pathname.endsWith('/source-ingestion')) {
      const expected = options.configuration?.source_language ?? 'en';
      if (searchParams.get('source_language') !== expected) {
        const message = `This upload is declared as ${searchParams.get('source_language')}, but the source language of this project is ${expected}. Nothing was written.`;
        return Response.json({ message }, { status: 422 });
      }
      return Response.json({
        data: {
          protocol_version: 1,
          project_id: 'project-123',
          source_language: 'en',
          source_branch: null,
          source_paths: [],
          parser: 'node-module',
          parser_file: '',
          extensions: [],
          configuration_revision: 'c'.repeat(64),
          ingestion_revision: 7,
          latest_key_id: 42,
          last_synced_commit: null,
          ...options.configuration,
        },
      });
    }
    if (pathname.endsWith('/translation-keys')) {
      return Response.json({ data: { keys: options.existingKeys ?? [] } });
    }
    if (pathname.endsWith('/operations')) {
      starts.push(JSON.parse(sent.body));
      return operation('staging');
    }
    const position = pathname.match(/\/chunks\/(\d+)$/)?.[1];
    if (position !== undefined) {
      const hash = createHash('sha256').update(sent.body).digest('hex');
      if (starts.at(-1)?.chunks[Number(position)] !== hash) {
        return Response.json({ message: 'Unknown chunk.' }, { status: 409 });
      }
      chunks.set(Number(position), sent.body);
      return new Response(null, { status: 204 });
    }
    if (pathname.endsWith('/commit')) {
      return operation('committed', {
        missing_chunks: [],
        result: { counts: {}, warnings: [], ...options.result },
      });
    }
    return Response.json({ message: `Unexpected request: ${pathname}` }, { status: 500 });
  }

  return {
    requests,
    starts,
    handle,
    fetch: (async (input: string | URL | Request, init?: RequestInit) =>
      handle({
        method: init?.method ?? 'GET',
        url: input.toString(),
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? init.body : '',
      })) as unknown as typeof fetch,
    /** Every key that was uploaded, in the order it was sent. */
    entries: (): SentEntry[] =>
      [...chunks].sort(([a], [b]) => a - b).flatMap(([, body]) => JSON.parse(body)),
    texts: (): Record<string, string | null | undefined> =>
      Object.fromEntries(
        [...chunks.values()]
          .flatMap((body) => JSON.parse(body) as SentEntry[])
          .map(({ key, definitions }) => [key, definitions[0]?.value]),
      ),
    wrote: () => requests.some(({ method }) => method !== 'GET'),
  };
}
