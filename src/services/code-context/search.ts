/**
 * Code context search.
 *
 * Reads every file once, collects all places that may refer to a translation key, and then picks
 * the best ones per key. What counts as a usage depends on the whole project, so the decision
 * happens after all files were read.
 */

import { lstat } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import { listFilesRespectingGitIgnore } from '../../utils/git-aware-files';
import { findCommentRanges, isInRanges } from './comments';
import {
  createCatalogMatcher,
  getExtension,
  isGeneratedFile,
  isNoiseFile,
  isSensitiveFile,
  isSourceFile,
  isTestFile,
} from './file-kinds';
import { KeyIndex, type Spellings } from './key-index';
import { collectReferences } from './references';
import type { HelperScopes } from './scopes';
import { SlotStatistics } from './slot-statistics';
import { isKnownSlot, type Slot } from './slots';
import { learnSpellings } from './spellings';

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
  /** Source texts, for projects that use them instead of the keys. */
  sourceTexts?: Map<string, string>;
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
  isAlias: boolean;
  /** Only means the key in a translation call. */
  isLoose: boolean;
  /** The text is long enough, or has spaces like a source text, to be no coincidence. */
  isClear: boolean;
  inComment: boolean;
}

interface DynamicHit extends Omit<Hit, 'strength' | 'scoped' | 'isAlias' | 'isLoose' | 'isClear'> {
  /** Only names the namespace of the keys. */
  isHint: boolean;
  /** Keys whose missing part has dots in it, with that part. They need further proof. */
  unconfirmed: Map<string, string>;
  /** Number of characters of the key that are written in the code. */
  staticLength: number;
  hasNamespace: boolean;
  /** The code contains more of the key than its first segment. */
  isPrecise: boolean;
  needsTrust: boolean;
  /** Matching keys, and whether the file also contains the value that completes the key. */
  matches: Map<string, boolean>;
}

/**
 * Heuristic for generated/minified bundles: useful code context almost always
 * comes from source files, while one-line bundles are noisy and expensive to scan.
 */
const GENERATED_FILE_AVG_LINE_LENGTH_THRESHOLD = 500;
const MAX_FILE_SIZE = 5_000_000;
const READ_CONCURRENCY = 16;

function isIgnoredPath(relativePath: string): boolean {
  return /(?:^|\/)(?:\.curlydots|\.git|node_modules|dist|build)\//.test(relativePath);
}

