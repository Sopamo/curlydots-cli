/**
 * Lookup structure for translation keys.
 *
 * Code rarely spells a key exactly like the catalog does: separators differ (`a|b`, `ns:a.b`),
 * plural forms share one base key, and generated accessors use another casing. The index resolves
 * those spellings to the catalog keys.
 */

/** How sure we can be that a bare string equal to the key really means the key. */
export type KeyStrength = 'strong' | 'medium' | 'weak';

const PLURAL_SUFFIX =
  /(?:_ordinal)?[_.](?:zero|one|two|few|many|other)$|[_.]plural$|\._$|\.(?:0|[1-9]\d?)$/;

/** `%some.key` in Eclipse, `@string/some_key` in Android and `%LANG:SomeKey%` in templates. */
const MARKED_KEY = /^(?:%|@string\/)(?:[A-Z]+:)?([\w$.-]+?)%?$/;

/** Splits a key into words, also at camelCase borders. */
function countWords(key: string): number {
  return key
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0).length;
}

export function getKeyStrength(key: string): KeyStrength {
  const words = countWords(key);
  if (words <= 1) return 'weak';
  if (/^[\w$-]+(?:[.:|/][\w$-]+)+$/.test(key)) return 'strong';
  return words >= 3 ? 'strong' : 'medium';
}

function normalizeMember(path: string): string {
  return path.replace(/[_-]/g, '').toLowerCase();
}

/** Letters and digits only: `document.errorBlock`, `document_errorBlock`, `documentErrorBlock`. */
function flatten(text: string): string {
  return text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
}

