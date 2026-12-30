/**
 * Context Finder Service
 *
 * Searches for translation key usages in code and extracts surrounding context.
 */

import { realpathSync } from 'node:fs';
import { extname, relative } from 'node:path';
import { analysisStore, configStore } from '../stores';
import type { UsageContext } from '../types';
import { listFilesRespectingGitIgnore } from '../utils/git-aware-files';
import { globalLogger } from '../utils/logger';
import { plural } from '../utils/plural';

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

const EXCLUDED_DIRECTORIES = new Set(['.curlydots', '.git', 'node_modules', 'dist', 'build']);

/** Formats that only ever hold translations, wherever they are stored. */
const CATALOG_EXTENSIONS = new Set(['.arb', '.po', '.pot', '.xlf', '.xliff']);

const QUOTES = new Set(["'", '"', '`']);

const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });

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
 * Extract the lines around a match. A long snippet loses its outermost lines, never the match.
 * @param lines - All lines of the file
 * @param matchLine - Line number of the match (0-indexed)
 * @param matchColumn - Column of the match, to cut a matching line that is too long by itself
 */
export function extractContext(
  lines: string[],
  matchLine: number,
  filePath: string,
  matchColumn = 0,
): UsageContext {
  let start = matchLine;
  let end = matchLine;
  let snippet = lines[matchLine] ?? '';

  if (snippet.length > MAX_SNIPPET_LENGTH) {
    const from = Math.max(0, matchColumn - MAX_SNIPPET_LENGTH / 2);
    snippet = snippet.slice(from, from + MAX_SNIPPET_LENGTH);
  } else {
    for (let distance = 1; distance <= CONTEXT_LINES; distance++) {
      const before = lines[matchLine - distance];
      if (start === matchLine - distance + 1 && before !== undefined) {
        if (snippet.length + before.length + 1 <= MAX_SNIPPET_LENGTH) {
          snippet = `${before}\n${snippet}`;
          start -= 1;
        }
      }
      const after = lines[matchLine + distance];
      if (end === matchLine + distance - 1 && after !== undefined) {
        if (snippet.length + after.length + 1 <= MAX_SNIPPET_LENGTH) {
          snippet = `${snippet}\n${after}`;
          end += 1;
        }
      }
    }
  }

  return {
    filePath,
    lineNumber: matchLine + 1, // 1-indexed
    snippet,
    snippetStartLine: start + 1, // 1-indexed
    snippetEndLine: end + 1, // 1-indexed
  };
}

interface KeyNode {
  next: Map<string, KeyNode>;
  key?: string;
}

function buildKeyTree(keys: Iterable<string>): KeyNode {
  const root: KeyNode = { next: new Map() };

  for (const key of keys) {
    let node = root;
    for (const character of key.split('')) {
      let child = node.next.get(character);
      if (!child) {
        child = { next: new Map() };
        node.next.set(character, child);
      }
      node = child;
    }
    node.key = key;
  }

  return root;
}

/**
 * Whether the characters around a match show the whole key. Dotted keys look like property
 * access without quotes, so `user.name` in code is no usage of the key "user.name".
 */
function isWholeKey(key: string, left: string, right: string): boolean {
  if (QUOTES.has(left)) {
    // The second form is a quote that is itself escaped: \"common.save\"
    return right === left || right === '\\';
  }

  if (left === '>') {
    return right === '<' && /[\s._:/-]/.test(key);
  }

  if ((left === ':' || left === ']') && QUOTES.has(right)) {
    // t('namespace:common.save') and data-i18n="[title]common.save"
    return true;
  }

  // Generated accessors and symbols: R.string.common_save, t(:common_save)
  return (left === ':' || left === '.') && /^\w+_\w+$/.test(key) && !/[\w]/.test(right);
}

/** An entry of a catalog, such as `'common.save': 'Save'` or `"common.save" => "Save"`. */
function isDefinition(line: string, start: number, end: number): boolean {
  const before = line.slice(0, start).trimEnd().at(-1);
  return (
    (before === undefined || before === '{' || before === ',' || before === '[') &&
    /^\s*(?::(?!:)|=>)/.test(line.slice(end))
  );
}

/** Columns of the whole keys used in a line, one per key. */
function findKeysInLine(line: string, tree: KeyNode): Map<string, number> {
  const found = new Map<string, number>();

  for (let start = 1; start < line.length; start++) {
    const left = line[start - 1] as string;
    if (!QUOTES.has(left) && left !== '>' && left !== ':' && left !== ']' && left !== '.') {
      continue;
    }

    let node: KeyNode | undefined = tree;
    for (let end = start; end < line.length; end++) {
      node = node.next.get(line[end] as string);
      if (!node) break;
      if (node.key === undefined || found.has(node.key)) continue;
      const right = line[end + 1] ?? '';
      if (
        isWholeKey(node.key, left, right) &&
        !(QUOTES.has(left) && isDefinition(line, start - 1, end + 2))
      ) {
        found.set(node.key, start);
      }
    }
  }

  return found;
}

