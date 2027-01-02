/**
 * Learns how a project writes its keys.
 *
 * The code often leaves out the start of a key: a wrapper in the catalog (`translation.menu.open`),
 * the file name (`settings.title` in `settings.json`) or the namespace that a helper adds. Some
 * projects even write the source text instead of the key. Texts in translation calls that match no
 * key tell which of these a project does.
 */

import { getKeyStrength, type Spellings } from './key-index';
import type { SlotStatistics } from './slot-statistics';

const MAX_PREFIX_SEGMENTS = 4;
/** Texts such as `title` end keys in many namespaces and prove nothing. */
const MAX_PREFIXES_PER_TEXT = 3;
const MIN_TEXTS_PER_PREFIX = 3;
/** Share of fitting texts from which a position without a known name counts. */
const MIN_SHARE_OF_UNKNOWN_SLOT = 0.5;
/** Share of spelled out keys up to which the code may contain the source texts instead. */
const MAX_KEY_SHARE_WITH_TEXTS = 0.3;
const PLURAL_SUFFIX = /[_.](?:zero|one|two|few|many|other)$/;

/** Text after the start of the key -> possible starts. */
function collectEndings(keys: Iterable<string>): Map<string, Set<string>> {
  const endings = new Map<string, Set<string>>();
  for (const key of keys) {
    let dot = key.indexOf('.');
    for (let segment = 0; dot > 0 && segment < MAX_PREFIX_SEGMENTS; segment++) {
      const rest = key.slice(dot + 1);
      const prefix = key.slice(0, dot);
      for (const ending of new Set([rest, rest.replace(PLURAL_SUFFIX, '')])) {
        const prefixes = endings.get(ending);
        if (prefixes) prefixes.add(prefix);
        else endings.set(ending, new Set([prefix]));
      }
      dot = key.indexOf('.', dot + 1);
    }
  }
  return endings;
}

function collectFittingTexts(
  statistics: SlotStatistics,
  fits: (text: string) => boolean,
): Set<string> {
  const fitting = new Set<string>();
  for (const { isKnownSlot, unknown } of statistics.getUnknownTexts()) {
    const texts = unknown.filter(fits);
    if (
      isKnownSlot ||
      (texts.length >= 5 && texts.length >= unknown.length * MIN_SHARE_OF_UNKNOWN_SLOT)
    ) {
      for (const text of texts) fitting.add(text);
    }
  }
  return fitting;
}

/**
 * @param keys - All keys of the project, with their source text when it is known
 * @param usedScopes - Namespaces that the code binds to a translation function
 * @param mentionedKeys - Keys that the code spells out
 */
export function learnSpellings(
  keys: Map<string, string | undefined>,
  statistics: SlotStatistics,
  usedScopes: Set<string>,
  mentionedKeys: Set<string>,
): Spellings {
  const endings = collectEndings(keys.keys());
  const evidence = new Map<string, number>();
  for (const text of collectFittingTexts(statistics, (candidate) => endings.has(candidate))) {
    const prefixes = endings.get(text);
    if (!prefixes || prefixes.size > MAX_PREFIXES_PER_TEXT) continue;
    const weight = getKeyStrength(text) === 'weak' ? 0.5 : 1;
    for (const prefix of prefixes) evidence.set(prefix, (evidence.get(prefix) ?? 0) + weight);
  }
  const omittedPrefixes = new Set(usedScopes);
  for (const [prefix, count] of evidence) {
    if (count >= MIN_TEXTS_PER_PREFIX) omittedPrefixes.add(prefix);
  }

  // Code that contains the keys repeats some of the texts as well, as default texts.
  const texts =
    mentionedKeys.size < keys.size * MAX_KEY_SHARE_WITH_TEXTS
      ? learnSourceTexts(keys, statistics)
      : undefined;
  return { omittedPrefixes: [...omittedPrefixes].sort(), ...(texts ? { texts } : {}) };
}

/** Source texts -> keys, if the translation calls contain the texts. */
function learnSourceTexts(
  keys: Map<string, string | undefined>,
  statistics: SlotStatistics,
): Map<string, string> | undefined {
  const sources = new Map<string, string>();
  const known = new Set<string>();
  for (const [key, text] of keys) {
    if (!text || text === key || keys.has(text)) continue;
    sources.set(key, text);
    if (getKeyStrength(text) !== 'weak') known.add(text);
  }
  const used = collectFittingTexts(statistics, (text) => known.has(text));
  return used.size >= 20 && used.size >= known.size * 0.1 ? sources : undefined;
}
