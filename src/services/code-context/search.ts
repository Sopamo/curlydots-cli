/**
 * Code context search.
 *
 * Reads every file once, collects all places that may refer to a translation key, and then picks
 * the best ones per key. What counts as a usage depends on the whole project, so the decision
 * happens after all files were read.
 */

import { listFilesRespectingGitIgnore } from '../../utils/git-aware-files';
import { findCommentRanges, isInRanges, type Range } from './comments';
import {
  createCatalogMatcher,
  getExtension,
  isNoiseFile,
  isSourceFile,
  isTestFile,
} from './file-kinds';
import { KeyIndex } from './key-index';
import { collectReferences } from './references';
import { SlotStatistics } from './slot-statistics';
import type { Slot } from './slots';

/**
 * Why a key has no context:
 * - other-extension: only used in files that `--extensions` leaves out
 * - tests-or-comments: only mentioned in tests or comments
 * - ambiguous: the key is a common word, and no occurrence looks like a translation
 * - not-found: unused, or assembled in a way the search does not see
 */
export type MissingContextReason =
  'other-extension' | 'tests-or-comments' | 'ambiguous' | 'not-found';

export interface MissingContext {
  reason: MissingContextReason;
  /** Extension of a file that uses the key, for `other-extension`. */
  extension?: string;
}

export interface Usage {
  filePath: string;
  /** 0-indexed */
  line: number;
}

export interface KeySearchResult {
  /** Best usages first. */
  usages: Usage[];
  /** The key is assembled at runtime, the usages show the assembling code. */
  isDynamic: boolean;
  missing?: MissingContext;
}

export interface SearchOptions {
  /** Keys to find usages for. */
  keys: string[];
  /** All keys of the project; more keys make the search more certain. */
  knownKeys?: Iterable<string>;
  searchDir: string;
  /** Empty for all files. */
  extensions: string[];
  /** Translation directories relative to `searchDir`, may be glob patterns. */
  translationsDirs?: string[];
  onFile?: (current: number, total: number) => void;
}

interface SourceFile {
  path: string;
  relativePath: string;
  isSearched: boolean;
  isTest: boolean;
  extension: string;
}

interface Hit {
  file: SourceFile;
  line: number;
  slot: Slot;
  strength: 'strong' | 'medium' | 'weak';
  scoped: boolean;
  inComment: boolean;
}

interface DynamicHit extends Omit<Hit, 'strength' | 'scoped'> {
  /** Number of characters of the key that are written in the code. */
  staticLength: number;
  hasNamespace: boolean;
  needsTrust: boolean;
  /** Matching keys, and whether the file also contains the value that completes the key. */
  matches: Map<string, boolean>;
}

/**
 * Heuristic for generated/minified bundles: useful code context almost always
 * comes from source files, while one-line bundles are noisy and expensive to scan.
 */
const GENERATED_FILE_AVG_LINE_LENGTH_THRESHOLD = 500;
const MAX_FILE_LENGTH = 5_000_000;
const READ_CONCURRENCY = 16;

function isIgnoredPath(relativePath: string): boolean {
  return /(?:^|\/)(?:\.curlydots|\.git|node_modules|dist|build)\//.test(relativePath);
}

/** Returns null for files that are binary, generated or unreadable. */
export async function readSource(path: string): Promise<string | null> {
  try {
    const content = await Bun.file(path).text();
    if (content.length > MAX_FILE_LENGTH || content.includes('\0')) return null;
    const lineCount = content.split('\n').length;
    return content.length / lineCount > GENERATED_FILE_AVG_LINE_LENGTH_THRESHOLD ? null : content;
  } catch {
    return null;
  }
}

function createLineLookup(content: string): (offset: number) => number {
  const starts = [0];
  for (let i = content.indexOf('\n'); i !== -1; i = content.indexOf('\n', i + 1)) {
    starts.push(i + 1);
  }
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };
}