/** `Hi {name}, <b>go</b>` and `Hi {0}, <0>go</0>` have the same shape. */
export function getTextShape(text: string): string {
  return text
    .replace(/\{\s*(['"`])\s*\1\s*\}/g, ' ')
    .replace(/<\/?[\w.]+(?:\s[^<>]*)?\/?>/g, '<>')
    .replace(/\{(?:[^{}]|\{[^{}]*\})*\}/g, '{}')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Texts of an ICU message: `{n, plural, one {# file} other {# files}}`. */
function getMessageVariants(key: string): string[] {
  if (!/^\{\s*\w+\s*,\s*(?:plural|select|selectordinal)\s*,/.test(key)) return [];
  return [...key.matchAll(/(?:=\d+|\w+)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)]
    .map((match) => match[1] ?? '')
    .filter((text) => getKeyStrength(text) !== 'weak');
}

/** Parameters in the key itself (slang): `greet(rich).title` is `greet.title` in the code. */
function withoutModifiers(key: string): string {
  return /^[\w$]+(?:\([\w\s,=]*\))?(?:\.|$)/.test(key) ? key.replace(/\([\w\s,=]*\)/g, '') : key;
}

/** How the code of a project writes keys differently from its catalogs, learned from the code. */
export interface Spellings {
  /** Starts of keys that the code leaves out: `translation` for `translation.menu.open`. */
  omittedPrefixes: string[];
  /** Source texts, when the code contains the texts instead of the keys. */
  texts?: Map<string, string>;
}

function addTo(map: Map<string, string[]>, form: string, key: string): void {
  const existing = map.get(form);
  if (existing) {
    if (!existing.includes(key)) existing.push(key);
  } else {
    map.set(form, [key]);
  }
}

export class KeyIndex {
  private readonly keys: Set<string>;
  /** Plural or array base -> its keys. */
  private readonly groups = new Map<string, string[]>();
  private readonly members = new Map<string, string[]>();
  private readonly namespaces = new Set<string>();
  private readonly sorted: string[];
  private readonly flat = new Map<string, string[]>();
  private readonly shapes = new Map<string, string[]>();
  private readonly namespacesByName = new Map<string, string[]>();
  /** Other spellings -> keys. */
  private readonly aliases = new Map<string, string[]>();
  private readonly memberAliases = new Map<string, string[]>();
  private readonly omittedPrefixes: string[];
  private keyParts?: Set<string>;

  constructor(keys: Iterable<string>, spellings: Spellings = { omittedPrefixes: [] }) {
    this.keys = new Set(keys);
    this.sorted = [...this.keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    for (const key of this.sorted) {
      const base = key.replace(PLURAL_SUFFIX, '');
      if (base !== key && base !== '') {
        addTo(this.groups, base, key);
        addTo(this.members, normalizeMember(base), key);
      }
      if (/^[\w$.-]+$/.test(key)) {
        addTo(this.members, normalizeMember(key), key);
        if (key.includes('.')) addTo(this.flat, flatten(base), key);
      }
      const plain = withoutModifiers(key);
      if (plain !== key) {
        addTo(this.groups, plain, key);
        addTo(this.groups, plain.replace(PLURAL_SUFFIX, ''), key);
        for (let dot = plain.indexOf('.'); dot > 0; dot = plain.indexOf('.', dot + 1)) {
          this.namespaces.add(plain.slice(0, dot));
        }
      }
      if (/[{<]/.test(key)) addTo(this.shapes, getTextShape(key), key);
      for (const text of getMessageVariants(key)) addTo(this.aliases, text, key);
      for (let dot = key.indexOf('.'); dot > 0; dot = key.indexOf('.', dot + 1)) {
        this.namespaces.add(key.slice(0, dot));
      }
    }
    for (const namespace of this.namespaces) {
      addTo(this.namespacesByName, flatten(namespace), namespace);
    }

    this.omittedPrefixes = spellings.omittedPrefixes;
    for (const prefix of spellings.omittedPrefixes) {
      for (const key of this.withPrefix(`${prefix}.`)) {
        const rest = key.slice(prefix.length + 1);
        for (const form of new Set([rest, rest.replace(PLURAL_SUFFIX, '')])) {
          if (form === '' || this.keys.has(form)) continue;
          addTo(this.aliases, form, key);
          if (/^[\w$.-]+$/.test(form)) addTo(this.memberAliases, normalizeMember(form), key);
          if (/[{<]/.test(form)) addTo(this.shapes, getTextShape(form), key);
        }
      }
    }
    for (const [key, text] of spellings.texts ?? []) {
      addTo(this.aliases, text, key);
      if (/[{<]/.test(text)) addTo(this.shapes, getTextShape(text), key);
    }
  }

  /** Names of namespaces differ in case and separators: `fileScan` for `file-scan`. */
  findNamespaces(text: string): string[] {
    if (this.namespaces.has(text)) return [text];
    return this.namespacesByName.get(flatten(text)) ?? [];
  }

  /** The text can be the part of a key that the code adds at runtime. */
  isKeyPart(text: string): boolean {
    if (!this.keyParts) {
      this.keyParts = new Set();
      for (const key of this.sorted) {
        for (const segment of key.split('.')) this.keyParts.add(segment);
        for (let dot = key.indexOf('.'); dot > 0; dot = key.indexOf('.', dot + 1)) {
          this.keyParts.add(key.slice(dot + 1));
        }
      }
    }
    return this.keyParts.has(text);
  }

  /** All entries are numbered: `steps.0`, `steps.1`. */
  isList(namespace: string): boolean {
    const keys = this.withPrefix(`${namespace}.`);
    return (
      keys.length > 0 && keys.every((key) => /^\d+(?:\.|$)/.test(key.slice(namespace.length + 1)))
    );
  }

  /**
   * Resolves a text that is no key itself: without the start of the key, or the source text.
   * Several keys can share such a spelling.
   */
  resolveAlias(text: string): string[] {
    const alias = this.aliases.get(text);
    if (alias) return alias;
    const marked = MARKED_KEY.exec(text)?.[1];
    return marked ? (this.aliases.get(marked) ?? []) : [];
  }

  /** Plugins put their own name in front: `content-manager.restore.success.message` */
  resolvePluginKey(text: string): string[] {
    const rest = /^[\w-]+\.([\w-]+\.[\w.-]+)$/.exec(text)?.[1];
    return rest ? this.lookup(rest) : [];
  }

  resolveMemberAlias(path: string): string[] {
    return this.memberAliases.get(normalizeMember(path)) ?? [];
  }

  /** Resolves a text with values or tags in it, whatever their names are. */
  resolveShape(text: string): string[] {
    const shape = getTextShape(text);
    return /\p{L}{2}/u.test(shape.replace(/<>|\{\}/g, '')) ? (this.shapes.get(shape) ?? []) : [];
  }

  /** The text is a key of the catalog, letter by letter. */
  has(text: string): boolean {
    return this.keys.has(text);
  }

  isNamespace(text: string): boolean {
    return this.namespaces.has(text);
  }

  private lookup(text: string): string[] {
    const grouped = this.groups.get(text);
    if (this.keys.has(text)) return grouped ? [text, ...grouped] : [text];
    return grouped ?? [];
  }

  /**
   * Resolves a string literal to the catalog keys it refers to.
   * @param isExact - Only the notation of the catalog, not `ns:key`, `a|b` or plural forms
   */
  resolve(text: string, isExact = false): string[] {
    if (isExact) {
      return [text, MARKED_KEY.exec(text)?.[1] ?? ''].filter((key) => this.keys.has(key));
    }
    const direct = this.lookup(text);
    if (direct.length > 0) return direct;
    if (text === '') return direct;

    // Key separators other than the dot: `a|b|c`, `ns:a.b`, `ns::a.b`.
    if (/[|:]/.test(text) && !/^[a-z]+:\/\//i.test(text)) {
      const dotted = this.lookup(text.replace(/::|[|:]/g, '.'));
      if (dotted.length > 0) return dotted;
      // Catalogs imported from one file do not contain the namespace of that file.
      const withoutNamespace = /^[\w$-]+(?:::|[|:])(.+)$/s.exec(text)?.[1];
      if (withoutNamespace) return this.lookup(withoutNamespace);
    }
    return this.resolveMarked(text);
  }

  private resolveMarked(text: string): string[] {
    const marked = MARKED_KEY.exec(text)?.[1];
    return marked ? this.lookup(marked) : [];
  }

  /** The text is the key itself, its plural base or a marked key. */
  isPlainSpelling(text: string): boolean {
    return this.lookup(text).length > 0 || this.resolveMarked(text).length > 0;
  }

  /** Resolves `a.someKey` from generated accessors, ignoring case and word separators. */
  resolveMember(path: string): string[] {
    const exact = this.lookup(path);
    if (exact.length > 0) return exact;
    const normalized = this.members.get(normalizeMember(path)) ?? [];
    // Two different keys with the same normalized form cannot be told apart.
    const isOneKey = (keys: string[]) =>
      new Set(keys.map((key) => key.replace(PLURAL_SUFFIX, ''))).size === 1;
    if (isOneKey(normalized)) return normalized;
    // Generated names with one separator for everything: `LocaleKeys.grid_settings_title`.
    if (normalized.length > 0 || path.includes('.') || !path.includes('_')) return [];
    const flat = this.flat.get(flatten(path)) ?? [];
    return isOneKey(flat) ? flat : [];
  }

  /** All keys that start with the prefix. */
  withPrefix(prefix: string): string[] {
    let low = 0;
    let high = this.sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.sorted[middle] ?? '') < prefix) low = middle + 1;
      else high = middle;
    }
    const matches: string[] = [];
    for (let i = low; i < this.sorted.length; i++) {
      const key = this.sorted[i];
      if (key === undefined || !key.startsWith(prefix)) break;
      matches.push(key);
    }
    return matches;
  }

  matchesPattern(parts: string[]): boolean {
    return this.resolvePattern(parts).size > 0 || this.resolvePattern(parts, true).size > 0;
  }

  /**
   * Resolves a key that is assembled at runtime, given its static parts:
   * `errors.${code}.title` -> ['errors.', '.title'].
   * @returns The matching keys with the value that fills the gap
   */
  resolvePattern(parts: string[], isDeep = false): Map<string, string> {
    const [first = ''] = parts;
    const prefixes = [first];
    if (/[|:]/.test(first)) {
      prefixes.push(first.replace(/::|[|:]/g, '.'));
      const withoutNamespace = /^[\w$-]+(?:::|[|:])(.+)$/s.exec(first)?.[1];
      if (withoutNamespace) prefixes.push(withoutNamespace);
    }
    if (this.omittedPrefixes.length > 0 && isSpecificPrefix(first)) {
      prefixes.push(...this.omittedPrefixes.map((prefix) => `${prefix}.${first}`));
    }
    for (const prefix of prefixes) {
      if (!isSpecificPrefix(prefix)) continue;
      const candidates = this.withPrefix(prefix);
      if (candidates.length === 0) continue;
      const rest = parts
        .slice(1)
        .map((part) => part.replace(/[|:]/g, '.'))
        // Two values in a row are one gap.
        .filter((part, position, all) => part !== '' || position === all.length - 1);
      const needsBoundary = /[a-z\d]$/.test(prefix);
      const matches = new Map<string, string>();
      for (const key of candidates) {
        const dynamic = key.slice(prefix.length);
        // `event` + type is `eventMoving`, but not `events`.
        if (needsBoundary && /^[a-z]/.test(dynamic)) continue;
        const value =
          matchGaps(dynamic, rest, isDeep) ??
          matchGaps(dynamic.replace(PLURAL_SUFFIX, ''), rest, isDeep);
        if (value !== undefined) matches.set(key, value);
      }
      if (matches.size > 0) return matches;
    }
    return new Map();
  }
}

/**
 * Matches a text that starts with a gap against the static parts behind the gaps.
 * Going backwards makes the first gap as long as possible and needs no second try.
 * @param isDeep - Gaps can contain dots
 * @returns The text in the first gap
 */
function matchGaps(text: string, parts: string[], isDeep: boolean): string | undefined {
  if (parts.length === 0) return text === '' ? '' : undefined;
  let end = text.length;
  for (let position = parts.length - 1; position >= 0; position--) {
    const part = parts[position] ?? '';
    const isLast = position === parts.length - 1;
    const start = isLast ? end - part.length : text.lastIndexOf(part, end - 1 - part.length);
    // Every gap has at least one character.
    if (start < 1 || (isLast && !text.endsWith(part))) return undefined;
    if (!isLast && !isDeep && text.slice(start + part.length, end).includes('.')) return undefined;
    end = start;
  }
  const value = text.slice(0, end);
  return value === '' || (!isDeep && value.includes('.')) ? undefined : value;
}

/** A prefix like `a` or `x-` would match unrelated keys, `errors.` or `sort_by_` would not. */
function isSpecificPrefix(prefix: string): boolean {
  return /[\w$-]{3,}$/.test(prefix.replace(/[._-]$/, '')) && /[._-]$|[a-z\d]$/.test(prefix);
}
