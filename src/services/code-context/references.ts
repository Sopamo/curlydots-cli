/** Collects every place in a file that may refer to a translation key. */

import { getKeyStrength, type KeyIndex, type KeyStrength } from './key-index';
import { describeOuterCall, describeSlot, type Slot } from './slots';

export interface Reference {
  keys: string[];
  offset: number;
  slot: Slot;
  strength: KeyStrength;
  /** The prefix came from the code around it, which confirms the key. */
  scoped: boolean;
}

export interface DynamicReference {
  /** Static parts of a key assembled at runtime. */
  parts: string[];
  offset: number;
  slot: Slot;
  /** Only counts inside of a translation call. */
  needsTrust?: boolean;
}

export interface FileReferences {
  references: Reference[];
  dynamic: DynamicReference[];
}

/** Counts which share of the strings in a position are translation keys. */
export type SlotObserver = (slot: Slot, text: string, isKey: boolean) => void;

const MAX_LITERAL_LENGTH = 1000;
const MARKUP =
  /\.(?:html?|xhtml|vue|svelte|astro|[jt]sx|php|ejs|hbs|handlebars|njk|twig|liquid|erb)$/i;
const SCRIPT = /\.(?:[cm]?[jt]sx?|dart|py|go|rs|java|kt|swift|cs|rb)$/i;

interface Scope {
  offset: number;
  prefixes: string[];
}

const SCOPE_FACTORY = /trans|i18n|intl|locale|lang|scoped|fixedt|^t$|^get[A-Z]?t$/i;
const SCOPE_DECLARATION =
  /(\{[^{}]{1,200}\}|\[[^[\]]{1,80}\]|[\w$]+)\s*=\s*(?:await\s+)?([\w$.]+)\s*(?:<[^<>()]*>)?\(([^()]{1,300})\)/g;

/**
 * Finds translation functions bound to a key prefix:
 * `const t = useTranslations('members')`, `const { t } = useTranslation('ns', { keyPrefix: 'a' })`.
 */