/** Strings and property names without spaces, such as `'sunday'` or `sunday:`. */
function collectValues(content: string): Set<string> {
  const values = new Set<string>();
  for (const match of content.matchAll(/(?<=(['"`]))[\w-]+(?=\1)|[\w-]+(?=\??:)/g)) {
    values.add(match[0]);
  }
  return values;
}

async function listFiles(options: SearchOptions): Promise<SourceFile[]> {
  const { searchDir, extensions, translationsDirs = [] } = options;
  const files: SourceFile[] = [];
  const isCatalog = createCatalogMatcher(translationsDirs);
  const details: Array<Omit<SourceFile, 'path'>> = [];

  const paths = await listFilesRespectingGitIgnore(searchDir, (filePath) => {
    const relativePath = filePath.replaceAll('\\', '/');
    if (isIgnoredPath(relativePath) || isCatalog(relativePath)) return false;
    const isSearched =
      extensions.length === 0
        ? !isNoiseFile(relativePath)
        : extensions.some((extension) => relativePath.endsWith(extension));
    if (!isSearched && !isSourceFile(relativePath)) return false;
    details.push({
      relativePath,
      isTest: false,
      isSearched,
      extension: getExtension(relativePath),
    });
    return true;
  });
  paths.forEach((path, position) => {
    const detail = details[position];
    if (detail) files.push({ path, ...detail });
  });
  return files;
}

function rateHit(hit: Hit, statistics: SlotStatistics): number {
  if (hit.scoped) return 100;
  const trust = statistics.getTrust(hit.slot);
  if (trust === 'trusted') return 100;
  if (hit.strength === 'weak') return 0;
  if (hit.slot.kind === 'member' || hit.slot.kind === 'placeholder' || hit.slot.kind === 'text') {
    return 0;
  }
  if (hit.strength === 'strong') return trust === 'rejected' ? 40 : 60;
  return trust === 'rejected' ? 0 : 50;
}

/** Best rating first, and one usage per file before the second one of a file. */
function rankUsages(
  hits: Array<{ hit: { file: SourceFile; line: number }; rating: number }>,
): Usage[] {
  const perFile = new Map<string, number>();
  const seen = new Set<string>();
  const ranked: Array<{ usage: Usage; rating: number; round: number }> = [];
  for (const { hit, rating } of hits.sort((a, b) => b.rating - a.rating)) {
    const id = `${hit.line}:${hit.file.path}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const round = perFile.get(hit.file.path) ?? 0;
    perFile.set(hit.file.path, round + 1);
    ranked.push({ usage: { filePath: hit.file.path, line: hit.line }, rating, round });
  }
  return ranked
    .sort((a, b) => b.rating - a.rating || a.round - b.round)
    .map((entry) => entry.usage);
}

/** Below this share of otherwise unused keys, a pattern needs further proof. */
const MIN_UNMENTIONED_SHARE = 0.3;

type RatedHit = { hit: DynamicHit; rating: number };

/** Assigns the places that assemble keys at runtime to the keys they can produce. */
function collectAssembledKeys(
  hits: DynamicHit[],
  mentionedKeys: Set<string>,
  statistics: SlotStatistics,
): Map<string, RatedHit[]> {
  const assembled = new Map<string, RatedHit[]>();
  for (const hit of hits) {
    if (hit.inComment) continue;
    const isTrusted = statistics.getTrust(hit.slot) === 'trusted';
    // Outside of a translation call only a clear key prefix counts: `settings.tabs.${name}`.
    if (!isTrusted && (hit.needsTrust || !hit.hasNamespace)) continue;

    // `common.${weekday}` fits all keys in `common`, but most of them are used directly. The
    // others are more likely unused than weekdays.
    const unmentioned = [...hit.matches.keys()].filter((key) => !mentionedKeys.has(key)).length;
    const isBroad = unmentioned / hit.matches.size < MIN_UNMENTIONED_SHARE;
    const entry = { hit, rating: (isTrusted ? 1000 : 0) + hit.staticLength };
    for (const [key, isConfirmed] of hit.matches) {
      if (isBroad && !isConfirmed) continue;
      const list = assembled.get(key);
      if (list) list.push(entry);
      else assembled.set(key, [entry]);
    }
  }
  return assembled;
}

export async function searchCodeContext(
  options: SearchOptions,
): Promise<Map<string, KeySearchResult>> {
  const knownKeys = new Set([...(options.knownKeys ?? []), ...options.keys]);
  const index = new KeyIndex(knownKeys);
  const statistics = new SlotStatistics(knownKeys.size);
  const wanted = new Set(options.keys);
  const hits = new Map<string, Hit[]>();
  /** Keys that the code spells out, also those nobody asked for. */
  const mentionedKeys = new Set<string>();
  const dynamicHits: DynamicHit[] = [];
  const files = await listFiles(options);

  let next = 0;
  let completed = 0;
  async function worker(): Promise<void> {
    while (next < files.length) {
      const file = files[next++];
      if (!file) continue;
      const content = await readSource(file.path);
      if (content !== null) scanFile(file, content);
      completed++;
      options.onFile?.(completed, files.length);
    }
  }

  function scanFile(file: SourceFile, content: string): void {
    file.isTest = isTestFile(file.relativePath, content);
    const countsForStatistics = file.isSearched && !file.isTest;
    const { references, dynamic } = collectReferences(
      content,
      file.relativePath,
      index,
      (slot, text, isKey) => {
        if (countsForStatistics) statistics.observe(slot, text, isKey);
      },
    );
    if (references.length === 0 && dynamic.length === 0) return;

    const getLine = createLineLookup(content);
    let comments: Range[] | undefined;
    const describe = (offset: number) => {
      comments ??= findCommentRanges(content, file.extension);
      return { file, line: getLine(offset), inComment: isInRanges(comments, offset) };
    };
    for (const { keys, offset, slot, strength, scoped } of references) {
      if (countsForStatistics) {
        for (const key of keys) mentionedKeys.add(key);
      }
      const wantedKeys = keys.filter((key) => wanted.has(key));
      if (wantedKeys.length === 0) continue;
      const hit: Hit = { ...describe(offset), slot, strength, scoped };
      for (const key of wantedKeys) {
        const list = hits.get(key);
        if (list) list.push(hit);
        else hits.set(key, [hit]);
      }
    }
    if (!countsForStatistics) return;
    let values: Set<string> | undefined;
    for (const { parts, offset, slot, needsTrust = false } of dynamic) {
      const matches = index.resolvePattern(parts);
      if (matches.size === 0) continue;
      values ??= collectValues(content);
      const confirmed = new Map<string, boolean>();
      for (const [key, value] of matches) confirmed.set(key, values.has(value));
      dynamicHits.push({
        ...describe(offset),
        slot,
        needsTrust,
        staticLength: parts.join('').length,
        hasNamespace: /^[\w$-]{2,}[.|:]/.test(parts[0] ?? ''),
        matches: confirmed,
      });
    }
  }

  await Promise.all(Array.from({ length: READ_CONCURRENCY }, () => worker()));

  const assembled = collectAssembledKeys(dynamicHits, mentionedKeys, statistics);
  const results = new Map<string, KeySearchResult>();
  for (const key of wanted) {
    const keyHits = hits.get(key) ?? [];
    const rated = keyHits
      .map((hit) => ({ hit, rating: rateHit(hit, statistics) }))
      .filter(({ rating }) => rating > 0);
    const usable = rated.filter(
      ({ hit }) => hit.file.isSearched && !hit.file.isTest && !hit.inComment,
    );
    if (usable.length > 0) {
      results.set(key, { usages: rankUsages(usable), isDynamic: false });
      continue;
    }
    const assembledHits = assembled.get(key);
    if (assembledHits) {
      results.set(key, { usages: rankUsages(assembledHits), isDynamic: true });
      continue;
    }
    const inOtherExtension = rated.find(
      ({ hit }) => !hit.file.isSearched && !hit.file.isTest && !hit.inComment,
    );
    const missing = ((): KeySearchResult['missing'] => {
      if (inOtherExtension) {
        return { reason: 'other-extension', extension: inOtherExtension.hit.file.extension };
      }
      if (rated.length > 0) return { reason: 'tests-or-comments' };
      const isMentioned = keyHits.some(
        ({ slot }) => slot.kind !== 'member' && slot.kind !== 'placeholder',
      );
      if (isMentioned) return { reason: 'ambiguous' };
      return { reason: 'not-found' };
    })();
    results.set(key, { usages: [], isDynamic: false, missing });
  }
  return results;
}
