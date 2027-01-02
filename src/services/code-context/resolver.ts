/** Resolves texts whose meaning depends on the file they are in. */

import type { KeyIndex } from './key-index';

export interface KeyResolver {
  /** Keys for a text that is no key itself. */
  resolveAlias(text: string): string[];
  resolveMemberAlias(path: string): string[];
  /** Keys for a text between tags. */
  resolveText(text: string): { keys: string[]; isAlias: boolean };
  /** Namespaces named behind the key: `t('title', { ns: 'settings' })`. */
  findNamespaceOption(offset: number): string[];
}

/** More keys with the same spelling say nothing about the one that is meant. */
const MAX_ALIAS_KEYS = 3;

function normalize(text: string): string {
  return text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
}

export function createKeyResolver(
  content: string,
  relativePath: string,
  index: KeyIndex,
): KeyResolver {
  let mentioned: Set<string> | undefined;

  /** Names in the strings and the path of the file, which tell similar keys apart. */
  const isMentioned = (name: string): boolean => {
    if (!mentioned) {
      mentioned = new Set();
      for (const match of content.matchAll(/(['"`])([\w$./:-]{2,80})\1/g)) {
        mentioned.add(normalize(match[2] ?? ''));
      }
      for (const part of relativePath.replace(/\.[^/]*$/, '').split('/')) {
        mentioned.add(normalize(part));
        for (const word of part.split(/[^A-Za-z\d]+/)) mentioned.add(word.toLowerCase());
      }
    }
    return mentioned.has(normalize(name));
  };

  const narrow = (keys: string[], text: string): string[] => {
    if (keys.length <= 1) return keys;
    const inMentionedNamespace = keys.filter((key) => {
      const prefix = key.slice(0, Math.max(0, key.lastIndexOf(text) - 1));
      return prefix !== '' && (isMentioned(prefix) || isMentioned(prefix.split('.').at(-1) ?? ''));
    });
    const candidates = inMentionedNamespace.length > 0 ? inMentionedNamespace : keys;
    const isPluralGroup =
      new Set(candidates.map((key) => key.replace(/[_.](?:zero|one|two|few|many|other)$/, '')))
        .size === 1;
    return isPluralGroup || candidates.length <= MAX_ALIAS_KEYS ? candidates : [];
  };

  const resolveAlias = (text: string): string[] => narrow(index.resolveAlias(text), text);

  return {
    resolveAlias,
    resolveMemberAlias: (path) => narrow(index.resolveMemberAlias(path), path),
    resolveText(text) {
      // `<scope>user:read</scope>` is no key.
      const exact = index.isPlainSpelling(text) ? index.resolve(text) : [];
      if (exact.length > 0) return { keys: exact, isAlias: false };
      const shaped = /[{<]/.test(text) ? index.resolveShape(text) : [];
      if (shaped.length > 0) return { keys: shaped, isAlias: false };
      const keys = resolveAlias(text);
      return { keys, isAlias: keys.length > 0 };
    },
    findNamespaceOption(offset) {
      const option =
        /^[^;]{0,12}?,\s*\{[^{}]{0,200}?\b(?:ns|namespace|scope)\s*:\s*(['"`])([\w$./:-]+)\1/.exec(
          content.slice(offset + 1, offset + 260),
        )?.[2];
      return option ? index.findNamespaces(option) : [];
    },
  };
}
