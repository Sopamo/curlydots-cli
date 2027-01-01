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
  /(?:_ordinal)?[_.](?:zero|one|two|few|many|other)$|[_.]plural$|\.(?:0|[1-9]\d?)$/;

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

  constructor(keys: Iterable<string>) {
    this.keys = new Set(keys);
    this.sorted = [...this.keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    for (const key of this.sorted) {
      const base = key.replace(PLURAL_SUFFIX, '');
      if (base !== key && base !== '') {
        addTo(this.groups, base, key);
        addTo(this.members, normalizeMember(base), key);
      }
      if (/^[\w$.-]+$/.test(key)) addTo(this.members, normalizeMember(key), key);
      for (let dot = key.indexOf('.'); dot > 0; dot = key.indexOf('.', dot + 1)) {
        this.namespaces.add(key.slice(0, dot));
      }
    }
  }

  isNamespace(text: string): boolean {
    return this.namespaces.has(text);
  }

  private lookup(text: string): string[] {
    const grouped = this.groups.get(text);
    if (this.keys.has(text)) return grouped ? [text, ...grouped] : [text];
    return grouped ?? [];
  }

  /** Resolves a string literal to the catalog keys it refers to. */
  resolve(text: string): string[] {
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
    return direct;
  }

  /** Resolves `a.someKey` from generated accessors, ignoring case and word separators. */
  resolveMember(path: string): string[] {
    const exact = this.lookup(path);
    if (exact.length > 0) return exact;
    const normalized = this.members.get(normalizeMember(path)) ?? [];
    // Two different keys with the same normalized form cannot be told apart.
    const bases = new Set(normalized.map((key) => key.replace(PLURAL_SUFFIX, '')));
    return bases.size === 1 ? normalized : [];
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

  /**
   * Resolves a key that is assembled at runtime, given its static parts:
   * `errors.${code}.title` -> ['errors.', '.title'].
   * @returns The matching keys with the value that fills the gap
   */
  resolvePattern(parts: string[]): Map<string, string> {
    const [first = ''] = parts;
    const prefixes = [first];
    if (/[|:]/.test(first)) {
      prefixes.push(first.replace(/::|[|:]/g, '.'));
      const withoutNamespace = /^[\w$-]+(?:::|[|:])(.+)$/s.exec(first)?.[1];
      if (withoutNamespace) prefixes.push(withoutNamespace);
    }
    for (const prefix of prefixes) {
      if (!isSpecificPrefix(prefix)) continue;
      const candidates = this.withPrefix(prefix);
      if (candidates.length === 0) continue;
      const rest = parts
        .slice(1)
        .map((part) => part.replace(/[|:]/g, '.').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const pattern = new RegExp(`^${['', ...rest].join('([^.]+)')}$`);
      const needsBoundary = /[a-z\d]$/.test(prefix);
      const matches = new Map<string, string>();
      for (const key of candidates) {
        const dynamic = key.slice(prefix.length);
        // `event` + type is `eventMoving`, but not `events`.
        if (needsBoundary && /^[a-z]/.test(dynamic)) continue;
        const match = pattern.exec(dynamic) ?? pattern.exec(dynamic.replace(PLURAL_SUFFIX, ''));
        if (match) matches.set(key, match[1] ?? '');
      }
      if (matches.size > 0) return matches;
    }
    return new Map();
  }
}

/** A prefix like `a` or `x-` would match unrelated keys, `errors.` or `sort_by_` would not. */
function isSpecificPrefix(prefix: string): boolean {
  return /[\w$-]{3,}$/.test(prefix.replace(/[._-]$/, '')) && /[._-]$|[a-z\d]$/.test(prefix);
}