/** Returns null for files that are binary, generated, unreadable or links, which may leave the repository. */
export async function readSource(path: string): Promise<string | null> {
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > MAX_FILE_SIZE) return null;
    const content = await Bun.file(path).text();
    if (content.includes('\0')) return null;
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
  for (const match of content.matchAll(/(?<=(['"`]))[\w.-]+(?=\1)|(?<![\w-])[\w-]+(?=\??:)/g)) {
    values.add(match[0]);
  }
  return values;
}

async function listFiles(options: SearchOptions): Promise<SourceFile[]> {
  const { searchDir, extensions, translationsDirs = [] } = options;
  const files: SourceFile[] = [];
  const isCatalog = createCatalogMatcher(
    translationsDirs.map((dir) => (isAbsolute(dir) ? relative(searchDir, dir) : dir)),
  );
  const details: Array<Omit<SourceFile, 'path'>> = [];

  const paths = await listFilesRespectingGitIgnore(searchDir, (filePath) => {
    const relativePath = filePath.replaceAll('\\', '/');
    if (
      isIgnoredPath(relativePath) ||
      isSensitiveFile(relativePath) ||
      isGeneratedFile(relativePath) ||
      isCatalog(relativePath)
    ) {
      return false;
    }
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
  // The same order on every machine, so that the same usages win.
  return files.sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1));
}

function rateHit(hit: Hit, statistics: SlotStatistics): number {
  if (hit.scoped) return 100;
  const trust = statistics.getTrust(hit.slot);
  // Names such as `permission.update` end keys as well as they name events.
  if (trust === 'trusted') return !hit.isAlias ? 100 : isKnownSlot(hit.slot) ? 90 : 30;
  if (hit.isLoose) return 0;
  if (hit.strength === 'weak') return 0;
  // A whole sentence between tags is the text itself.
  if (hit.slot.kind === 'text') return hit.strength === 'strong' ? 40 : 0;
  if (hit.slot.kind === 'member' && hit.strength === 'strong') {
    return statistics.isPlausible(hit.slot) ? 40 : 0;
  }
  if (['member', 'placeholder', 'scope'].includes(hit.slot.kind)) return 0;
  if (hit.isAlias) return hit.isClear && trust !== 'rejected' ? 30 : 0;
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

/**
 * `common.${weekday}` fits all keys in `common`, but most of them are used directly. The others are
 * more likely unused than weekdays. The fewer keys are left to the pattern, the more proof it needs.
 */
const SHARE_WITHOUT_PROOF = 0.7;
const SHARE_WITH_VALUE_IN_PROJECT = 0.3;

type RatedHit = { hit: DynamicHit; rating: number };

/** Assigns the places that assemble keys at runtime to the keys they can produce. */
function collectAssembledKeys({
  dynamicHits,
  mentionedKeys,
  statistics,
  projectValues,
}: ScanResult): Map<string, RatedHit[]> {
  const assembled = new Map<string, RatedHit[]>();
  for (const hit of dynamicHits) {
    if (hit.inComment) continue;
    const isTrusted = statistics.getTrust(hit.slot) === 'trusted';
    // Outside of a translation call only a clear key prefix counts: `settings.tabs.${name}`.
    if (!isTrusted && (hit.needsTrust || !hit.hasNamespace)) continue;

    const entry = { hit, rating: hit.isHint ? 0 : (isTrusted ? 1000 : 0) + hit.staticLength };
    const assign = (key: string) => {
      const list = assembled.get(key);
      if (list) list.push(entry);
      else assembled.set(key, [entry]);
    };
    const unmentioned = [...hit.matches.keys()].filter((key) => !mentionedKeys.has(key)).length;
    const share = unmentioned / hit.matches.size;
    for (const [key, isConfirmed] of hit.matches) {
      const hasProof =
        isConfirmed ||
        share >= SHARE_WITHOUT_PROOF ||
        (share >= SHARE_WITH_VALUE_IN_PROJECT && hasValue(key, projectValues));
      if (hasProof) assign(key);
    }
    const isLoose = hit.matches.size === 0 && (isTrusted || hit.isPrecise);
    for (const [key, value] of hit.unconfirmed) {
      // Nothing else fits: class names in `meta.${type}.${property}.name`
      if (projectValues.has(value) || (isLoose && !mentionedKeys.has(key))) {
        assign(key);
      }
    }
  }
  return assembled;
}

function hasValue(key: string, values: Set<string>): boolean {
  return key.split('.').some((segment, position) => position > 0 && values.has(segment));
}

interface ScanResult {
  statistics: SlotStatistics;
  hits: Map<string, Hit[]>;
  /** Keys that the code spells out, also those nobody asked for. */
  mentionedKeys: Set<string>;
  dynamicHits: DynamicHit[];
  usedScopes: Set<string>;
  helpers: HelperScopes;
  /** Strings and names anywhere in the code that can complete a key. */
  projectValues: Set<string>;
}

async function scanFiles(
  files: SourceFile[],
  index: KeyIndex,
  knownKeyCount: number,
  wanted: Set<string>,
  projectHelpers: HelperScopes | undefined,
  onFile: () => void,
): Promise<ScanResult> {
  const statistics = new SlotStatistics(knownKeyCount);
  const hits = new Map<string, Hit[]>();
  const mentionedKeys = new Set<string>();
  const dynamicHits: DynamicHit[] = [];
  const usedScopes = new Set<string>();
  const helpers: HelperScopes = new Map();
  const projectValues = new Set<string>();
  const aliasMentions: Array<{ keys: string[]; slot: Slot }> = [];

  function scanFile(file: SourceFile, content: string): void {
    file.isTest = isTestFile(file.relativePath, content);
    const countsForStatistics = file.isSearched && !file.isTest;
    const comments = findCommentRanges(content, file.extension);
    const found = collectReferences(
      content,
      file.relativePath,
      index,
      (slot, text, isKey) => {
        if (countsForStatistics) statistics.observe(slot, text, isKey);
      },
      comments,
      projectHelpers,
    );
    const { references, dynamic } = found;
    if (countsForStatistics) {
      for (const scope of found.usedScopes) usedScopes.add(scope);
      for (const [name, prefixes] of found.helpers) {
        helpers.set(name, new Set([...(helpers.get(name) ?? []), ...prefixes]));
      }
    }
    if (references.length === 0 && dynamic.length === 0) {
      if (countsForStatistics) addValues(content);
      return;
    }

    const getLine = createLineLookup(content);
    const describe = (offset: number) => ({
      file,
      line: getLine(offset),
      inComment: isInRanges(comments, offset),
    });
    for (const reference of references) {
      const { keys, offset, slot, strength, scoped, isAlias = false } = reference;
      if (countsForStatistics) {
        if (isAlias) aliasMentions.push({ keys, slot });
        else for (const key of keys) mentionedKeys.add(key);
      }
      const wantedKeys = keys.filter((key) => wanted.has(key));
      if (wantedKeys.length === 0) continue;
      const isLoose = reference.isLoose === true;
      const isClear =
        !isLoose && (strength === 'strong' || (strength === 'medium' && reference.isText === true));
      const hit: Hit = { ...describe(offset), slot, strength, scoped, isAlias, isLoose, isClear };
      for (const key of wantedKeys) {
        const list = hits.get(key);
        if (list) list.push(hit);
        else hits.set(key, [hit]);
      }
    }
    if (!countsForStatistics) return;
    let values: Set<string> | undefined;
    for (const { parts, offset, slot, ...details } of dynamic) {
      const { needsTrust = false, isDeep = false, isHint = false } = details;
      values ??= collectValues(content);
      const confirmed = new Map<string, boolean>();
      for (const [key, value] of index.resolvePattern(parts, isDeep)) {
        confirmed.set(key, isDeep || values.has(value));
      }
      // The value itself can contain dots: `errors.${code}` with `'usage.invalid'`.
      const unconfirmed = new Map<string, string>();
      if (!isDeep) {
        for (const [key, value] of index.resolvePattern(parts, true)) {
          if (confirmed.has(key)) continue;
          if (values.has(value)) confirmed.set(key, true);
          else unconfirmed.set(key, value);
        }
      }
      if (confirmed.size === 0 && unconfirmed.size === 0) continue;
      dynamicHits.push({
        ...describe(offset),
        slot,
        needsTrust,
        isHint,
        staticLength: parts.join('').length,
        hasNamespace: /^[\w$-]{2,}\./.test(parts[0] ?? ''),
        isPrecise: parts.length > 2 || /\..*\./.test(parts[0] ?? '') || /\w/.test(parts[1] ?? ''),
        matches: confirmed,
        unconfirmed,
      });
    }
    addValues(content, values);
  }

  function addValues(content: string, values = collectValues(content)): void {
    for (const value of values) {
      if (index.isKeyPart(value)) projectValues.add(value);
    }
  }

  for (let start = 0; start < files.length; start += READ_CONCURRENCY) {
    const batch = files.slice(start, start + READ_CONCURRENCY);
    const contents = await Promise.all(batch.map(({ path }) => readSource(path)));
    batch.forEach((file, position) => {
      const content = contents[position];
      if (typeof content === 'string') scanFile(file, content);
      onFile();
    });
  }
  for (const { keys, slot } of aliasMentions) {
    if (statistics.getTrust(slot) !== 'trusted') continue;
    for (const key of keys) mentionedKeys.add(key);
  }
  return { statistics, hits, mentionedKeys, dynamicHits, usedScopes, helpers, projectValues };
}

export async function searchCodeContext(
  options: SearchOptions,
): Promise<Map<string, KeySearchResult>> {
  const knownKeys = new Set([...(options.knownKeys ?? []), ...options.keys]);
  const wanted = new Set(options.keys);
  const files = await listFiles(options);

  // The first pass learns how the project writes its keys. Only then the second one knows what
  // to look for. Projects that write keys like the catalog need no second pass.
  let completed = 0;
  const onFile = () => {
    completed++;
    options.onFile?.(Math.floor(completed / 2), files.length);
  };
  const scan = (spellings: Spellings | undefined, helpers?: HelperScopes) =>
    scanFiles(files, new KeyIndex(knownKeys, spellings), knownKeys.size, wanted, helpers, onFile);
  let result = await scan(undefined);
  const spellings = learnSpellings(
    new Map([...knownKeys].map((key) => [key, options.sourceTexts?.get(key)])),
    result.statistics,
    result.usedScopes,
    result.mentionedKeys,
  );
  if (spellings.omittedPrefixes.length > 0 || spellings.texts || result.helpers.size > 0) {
    result = await scan(spellings, result.helpers);
  }
  const { statistics, hits } = result;
  options.onFile?.(files.length, files.length);

  const assembled = collectAssembledKeys(result);
  const results = new Map<string, KeySearchResult>();
  for (const key of wanted) {
    const keyHits = hits.get(key) ?? [];
    const rated = keyHits
      .map((hit) => ({ hit, rating: rateHit(hit, statistics) }))
      .filter(({ rating }) => rating > 0);
    const usable = rated.filter(
      ({ hit }) => hit.file.isSearched && !hit.file.isTest && !hit.inComment,
    );
    const assembledHits = assembled.get(key) ?? [];
    // A similar text somewhere says less than code that builds exactly this key.
    const isCertain = usable.some(({ hit }) => !hit.isAlias || hit.isClear);
    const best = Math.max(0, ...usable.map(({ rating }) => rating));
    const preferAssembled = assembledHits.some(
      ({ hit }) => !hit.isHint && (!isCertain || (best <= 30 && hit.staticLength > key.length / 2)),
    );
    if (usable.length > 0 && !preferAssembled) {
      results.set(key, { usages: rankUsages(usable), isDynamic: false });
      continue;
    }
    if (assembledHits.length > 0) {
      results.set(key, {
        usages: rankUsages(assembledHits.filter(({ hit }) => usable.length === 0 || !hit.isHint)),
        isDynamic: true,
      });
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