function findScopes(content: string, index: KeyIndex): Map<string, Scope[]> {
  const scopes = new Map<string, Scope[]>();
  for (const match of content.matchAll(SCOPE_DECLARATION)) {
    const [, target = '', factory = '', args = ''] = match;
    if (!SCOPE_FACTORY.test(factory.split('.').at(-1) ?? '')) continue;

    const literals = [...args.matchAll(/(['"`])([\w$.:|/-]+)\1/g)].map((m) =>
      (m[2] ?? '').replace(/::|[|:]/g, '.'),
    );
    const candidates = literals.length > 1 ? [literals.join('.'), ...literals] : literals;
    const prefixes = candidates.filter((candidate) => index.isNamespace(candidate));
    const names = /^[{[]/.test(target)
      ? target
          .slice(1, -1)
          .split(',')
          .map((part) => part.split(':').at(-1)?.split('=')[0]?.trim() ?? '')
      : [target];
    for (const name of names) {
      if (!/^[\w$]+$/.test(name)) continue;
      const list = scopes.get(name) ?? [];
      // Also keep declarations without prefix: they end the previous scope.
      list.push({ offset: match.index, prefixes });
      scopes.set(name, list);
    }
  }
  return scopes;
}

function findPrefixes(scopes: Map<string, Scope[]>, name: string, offset: number): string[] {
  let result: string[] = [];
  for (const scope of scopes.get(name) ?? []) {
    if (scope.offset > offset) break;
    result = scope.prefixes;
  }
  return result;
}

function findConstant(content: string, name: string): string | undefined {
  return new RegExp(`\\b(?:const|final|static)\\s+${name}\\s*=\\s*(['"\`])([\\w.:|-]+)\\1`).exec(
    content,
  )?.[2];
}

function unescapeLiteral(text: string): string {
  let result = text;
  if (result.includes('\\')) {
    result = result.replace(/\\(.)/gs, (_, character: string) =>
      character === 'n' ? '\n' : character === 't' ? '\t' : character,
    );
  }
  if (result.includes('&')) {
    result = result
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&');
  }
  return result;
}

/** End of the literal that starts at `open`, or -1. */
function findClosingQuote(content: string, open: number): number {
  const quote = content[open];
  const limit = Math.min(content.length, open + MAX_LITERAL_LENGTH);
  let depth = 0;
  for (let i = open + 1; i < limit; i++) {
    const character = content[i];
    if (character === '\\') {
      // `\"key\"` inside of another string
      if (content[i + 1] === quote && content[open - 1] === '\\') return i;
      i++;
    } else if (quote === '`' && character === '$' && content[i + 1] === '{') {
      depth++;
      i++;
    } else if (depth > 0) {
      if (character === '{') depth++;
      else if (character === '}') depth--;
    } else if (character === quote) return i;
    else if (character === '\n' && quote !== '`') return -1;
  }
  return -1;
}

/** Splits `a.${b}.c` into its static parts; null when nothing is interpolated. */
function splitInterpolation(text: string, prefixCharacter: string): string[] | null {
  const pattern = /\$\{(?:[^{}]|\{[^{}]*\})*\}|#\{[^{}]*\}|\{\$[^{}]*\}|\$[A-Za-z_]\w*/g;
  const parts = text.split(pattern);
  if (parts.length > 1) return parts;
  if (/[fF]/.test(prefixCharacter) && /\{[^{}]+\}/.test(text)) return text.split(/\{[^{}]+\}/);
  return null;
}

export function collectReferences(
  content: string,
  relativePath: string,
  index: KeyIndex,
  observe: SlotObserver,
): FileReferences {
  const references: Reference[] = [];
  const dynamic: DynamicReference[] = [];
  const scopes = findScopes(content, index);

  const add = (keys: string[], text: string, offset: number, slot: Slot, scoped = false): void => {
    references.push({ keys, offset, slot, strength: getKeyStrength(text), scoped });
  };

  const closingQuotes = new Set<number>();
  for (const match of content.matchAll(/['"`]/g)) {
    const open = match.index;
    if (closingQuotes.has(open)) continue;
    const quote = match[0];
    const previous = content[open - 1] ?? '';
    // An apostrophe inside of a word, or the end of another string.
    if (
      /[\w)\]]/.test(previous) &&
      !/(?:^|[^\w$])(?:[fFrRbB]{1,2})$/.test(content.slice(Math.max(0, open - 3), open))
    ) {
      continue;
    }
    const close = findClosingQuote(content, open);
    if (close <= open + 1) continue;

    const raw = content.slice(open + 1, close);
    const interpolated =
      quote === "'" && SCRIPT.test(relativePath) && !/\.(?:dart|py)$/.test(relativePath)
        ? null
        : splitInterpolation(raw, previous);
    if (interpolated) {
      // `${SECTION}.title` with `const SECTION = 'settings.about'` in the same file
      const constant = interpolated[0] === '' ? /^\$\{(\w+)\}/.exec(raw)?.[1] : undefined;
      const value = constant ? findConstant(content, constant) : undefined;
      if (value !== undefined) {
        interpolated.splice(0, 2, `${value}${interpolated[1] ?? ''}`);
        const slot = describeSlot(content, open, close);
        const keys = interpolated.length === 1 ? index.resolve(interpolated[0] ?? '') : [];
        if (keys.length > 0 && !slot.excluded) {
          add(keys, interpolated[0] ?? '', open, slot);
          continue;
        }
      }
      const [first = ''] = interpolated;
      const slot = describeSlot(content, open, close);
      const prefixes = slot.root ? findPrefixes(scopes, slot.root, open) : [];
      for (const prefix of prefixes) {
        dynamic.push({
          parts: [`${prefix}.${first}`, ...interpolated.slice(1)],
          offset: open,
          slot,
        });
      }
      if (first !== '') dynamic.push({ parts: interpolated, offset: open, slot });
      continue;
    }

    const text = unescapeLiteral(raw);
    let keys = index.resolve(text);
    const slot = describeSlot(content, open, close);
    // Do not read the code between two strings as a string, unless an apostrophe misled us.
    const looksLikeCode = /^\s*[)}\];,:+]|[(){}=;+,[]\s*$/.test(text);
    if (keys.length > 0 || (slot.kind !== 'other' && !looksLikeCode)) closingQuotes.add(close);
    if (slot.excluded) continue;

    if (slot.concatenated) {
      const suffix = /^\s*[+.]\s*[\w$.()[\]?>-]+\s*[+.]\s*(['"])([^'"\n]*)\1/.exec(
        content.slice(close + 1, close + 160),
      )?.[2];
      dynamic.push({ parts: [text, suffix ?? ''], offset: open, slot });
      continue;
    }

    let scoped = false;
    if (slot.root) {
      for (const prefix of findPrefixes(scopes, slot.root, open)) {
        const nested = index.resolve(`${prefix}.${text}`);
        if (nested.length > 0) {
          keys = nested;
          scoped = true;
          break;
        }
      }
    }
    if (slot.kind !== 'other') observe(slot, text, keys.length > 0);
    if (keys.length > 0) add(keys, text, open, slot, scoped);
    else if (slot.kind === 'call' && /^\w{3,}$/.test(text) && index.withPrefix(text).length >= 3) {
      const outer = describeOuterCall(content, open);
      if (outer.kind === 'call') {
        dynamic.push({ parts: [text, ''], offset: open, slot: outer, needsTrust: true });
      }
    }
  }

  collectMembers(content, index, observe, add, dynamic);
  if (!SCRIPT.test(relativePath) || MARKUP.test(relativePath)) {
    collectPlaceholders(content, relativePath, index, observe, add);
  }
  if (MARKUP.test(relativePath)) collectMarkupText(content, index, observe, add);
  return { references, dynamic };
}

/** `AppLocalizations.of(context)!.title`, `S.current.title` */
const SINGLETON = /^(?:of\(.*\)|current|instance|shared)$/;

type AddReference = (keys: string[], text: string, offset: number, slot: Slot) => void;

/** Generated accessors: `context.t.some_key`, `m.some_key()`, `language.menu.file.open`. */
function collectMembers(
  content: string,
  index: KeyIndex,
  observe: SlotObserver,
  add: AddReference,
  dynamic: DynamicReference[],
): void {
  for (const match of content.matchAll(
    /(?<![\w$'"-]|(?<!\.\.)\/|\.)[A-Za-z_$][\w$]*(?:\([\w$.]*\))?(?:[!?]?\.[A-Za-z_$][\w$]*(?:\([\w$.]*\)(?=[!?]?\.))?)+/g,
  )) {
    const names = match[0].split(/[!?]?\.(?![^()]*\))/);
    for (let receiver = 0; receiver < Math.min(names.length - 1, 4); receiver++) {
      const name = names[receiver] ?? '';
      const path = names.slice(receiver + 1);
      if (SINGLETON.test(path[0] ?? '')) continue;
      let keys: string[] = [];
      let length = path.length;
      // The end of the chain may be a method of the string: `t.title.toUpperCase()`.
      for (; length >= Math.max(1, path.length - 1); length--) {
        keys = index.resolveMember(path.slice(0, length).join('.'));
        if (keys.length > 0) break;
      }
      const text = (keys.length > 0 ? path.slice(0, length) : path).join('.');
      // `AppLocalizations.of(context)!.title` and `S.current.title` belong to the class.
      const owner = SINGLETON.test(name) ? (names[receiver - 1] ?? name) : name;
      const slot: Slot = { kind: 'member', name: owner.replace(/\(.*\)$/, '()') };
      if (text.includes('.')) slot.qualifiedName = `${slot.name}.*`;
      observe(slot, text, keys.length > 0);
      if (keys.length > 0) add(keys, text, match.index, slot);
      // `language.errors[code]`
      else if (
        content[match.index + match[0].length] === '[' &&
        index.isNamespace(path.join('.'))
      ) {
        const parts = [`${path.join('.')}.`, ''];
        dynamic.push({ parts, offset: match.index, slot, needsTrust: true });
      }
    }
  }
}

/** Keys without quotes in templates: `${LabelTitle}`, `{{title}}`, `__MSG_title__`. */
function collectPlaceholders(
  content: string,
  relativePath: string,
  index: KeyIndex,
  observe: SlotObserver,
  add: AddReference,
): void {
  const extension = /\.[^./]+$/.exec(relativePath)?.[0] ?? '';
  for (const match of content.matchAll(/(\$\{|\{\{|\[\[|__MSG_)\s*([\w$.-]+?)\s*(?:\}|\]\]|__)/g)) {
    const [, opening = '', text = ''] = match;
    const keys = index.resolve(text);
    const slot: Slot = { kind: 'placeholder', name: `${opening}${extension}` };
    observe(slot, text, keys.length > 0);
    if (keys.length > 0) add(keys, text, match.index, slot);
  }
}

/** Source text used as key: `<label class="translate">Show date</label>`. */
function collectMarkupText(
  content: string,
  index: KeyIndex,
  observe: SlotObserver,
  add: AddReference,
): void {
  for (const match of content.matchAll(
    /<([a-z][\w-]*)((?:\s[^<>]{0,500})?)>([^<>{}]{2,1000})<\//gi,
  )) {
    const [whole, , attributes = '', rawText = ''] = match;
    const text = unescapeLiteral(rawText.trim().replace(/\s+/g, ' '));
    if (text === '') continue;
    const classes = /\bclass(?:Name)?=["']([^"']*)["']/.exec(attributes)?.[1]?.split(/\s+/) ?? [];
    const markers = [...attributes.matchAll(/\s((?:data-)?(?:i18n|translate|trans|l10n)[\w-]*)/gi)];
    const names = [
      ...classes.filter(Boolean).map((name) => `.${name}`),
      ...markers.map((marker) => marker[1] ?? ''),
    ];
    const keys = index.resolve(text);
    for (const name of names) {
      const slot: Slot = { kind: 'text', name };
      observe(slot, text, keys.length > 0);
      if (keys.length > 0) add(keys, text, match.index + whole.indexOf(rawText), slot);
    }
  }
}