/** Three-letter codes are left out: "src" and "bin" are languages too. */
function isLanguageName(name: string): boolean {
  if (!/^[a-z]{2}(?:[-_][a-z0-9]{2,8})*$/i.test(name)) {
    return false;
  }

  try {
    return languageNames.of(name.replaceAll('_', '-')) !== undefined;
  } catch {
    return false;
  }
}

/** Whether the file holds the texts of one language inside a translations directory. */
function isCatalogFile(relativePath: string): boolean {
  const { translationsDirs, sourceLanguage } = configStore.getState();

  return (
    CATALOG_EXTENSIONS.has(extname(relativePath)) ||
    translationsDirs.some((translationsDir) => {
      const directory = translationsDir
        .replaceAll('\\', '/')
        .replace(/^\.\/|^\.$/, '')
        .replace(/\/+$/, '');
      const prefix = directory === '' ? '' : `${directory}/`;
      if (!relativePath.startsWith(prefix)) return false;
      const [entry = ''] = relativePath.slice(prefix.length).split('/');
      const name = entry.replace(/\..*$/, '');
      return name !== '' && (name === sourceLanguage || isLanguageName(name));
    })
  );
}

function isSearchable(filePath: string): boolean {
  const { extensions } = configStore.getState();
  const relativePath = filePath.replaceAll('\\', '/');

  return (
    !relativePath.split('/').some((directory) => EXCLUDED_DIRECTORIES.has(directory)) &&
    !isCatalogFile(relativePath) &&
    (extensions.length === 0 || extensions.some((extension) => relativePath.endsWith(extension)))
  );
}

/**
 * Find all usages of a translation key in a directory
 * @param key - Translation key to search for
 * @param searchDir - Directory to search in
 * @returns Array of usage contexts (max 10)
 */
export async function findKeyUsages(key: string, searchDir: string): Promise<UsageContext[]> {
  const [entry] = await findContextForKeys([{ key, sourceValue: '' }], searchDir);

  return entry?.contexts ?? [];
}

export type ContextProgressCallback = (info: { current: number; total: number }) => void;

/**
 * Finds where each key is used. Every file is read once, however many keys there are.
 * @param keys - Keys with their source values
 * @param searchDir - Directory to search in
 * @param onProgress - Called with the number of files searched so far
 * @param onUnreadableFile - Called for a file whose usages are unknown because it cannot be read
 * @returns The keys in the given order with their usages, which can be none
 */
export async function findContextForKeys(
  keys: Array<{ key: string; sourceValue: string }>,
  searchDir: string,
  onProgress?: ContextProgressCallback,
  onUnreadableFile?: (filePath: string) => void,
): Promise<Array<{ key: string; sourceValue: string; contexts: UsageContext[] }>> {
  const contextsByKey = new Map<string, UsageContext[]>(keys.map(({ key }) => [key, []]));
  const tree = buildKeyTree(contextsByKey.keys());
  const files =
    keys.length === 0 ? [] : await listFilesRespectingGitIgnore(searchDir, isSearchable);
  const analysis = analysisStore.getState();

  for (const [index, file] of files.entries()) {
    try {
      const content = await Bun.file(file).text();
      const lines = content.split('\n');

      if (!isBinaryFile(content) && !isLikelyGeneratedBundle(content.length, lines.length)) {
        const filePath = relativeTo(searchDir, file);
        for (const [lineIndex, line] of lines.entries()) {
          for (const [key, column] of findKeysInLine(line, tree)) {
            const contexts = contextsByKey.get(key);
            if (contexts && contexts.length < MAX_CONTEXTS_PER_KEY) {
              contexts.push(extractContext(lines, lineIndex, filePath, column));
            }
          }
        }
      }
    } catch {
      onUnreadableFile?.(relativeTo(searchDir, file));
    }

    analysis.setProgress(index + 1, files.length);
    analysis.setTaskProgress('find_code_context', index + 1, files.length);
    onProgress?.({ current: index + 1, total: files.length });
  }

  return keys.map((entry) => ({ ...entry, contexts: contextsByKey.get(entry.key) ?? [] }));
}

export function warnAboutUnreadableFiles(filePaths: string[]): void {
  if (filePaths.length > 0) {
    globalLogger.warn(
      `Could not search ${filePaths.length} ${plural(filePaths.length, 'file')} for code usages: ${filePaths.slice(0, 5).join(', ')}${filePaths.length > 5 ? ', …' : ''}. Usages already stored in CurlyDots are kept.`,
    );
  }
}

/** Git resolves symbolic links in the paths it lists, a plain directory scan does not. */
function relativeTo(searchDir: string, file: string): string {
  const path = relative(realpathSync(searchDir), file);

  return (path.startsWith('..') ? relative(searchDir, file) : path).replaceAll('\\', '/');
}
