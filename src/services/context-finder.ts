/**
 * Context Finder Service
 *
 * Searches for translation key usages in code and extracts surrounding context.
 */

import { analysisStore, configStore } from '../stores';
import type { UsageContext } from '../types';
import { listFilesRespectingGitIgnore } from '../utils/git-aware-files';

/** Maximum number of context snippets per key */
const MAX_CONTEXTS_PER_KEY = 10;

/** Number of lines to extract around each match */
const CONTEXT_LINES = 15;

/** Maximum snippet length in characters to avoid DB overflow */
const MAX_SNIPPET_LENGTH = 5000;

/**
 * Heuristic for generated/minified bundles: useful code context almost always
 * comes from source files, while one-line bundles are noisy and expensive to scan.
 */
const GENERATED_FILE_AVG_LINE_LENGTH_THRESHOLD = 500;

/**
 * Check if a file is likely binary
 */
function isBinaryFile(content: string): boolean {
  // Check for null bytes which indicate binary content
  return content.includes('\0');
}

function isLikelyGeneratedBundle(contentLength: number, lineCount: number): boolean {
  return lineCount > 0 && contentLength / lineCount > GENERATED_FILE_AVG_LINE_LENGTH_THRESHOLD;
}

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

/**
 * Search for a key in file content
 * @param content - File content
 * @param key - Translation key to search for
 * @returns Array of line numbers (0-indexed) where key is found
 */
function findKeyInContent(content: string, key: string): number[] {
  const lines = content.split('\n');
  const matches: number[] = [];

  // Escape special regex characters in the key
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // Match patterns: 'key', "key", or key (unquoted in certain contexts)
  const patterns = [new RegExp(`['"]${escapedKey}['"]`), new RegExp(`\\b${escapedKey}\\b`)];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    for (const pattern of patterns) {
      if (pattern.test(line)) {
        matches.push(i);
        break; // Only count line once even if multiple matches
      }
    }
  }

  return matches;
}

async function listSearchableFiles(searchDir: string): Promise<string[]> {
  const config = configStore.getState();

  return listFilesRespectingGitIgnore(searchDir, (filePath) => {
    const relativePath = filePath.replaceAll('\\', '/');
    if (relativePath.split('/').includes('.curlydots')) {
      return false;
    }

    if (
      relativePath.includes('node_modules/') ||
      relativePath.includes('/node_modules/') ||
      relativePath.includes('/.git/') ||
      relativePath.startsWith('.git/') ||
      relativePath.includes('/dist/') ||
      relativePath.startsWith('dist/') ||
      relativePath.includes('/build/') ||
      relativePath.startsWith('build/')
    ) {
      return false;
    }

    if (config.extensions.length === 0) {
      return true;
    }

    return config.extensions.some((extension) => relativePath.endsWith(extension));
  });
}

/**
 * Find all usages of a translation key in a directory
 * @param key - Translation key to search for
 * @param searchDir - Directory to search in
 * @param files - Files to search, when the caller listed them already
 * @param onUnreadableFile - Called for files that exist but cannot be read
 * @returns Array of usage contexts (max 10)
 */
export async function findKeyUsages(
  key: string,
  searchDir: string,
  files?: string[],
  onUnreadableFile?: (filePath: string) => void,
): Promise<UsageContext[]> {
  const contexts: UsageContext[] = [];
  const searchableFiles = files ?? (await listSearchableFiles(searchDir));

  for (const filePath of searchableFiles) {
    if (contexts.length >= MAX_CONTEXTS_PER_KEY) break;

    try {
      const file = Bun.file(filePath);
      const content = await file.text();

      if (isBinaryFile(content)) continue;
      const lines = content.split('\n');
      if (isLikelyGeneratedBundle(content.length, lines.length)) continue;
      const matchLines = findKeyInContent(content, key);

      for (const matchLine of matchLines) {
        if (contexts.length >= MAX_CONTEXTS_PER_KEY) break;

        const context = extractContext(lines, matchLine, filePath);
        contexts.push(context);
      }
    } catch (error) {
      // Git still lists a deleted file until the deletion is staged.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        onUnreadableFile?.(filePath);
      }
    }
  }

  return contexts;
}

/**
 * Find context for multiple missing keys
 * @param missingKeys - Array of missing keys with source values
 * @param searchDir - Directory to search in
 * @returns Array with contexts added to each key
 */
export type ContextProgressCallback = (info: {
  current: number;
  total: number;
  key: string;
}) => void;

const DEFAULT_CONCURRENCY = 10;

export interface ContextSearchOptions {
  isExcluded?: (filePath: string) => boolean;
  onUnreadableFile?: (filePath: string) => void;
}

export async function findContextForKeys(
  missingKeys: Array<{ key: string; sourceValue: string }>,
  searchDir: string,
  onProgress?: ContextProgressCallback,
  options: ContextSearchOptions = {},
): Promise<Array<{ key: string; sourceValue: string; contexts: UsageContext[] }>> {
  const analysis = analysisStore.getState();
  const results: Array<{ key: string; sourceValue: string; contexts: UsageContext[] }> = new Array(
    missingKeys.length,
  );
  let completed = 0;
  if (missingKeys.length === 0) return [];
  const files = (await listSearchableFiles(searchDir)).filter(
    (file) => !options.isExcluded?.(file),
  );

  async function processKey(index: number): Promise<void> {
    const item = missingKeys[index];
    if (!item) return;

    const contexts = await findKeyUsages(item.key, searchDir, files, options.onUnreadableFile);
    results[index] = { key: item.key, sourceValue: item.sourceValue, contexts };

    completed += 1;
    analysis.setCurrentKey(item.key);
    analysis.setProgress(completed, missingKeys.length);
    analysis.setTaskProgress('find_code_context', completed, missingKeys.length);
    onProgress?.({ current: completed, total: missingKeys.length, key: item.key });
  }

  // Process keys in parallel with concurrency limit
  let nextIndex = 0;
  async function worker(): Promise<void> {
    while (nextIndex < missingKeys.length) {
      const index = nextIndex;
      nextIndex += 1;
      await processKey(index);
    }
  }

  const workers = Array.from({ length: Math.min(DEFAULT_CONCURRENCY, missingKeys.length) }, () =>
    worker(),
  );
  await Promise.all(workers);

  return results.filter(Boolean);
}
