/**
 * Context Finder Service
 *
 * Searches for translation key usages in code and extracts surrounding context.
 */

import { analysisStore, configStore } from '../stores';
import type { UsageContext } from '../types';
import {
  type KeySearchResult,
  type MissingContext,
  readSource,
  searchCodeContext,
} from './code-context/search';

/** Maximum number of context snippets per key */
const MAX_CONTEXTS_PER_KEY = 10;

/** Number of lines to extract around each match */
const CONTEXT_LINES = 15;

/** Maximum snippet length in characters to avoid DB overflow */
const MAX_SNIPPET_LENGTH = 5000;

/** The server stores all snippets of a key in one 64 KB column. */
const MAX_CONTEXT_BYTES_PER_KEY = 60_000;

const READ_CONCURRENCY = 16;

export interface KeyWithSourceValue {
  key: string;
  sourceValue: string;
}

export interface KeyContextResult extends KeyWithSourceValue {
  contexts: UsageContext[];
  /** The key is assembled at runtime, the contexts show the assembling code. */
  isDynamic?: boolean;
  /** Set when there are no contexts. */
  missing?: MissingContext;
}

export interface FindContextOptions {
  /** All keys of the project, which makes the search more certain than the searched keys alone. */
  knownKeys?: Iterable<string>;
  onProgress?: ContextProgressCallback;
}

/** Progress of the search, scaled to the number of keys. */
export type ContextProgressCallback = (info: { current: number; total: number }) => void;

/**
 * Extract context lines around a match
 * @param lines - All lines of the file
 * @param matchLine - Line number of the match (0-indexed)
 * @returns Context with snippet and line info
 */
export function extractContext(lines: string[], matchLine: number, filePath: string): UsageContext {
  const startLine = Math.max(0, matchLine - CONTEXT_LINES);
  const endLine = Math.min(lines.length - 1, matchLine + CONTEXT_LINES);

  const snippetLines = lines.slice(startLine, endLine + 1);

  let snippet = snippetLines.join('\n');
  if (snippet.length > MAX_SNIPPET_LENGTH) {
    snippet = `${snippet.slice(0, MAX_SNIPPET_LENGTH)}\n... (truncated)`;
  }

  return {
    filePath,
    lineNumber: matchLine + 1, // 1-indexed
    snippet,
    snippetStartLine: startLine + 1, // 1-indexed
    snippetEndLine: endLine + 1, // 1-indexed
  };
}

/** Largest size of the stored JSON: the server escapes slashes, and may write `é` as `\u00e9`. */
function getStoredSize(context: UsageContext): number {
  const json = JSON.stringify(context);
  const escaped = json.match(/[^\0-\x7f]/g)?.length ?? 0;
  return json.length + escaped * 5 + (json.match(/\//g)?.length ?? 0) + 1;
}

function limitContextSize(contexts: UsageContext[]): UsageContext[] {
  let size = 2;
  return contexts.filter((context) => {
    const contextSize = getStoredSize(context);
    if (size + contextSize > MAX_CONTEXT_BYTES_PER_KEY) return false;
    size += contextSize;
    return true;
  });
}

async function extractContexts(
  searchResults: Map<string, KeySearchResult>,
): Promise<Map<string, UsageContext[]>> {
  const contexts = new Map<string, UsageContext[]>();
  const requests = new Map<string, Array<{ target: UsageContext[]; slot: number; line: number }>>();
  for (const [key, { usages }] of searchResults) {
    const target: UsageContext[] = [];
    contexts.set(key, target);
    usages.slice(0, MAX_CONTEXTS_PER_KEY).forEach(({ filePath, line }, slot) => {
      const fileRequests = requests.get(filePath);
      if (fileRequests) fileRequests.push({ target, slot, line });
      else requests.set(filePath, [{ target, slot, line }]);
    });
  }

  const files = requests.entries();
  async function worker(): Promise<void> {
    for (const [filePath, fileRequests] of files) {
      const lines = (await readSource(filePath))?.split('\n');
      if (!lines) continue;
      for (const { target, slot, line } of fileRequests) {
        target[slot] = extractContext(lines, line, filePath);
      }
    }
  }
  await Promise.all(Array.from({ length: READ_CONCURRENCY }, () => worker()));

  for (const [key, found] of contexts) {
    // A file that disappeared during the search leaves a gap.
    contexts.set(key, limitContextSize(found.filter(Boolean)));
  }
  return contexts;
}

/**
 * Find all usages of a translation key in a directory
 * @param key - Translation key to search for
 * @param searchDir - Directory to search in
 * @returns Array of usage contexts (max 10), best first
 */
export async function findKeyUsages(key: string, searchDir: string): Promise<UsageContext[]> {
  const [result] = await findContextForKeys([{ key, sourceValue: '' }], searchDir);
  return result?.contexts ?? [];
}

/**
 * Find context for multiple keys
 * @param keys - Array of keys with source values
 * @param searchDir - Directory to search in
 * @returns Array with contexts added to each key
 */
export async function findContextForKeys(
  keys: KeyWithSourceValue[],
  searchDir: string,
  options: FindContextOptions = {},
): Promise<KeyContextResult[]> {
  if (keys.length === 0) return [];

  const analysis = analysisStore.getState();
  const { extensions, translationsDirs } = configStore.getState();
  const total = keys.length;
  let reported = -1;
  const reportProgress = (share: number): void => {
    const current = Math.floor(share * total);
    if (current === reported) return;
    reported = current;
    analysis.setProgress(current, total);
    analysis.setTaskProgress('find_code_context', current, total);
    options.onProgress?.({ current, total });
  };

  const searchResults = await searchCodeContext({
    keys: keys.map(({ key }) => key),
    knownKeys: options.knownKeys,
    sourceTexts: new Map(keys.map(({ key, sourceValue }) => [key, sourceValue])),
    searchDir,
    extensions,
    translationsDirs,
    onFile: (current, fileCount) => reportProgress((current / Math.max(1, fileCount)) * 0.95),
  });
  const contexts = await extractContexts(searchResults);
  reportProgress(1);

  return keys.map(({ key, sourceValue }) => {
    const result = searchResults.get(key);
    return {
      key,
      sourceValue,
      contexts: contexts.get(key) ?? [],
      ...(result?.isDynamic ? { isDynamic: true } : {}),
      ...(result?.missing ? { missing: result.missing } : {}),
    };
  });
}
