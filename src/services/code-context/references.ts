/** Collects every place in a file that may refer to a translation key. */

import { findRange, maskRanges, type Range } from './comments';
import { isConfigFile, isSettingsCode, isSourceFile, isUnknownFile } from './file-kinds';
import { getKeyStrength, type KeyIndex, type KeyStrength } from './key-index';
import { createKeyResolver, type KeyResolver } from './resolver';
import {
  collectHelperScopes,
  collectMemberScopes,
  findScope,
  findScopes,
  type HelperScopes,
  type Scopes,
} from './scopes';
import {
  describeOuterCall,
  describeSlot,
  findSelectorRoot,
  isKnownSlot,
  SELECTOR,
  type Slot,
} from './slots';

export interface Reference {
  keys: string[];
  offset: number;
  slot: Slot;
  strength: KeyStrength;
  /** The prefix came from the code around it, which confirms the key. */
  scoped: boolean;
  /** The code spells the key differently, as learned from the rest of the project. */
  isAlias?: boolean;
  /** `user:read` and `database.user.name` only mean the keys `user.read` and `user.name` in translation calls. */
  isLoose?: boolean;
  /** The text has spaces, like source texts and unlike names. */
  isText?: boolean;
}

export interface DynamicReference {
  /** Static parts of a key assembled at runtime. */
  parts: string[];
  offset: number;
  slot: Slot;
  /** Only counts inside of a translation call. */
  needsTrust?: boolean;
  /** The missing parts can contain dots: the code uses everything below the prefix. */
  isDeep?: boolean;
  /** Only names the namespace, so it is the last resort. */
  isHint?: boolean;
}

export interface FileReferences {
  references: Reference[];
  dynamic: DynamicReference[];
  /** Namespaces that the file binds to a translation function. */
  usedScopes: Set<string>;
  /** Functions in this file that add the start of a key. */
  helpers: HelperScopes;
}

/** Counts which share of the strings in a position are translation keys. */
export type SlotObserver = (slot: Slot, text: string, isKey: boolean) => void;

const MAX_LITERAL_LENGTH = 8000;
const MARKUP =
  /\.(?:html?|xhtml|vue|svelte|astro|[jt]sx|php|ejs|hbs|handlebars|njk|twig|liquid|erb)$/i;
const SCRIPT = /\.(?:[cm]?[jt]sx?|dart|py|go|rs|java|kt|swift|cs|rb)$/i;
/** Only backticks interpolate, and only `${…}`. */
const ECMASCRIPT = /\.[cm]?[jt]sx?$/i;
/** `'$name'` is no value, unlike in Dart and Python. */
const SINGLE_QUOTES_ARE_PLAIN = /\.(?:go|rs|java|kt|swift|cs|rb|php|phtml)$/i;
/** `"Hello $name"` */
const DOLLAR_NAMES = /\.(?:php|phtml|kts?|scala|groovy|gradle|dart|sh|bash|zsh|ps1|psm1|p[lm])$/i;
const XML = /\.(?:xml|ui|xaml|axaml|html?|xhtml|plist|blp)$/i;

function findConstant(content: string, name: string): string | undefined {
  return new RegExp(`\\b(?:const|final|static)\\s+${name}\\s*=\\s*(['"\`])([\\w.:|-]+)\\1`).exec(
    content,
  )?.[2];
}

function unescapeLiteral(text: string): string {
  let result = text;
  if (result.includes('\\')) {
    result = result.replace(
      /\\(?:u\{([\da-f]{1,6})\}|u([\da-f]{4})|x([\da-f]{2})|(\r?\n)|(.))/gi,
      (_, braced?: string, unicode?: string, hex?: string, newline?: string, character = '') => {
        const code = Number.parseInt(braced ?? unicode ?? hex ?? '', 16);
        if (code <= 0x10ffff) return String.fromCodePoint(code);
        if (newline) return '';
        return character === 'n' ? '\n' : character === 't' ? '\t' : character;
      },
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
function findClosingQuote(content: string, open: number, isMultiline = false): number {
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
    else if (character === '\n' && quote !== '`' && !isMultiline) return -1;
  }
  return -1;
}

/** Splits `a.${b}.c` into its static parts; null when nothing is interpolated. */
function splitInterpolation(
  text: string,
  prefixCharacter: string,
  relativePath: string,
): string[] | null {
  if (relativePath.endsWith('.swift')) {
    const parts = text.split(/\\\((?:[^()]|\([^()]*\))*\)/);
    return parts.length > 1 ? parts : null;
  }
  const parts = text.split(
    ECMASCRIPT.test(relativePath)
      ? /\$\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/
      : DOLLAR_NAMES.test(relativePath)
        ? /\$\{[^{}]*\}|\{\$[^{}]*\}|\$[A-Za-z_]\w*/
        : /\$\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}|#\{[^{}]*\}|\{\$[^{}]*\}/,
  );
  if (parts.length > 1) return parts;
  // Python, C# and the format macros of Rust
  const hasBraces =
    /[fF$]/.test(prefixCharacter) || (relativePath.endsWith('.rs') && /\{\w*\}/.test(text));
  return hasBraces && /\{[^{}]+\}|\{\}/.test(text) ? text.split(/\{[^{}]*\}/) : null;
}

/** Strings that the compiler joins: `"one " "two"`, `"one " + "two"`, `"%" PRId64 " files"`. */
function joinNeighbors(content: string, first: string, close: number): string | undefined {
  let text = first;
  let end = close;
  for (let count = 0; count < 40; count++) {
    const gap = /^\s*(?:[+.\\]\s*)?(?:(PRI[a-zA-Z\d]+)\s*)?(?=["'])/.exec(
      content.slice(end + 1, end + 200),
    );
    if (!gap) break;
    const open = end + 1 + gap[0].length;
    const next = findClosingQuote(content, open);
    if (next < 0) break;
    text += `${gap[1] ? `<${gap[1]}>` : ''}${unescapeLiteral(content.slice(open + 1, next))}`;
    end = next;
  }
  return end === close ? undefined : text;
}

/** Static parts of `"a." + b + ".c." + d`, with the text in front of the first `+` given. */
function readConcatenation(content: string, text: string, close: number): string[] {
  const parts = [text];
  let end = close + 1;
  for (let count = 0; count < 6; count++) {
    const rest = content.slice(end, end + 200);
    const next = /^\s*[+.]\s*[\w$.()[\]?>-]+\s*[+.]\s*(['"])([^'"\n]*)\1/.exec(rest);
    if (!next) {
      if (count === 0 || /^\s*[+.]\s*[\w$]/.test(rest)) parts.push('');
      break;
    }
    parts.push(next[2] ?? '');
    end += next[0].length;
  }
  return parts;
}

/**
 * @param comments - Ranges of the comments in the file
 * @param projectHelpers - Functions anywhere in the project that add the start of a key
 */
export function collectReferences(
  content: string,
  relativePath: string,
  index: KeyIndex,
  observeSlot: SlotObserver,
  comments: Range[] = [],
  projectHelpers?: HelperScopes,
): FileReferences {
  const references: Reference[] = [];
  const dynamic: DynamicReference[] = [];
  // Has no functions and variables.
  const isConfig = isConfigFile(relativePath);
  // Elsewhere, values such as `user:read` are permissions and the like.
  const isCode = isSourceFile(relativePath);
  const isSettings = isSettingsCode(relativePath);
  const isStrict =
    isConfig || isSettings || (isUnknownFile(relativePath) && !content.startsWith('#!'));
  // Permissions in settings say nothing about where the project has its keys. Sentences do.
  const observe: SlotObserver = (slot, text, isKey) => {
    const isProof = index.has(text) || isKnownSlot(slot) || /\s\S/.test(text);
    if (!isStrict || !isKey || isProof) observeSlot(slot, text, isKey);
  };
  // Code that is commented out declares nothing.
  const code = isConfig ? content : maskRanges(content, comments);
  const scopes: Scopes = isConfig ? new Map() : findScopes(code, relativePath, index);
  const helpers: HelperScopes = isConfig
    ? new Map()
    : collectHelperScopes(code, index, scopes, projectHelpers);
  const usedScopes = new Set<string>();
  const resolver = createKeyResolver(content, relativePath, index);

  const add: AddReference = (
    keys,
    text,
    offset,
    slot,
    { scoped = false, isAlias = false, isLoose = false } = {},
  ) => {
    references.push({
      keys,
      offset,
      slot,
      strength: getKeyStrength(text),
      scoped,
      isAlias,
      isLoose,
      isText: /\s\S/.test(text),
    });
  };

  /** A namespace from the surrounding code wins over keys that start like the text. */
  const addAssembled = (parts: string[], open: number, close: number, slot: Slot): void => {
    const [first = '', ...rest] = parts;
    const scope = slot.root ? findScope(scopes, slot.root, open) : undefined;
    const named = resolver
      .findNamespaceOption(close)
      .filter((prefix) => index.matchesPattern([`${prefix}.${first}`, ...rest]));
    const isScopeUsed =
      scope && named.length === 0 && !(scope.isOver && index.matchesPattern(parts));
    const helper = isScopeUsed ? scope.helper : undefined;
    const scoped = [
      ...named.map((prefix) => ({ prefix, slot })),
      ...(isScopeUsed ? scope.prefixes : []).map((prefix) => ({
        prefix,
        // `file = join('docs', name)` and then `file.startsWith(`${directory}/`)`
        ...(helper
          ? { slot: { kind: 'scope', name: helper } as Slot, needsTrust: true }
          : { slot }),
      })),
    ]
      .map(({ prefix, ...details }) => ({ parts: [`${prefix}.${first}`, ...rest], ...details }))
      .filter((candidate) => index.matchesPattern(candidate.parts));
    for (const candidate of scoped) dynamic.push({ offset: open, ...candidate });
    if (scoped.length === 0 && first !== '') dynamic.push({ parts, offset: open, slot });
  };

  const constants = new Map<string, string | undefined>();
  const closingQuotes = new Set<number>();
  for (const match of content.matchAll(/['"`]/g)) {
    const open = match.index;
    if (closingQuotes.has(open)) continue;
    const quote = match[0];
    const previous = content[open - 1] ?? '';
    const isTagged = quote === '`' && /[\w$]/.test(previous);
    // An apostrophe inside of a word, or the end of another string.
    if (
      !isTagged &&
      /[\w)\]]/.test(previous) &&
      !/(?:^|[^\w$])(?:[fFrRbB]{1,2})$/.test(content.slice(Math.max(0, open - 3), open))
    ) {
      continue;
    }
    // `{{t "A long text` goes on in the next line.
    const isHelper =
      previous === ' ' && /\{\{\s*[\w.$-]+ $/.test(content.slice(Math.max(0, open - 40), open));
    const close = findClosingQuote(content, open, isHelper);
    if (close <= open + 1) continue;
    // An apostrophe in a comment does not start a string that goes on behind it.
    const comment = findRange(comments, open);
    if (comment ? close >= comment[1] : false) continue;

    const raw = content.slice(open + 1, close);
    const interpolated =
      quote !== '`' &&
      (ECMASCRIPT.test(relativePath) ||
        (quote === "'" && SINGLE_QUOTES_ARE_PLAIN.test(relativePath)) ||
        index.resolve(unescapeLiteral(raw)).length > 0)
        ? null
        : splitInterpolation(raw, previous, relativePath);
    if (interpolated) {
      if (isConfig) continue;
      // A text with values: t`Hello ${name}`
      const shaped = index.resolveShape(
        unescapeLiteral(raw).replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '{}'),
      );
      if (shaped.length > 0) {
        add(shaped, raw, open, describeSlot(content, open, close));
        continue;
      }
      // `${SECTION}.title` with `const SECTION = 'settings.about'` in the same file
      const constant = interpolated[0] === '' ? /^\$\{(\w+)\}/.exec(raw)?.[1] : undefined;
      if (constant && !constants.has(constant)) {
        constants.set(constant, findConstant(content, constant));
      }
      const value = constant ? constants.get(constant) : undefined;
      if (value !== undefined) {
        interpolated.splice(0, 2, `${value}${interpolated[1] ?? ''}`);
        const slot = describeSlot(content, open, close);
        const text = interpolated.length === 1 ? (interpolated[0] ?? '') : '';
        const scope = slot.root ? findScope(scopes, slot.root, open) : undefined;
        const prefixes = [
          ...resolver.findNamespaceOption(close),
          ...(scope && !scope.isOver && !scope.helper ? scope.prefixes : []),
        ];
        const nested = prefixes.map((prefix) => index.resolve(`${prefix}.${text}`));
        const keys = nested.find((found) => found.length > 0) ?? index.resolve(text);
        if (text !== '' && keys.length > 0 && !slot.excluded) {
          add(keys, text, open, slot);
          continue;
        }
      }
      const slot = describeSlot(content, open, close);
      addAssembled(interpolated, open, close, slot);
      continue;
    }

    const text = unescapeLiteral(isHelper ? raw.replace(/\s*\n\s*/g, ' ') : raw);
    let keys = index.resolve(text, !isCode);
    let slot = describeSlot(content, open, close);
    // Do not read the code between two strings as a string, unless an apostrophe misled us.
    const looksLikeCode = /^\s*[)}\];,:+]|[(){}=;+,[]\s*$/.test(text) || /\{\{[^{}]*$/.test(raw);
    if (keys.length > 0 || (slot.kind !== 'other' && !looksLikeCode)) closingQuotes.add(close);
    if (slot.excluded) continue;

    if (keys.length === 0 && text.length >= 5) {
      const joined = joinNeighbors(content, text, close);
      if (joined !== undefined) {
        const joinedKeys = index.resolve(joined, !isCode);
        if (joinedKeys.length > 0) {
          add(joinedKeys, joined, open, slot, { isLoose: !index.isPlainSpelling(joined) });
          observe(slot, joined, true);
          continue;
        }
      }
    }
    if (slot.concatenated) {
      addAssembled(readConcatenation(content, text, close), open, close, slot);
      continue;
    }

    let scoped = false;
    if (slot.kind === 'member' && slot.name === '$') {
      const root = findSelectorRoot(content, open - 2);
      if (root) slot = { ...slot, name: SELECTOR, root };
    }
    const scope = slot.root ? findScope(scopes, slot.root, open) : undefined;
    const scopePrefixes = scope && !(scope.isOver && keys.length > 0) ? scope.prefixes : [];
    for (const prefix of [...resolver.findNamespaceOption(close), ...scopePrefixes]) {
      const nested = index.resolve(`${prefix}.${text}`);
      if (nested.length > 0) {
        keys = nested;
        if (scope?.helper && scope.prefixes.includes(prefix))
          slot = { kind: 'scope', name: scope.helper };
        else {
          scoped = true;
          usedScopes.add(prefix);
        }
        break;
      }
    }
    if (keys.length === 0 && scope?.helper && scope.prefixes.length > 0) {
      observe({ kind: 'scope', name: scope.helper }, text, false);
    }
    let isPluginKey = false;
    let isAlias = false;
    if (keys.length === 0 && !isConfig) {
      keys = resolver.resolveAlias(text);
      if (keys.length === 0) {
        keys = isCode ? index.resolvePluginKey(text) : [];
        isPluginKey = keys.length > 0;
      }
      isAlias = keys.length > 0;
    }
    // Short texts without their namespace match by chance and prove nothing about the position.
    if (slot.kind !== 'other' && !(isAlias && getKeyStrength(text) === 'weak')) {
      observe(slot, text, keys.length > 0 && !isPluginKey);
    }
    const isLoose = isPluginKey || (!isAlias && !scoped && !index.isPlainSpelling(text));
    if (keys.length > 0) add(keys, text, open, slot, { scoped, isAlias, isLoose });
    else if (
      /^[\w$-]+(?:\.[\w$-]+)+$/.test(text) &&
      index.isNamespace(text) &&
      (slot.kind === 'attribute' || slot.kind === 'property')
    ) {
      // `<Tour copy="editor.tour" />` passes on where the texts are.
      dynamic.push({ parts: [`${text}.`, ''], offset: open, slot, isDeep: true, isHint: true });
    } else if (
      slot.kind === 'call' &&
      /^\w{3,}$/.test(text) &&
      index.withPrefix(text).length >= 3
    ) {
      const outer = describeOuterCall(content, open);
      if (outer.kind === 'call') {
        dynamic.push({ parts: [text, ''], offset: open, slot: outer, needsTrust: true });
      }
    }
  }

  if (!isConfig) {
    const memberScopes = collectMemberScopes(code, index);
    collectMembers(
      content,
      index,
      scopes,
      memberScopes,
      resolver,
      observe,
      add,
      dynamic,
      usedScopes,
    );
  }
  if (!isConfig && (!SCRIPT.test(relativePath) || MARKUP.test(relativePath))) {
    collectPlaceholders(content, relativePath, index, observe, add);
  }
  if (!isSettings && (MARKUP.test(relativePath) || XML.test(relativePath))) {
    collectMarkupText(content, resolver, observe, add);
  }
  if (isShellScript(content, relativePath)) collectShellWords(content, resolver, observe, add);
  if (!isStrict) return { references, dynamic, usedScopes, helpers };
  return {
    references: references.flatMap((reference) => requireWrittenKey(reference, content)),
    dynamic: dynamic
      .filter(({ slot }) => isKnownSlot(slot))
      .map((reference) => ({ ...reference, needsTrust: true })),
    usedScopes,
    helpers,
  };
}

/** How far behind the start of a reference its key can start: `settings.section.` or `%LANG:`. */
const MAX_KEY_DISTANCE = 40;

/** The key starts near the offset, and is not just a part of a longer name. */
function isWritten(key: string, content: string, offset: number): boolean {
  for (let distance = 0; distance <= MAX_KEY_DISTANCE; distance++) {
    const start = offset + distance;
    if (!content.startsWith(key, start)) continue;
    const before = content[start - 1] ?? '';
    const after = content.slice(start + key.length, start + key.length + 2);
    if (!/[\w-]/.test(before) && !/^(?:[\w-]|\.\w)/.test(after)) return true;
  }
  return false;
}

/**
 * Settings are full of names that look like keys, often next to passwords. However a name was
 * found there, it only counts outside of a translation call when it is the key, letter by letter.
 * What the project does elsewhere proves nothing here: a menu with `name: 'menu.open'` does not
 * turn the `name` of a metric into a key.
 */
function requireWrittenKey(reference: Reference, content: string): Reference[] {
  const { keys, offset } = reference;
  const written = keys.filter((key) => isWritten(key, content, offset));
  const others = keys.filter((key) => !written.includes(key));
  return [
    ...(written.length > 0 ? [{ ...reference, keys: written }] : []),
    ...(others.length > 0 && isKnownSlot(reference.slot)
      ? [{ ...reference, keys: others, scoped: false, isLoose: true }]
      : []),
  ];
}

/** `AppLocalizations.of(context)!.title`, `S.current.title` */
const SINGLETON = /^(?:of\(.*\)|current|instance|shared)$/;

type AddReference = (
  keys: string[],
  text: string,
  offset: number,
  slot: Slot,
  details?: { scoped?: boolean; isAlias?: boolean; isLoose?: boolean },
) => void;

const MEMBER_CHAIN =
  /(?<![\w$'"-]|(?<!\.\.)\/|\.)[A-Za-z_$][\w$]*(?:\([\w$.]*\))?(?:(?:\n\s*)?[!?]?\.[A-Za-z_$][\w$]*(?:\([\w$.]*\)(?=[!?]?\.))?){1,15}/g;

/** `a.b.c`, also as argument inside of another chain: `text(R.string.size).format(x)`. */
function* findMemberChains(content: string): Generator<{ chain: string; offset: number }> {
  for (const match of content.matchAll(MEMBER_CHAIN)) {
    yield { chain: match[0], offset: match.index };
    for (const argument of match[0].matchAll(/(?<=\()[A-Za-z_$][\w$]*(?:\.[\w$]+)+(?=\))/g)) {
      yield { chain: argument[0], offset: match.index + argument.index };
    }
  }
}

/** Generated accessors: `context.t.some_key`, `m.some_key()`, `language.menu.file.open`. */
function collectMembers(
  content: string,
  index: KeyIndex,
  scopes: Scopes,
  memberScopes: Scopes,
  resolver: KeyResolver,
  observe: SlotObserver,
  add: AddReference,
  dynamic: DynamicReference[],
  usedScopes: Set<string>,
): void {
  for (const { chain, offset } of findMemberChains(content)) {
    const names = chain.replace(/\n\s*/g, '').split(/[!?]?\.(?![^()]*\))/);
    const end = offset + chain.length;
    // `languages._kernel[398]`, `t.errors['not-found']`
    const indexed = /^\[(?:(\d+)|(['"])([\w.-]+)\2)\]/.exec(content.slice(end, end + 100));
    const suffix = indexed?.[1] ?? indexed?.[3];
    if (suffix) names.push(suffix);

    // `const copy = t.assistant.thread` and then `copy.title`
    const scope = findScope(memberScopes, names[0] ?? '', offset);
    for (const prefix of scope?.prefixes ?? []) {
      const path = names.slice(1);
      const slot: Slot = { kind: 'scope', name: scope?.helper ?? '' };
      const isText = (keys: string[]) => keys.length > 0;
      let keys = index.resolveMember(`${prefix}.${path.join('.')}`);
      // The end of the chain may be a method of the string.
      if (!isText(keys) && path.length > 1) {
        keys = index.resolveMember(`${prefix}.${path.slice(0, -1).join('.')}`);
      }
      const isNamespace = index.isNamespace(`${prefix}.${path.join('.')}`);
      if (!isNamespace) observe(slot, `${prefix}.${path.join('.')}`, isText(keys));
      if (isText(keys)) add(keys, path.join('.'), offset, slot);
      else if (isNamespace) {
        const parts = [`${prefix}.${path.join('.')}.`, ''];
        dynamic.push({ parts, offset: offset, slot, needsTrust: true, isDeep: true });
      }
    }

    for (let receiver = 0; receiver < Math.min(names.length - 1, 4); receiver++) {
      const name = names[receiver] ?? '';
      const path = names.slice(receiver + 1);
      if (SINGLETON.test(path[0] ?? '')) continue;
      // `AppLocalizations.of(context)!.title` and `S.current.title` belong to the class.
      let owner = SINGLETON.test(name) ? (names[receiver - 1] ?? name) : name;
      if (owner === 'string' && /^(?:R|Res)$/.test(names[receiver - 1] ?? '')) owner = 'R.string';
      const slot: Slot = { kind: 'member', name: owner.replace(/\(.*\)$/, '()') };

      let keys: string[] = [];
      let length = path.length;
      let scoped = false;
      if (name === '$') {
        const root = findSelectorRoot(content, offset);
        if (root) slot.name = SELECTOR;
        const scope = root ? findScope(scopes, root, offset) : undefined;
        const isScopeUsed =
          scope && !(scope.isOver && index.resolveMember(path.join('.')).length > 0);
        const prefixes = [
          ...resolver.findNamespaceOption(end - 1),
          ...(isScopeUsed ? scope.prefixes : []),
        ];
        for (const prefix of prefixes) {
          keys = index.resolveMember(`${prefix}.${path.join('.')}`);
          if (keys.length > 0) {
            scoped = true;
            usedScopes.add(prefix);
            break;
          }
        }
      }
      // The end of the chain may be a method of the string: `t.title.toUpperCase()`.
      for (; keys.length === 0 && length >= Math.max(1, path.length - 1); length--) {
        keys = index.resolveMember(path.slice(0, length).join('.'));
        if (keys.length > 0) break;
      }
      let isAlias = false;
      if (keys.length === 0) {
        keys = resolver.resolveMemberAlias(path.join('.'));
        isAlias = keys.length > 0;
        length = path.length;
      }
      const text = (keys.length > 0 ? path.slice(0, length) : path).join('.');
      if (text.includes('.')) slot.qualifiedName = `${slot.name}.*`;
      const isNamespace = keys.length === 0 && index.isNamespace(text);
      if (!isNamespace) observe(slot, text, keys.length > 0);
      if (keys.length > 0) add(keys, text, offset, slot, { scoped, isAlias });
      else if (isNamespace) {
        const parts = [`${text}.`, ''];
        // `language.errors[code]`, or all texts at once: `<Dialog labels={t.dialog} />`
        const isIndexed = content[end] === '[';
        const isAssigned = /(?:const|let|var|final|val)\s+\w+\s*=\s*[\w$.]*$/.test(
          content.slice(Math.max(0, offset - 80), offset),
        );
        if (isIndexed || !isAssigned || index.isList(text)) {
          dynamic.push({
            parts,
            offset: offset,
            slot,
            needsTrust: true,
            isDeep: !isIndexed || index.isList(text),
          });
        }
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
  for (const match of content.matchAll(
    /(\$\{|\{\{|\[\[|__MSG_|%LANG:)\s*((?:i18n|t|lang|tr):)?([\w$.-]+?)\s*(?:\}|\]\]|__|%)/g,
  )) {
    const [, opening = '', marker = '', text = ''] = match;
    const keys = index.resolve(text);
    const slot: Slot = { kind: 'placeholder', name: `${opening}${marker}${extension}` };
    observe(slot, text, keys.length > 0);
    if (keys.length > 0) add(keys, text, match.index, slot);
  }
}

/** Handlebars blocks whose content is a text: `{{#tr}}Hello <b>you</b>{{/tr}}`. */
const TEXT_BLOCK = /\{\{#(tr|t|trans|translate|i18n)\}\}([\s\S]{1,3000}?)\{\{\/\1\}\}/g;

/** Components and functions whose content is a text: `<Trans>Hello <b>you</b></Trans>`. */
const TEXT_TAG =
  /<(Trans|Translate|Translation|T|FormattedMessage)(?:\s[^<>]*)?>([\s\S]{1,2000}?)<\/\1>/g;

function findTextStart(element: string, tagEnd: string): number {
  const start = element.indexOf(tagEnd) + tagEnd.length;
  return start + element.slice(start).search(/\S/);
}

/** Source text used as key: `<label class="translate">Show date</label>`. */
function collectMarkupText(
  content: string,
  resolver: KeyResolver,
  observe: SlotObserver,
  add: AddReference,
): void {
  for (const match of content.matchAll(TEXT_BLOCK)) {
    const [whole, tag = '', rawText = ''] = match;
    const text = unescapeLiteral(rawText.replace(/\{\{#\*inline[\s\S]*?\{\{\/inline\}\}/g, ''))
      .trim()
      .replace(/\s+/g, ' ');
    const { keys, isAlias } = resolver.resolveText(text);
    const slot: Slot = { kind: 'text', name: `{{#${tag}}}` };
    observe(slot, text, keys.length > 0);
    if (keys.length > 0)
      add(keys, text, match.index + findTextStart(whole, '}}'), slot, { isAlias });
  }

  for (const match of content.matchAll(TEXT_TAG)) {
    const [whole, tag = '', rawText = ''] = match;
    const text = unescapeLiteral(rawText.trim().replace(/\s+/g, ' '));
    const { keys, isAlias } = resolver.resolveText(text);
    const slot: Slot = { kind: 'text', name: `<${tag}` };
    observe(slot, text, keys.length > 0);
    if (keys.length > 0)
      add(keys, text, match.index + findTextStart(whole, '>'), slot, { isAlias });
  }

  for (const match of content.matchAll(
    /<([a-z][\w-]*)((?:\s[^<>]{0,800})?)>([^<>]{2,2000})(?=<\/)/gi,
  )) {
    const [whole, tag = '', attributes = '', rawText = ''] = match;
    const text = unescapeLiteral(rawText.trim().replace(/\s+/g, ' '));
    if (text === '' || /^\{[^%]/.test(text)) continue;
    const classes = /\bclass(?:Name)?=["']([^"']*)["']/.exec(attributes)?.[1]?.split(/\s+/) ?? [];
    const markers = [...attributes.matchAll(/\s((?:data-)?(?:i18n|translate|trans|l10n)[\w-]*)/gi)];
    const names = [
      ...classes.filter(Boolean).map((name) => `.${name}`),
      ...markers.map((marker) => marker[1] ?? ''),
      `<${tag}>`,
    ];
    const { keys, isAlias } = resolver.resolveText(text);
    const offset = match.index + whole.length - rawText.trimStart().length;
    for (const name of names) {
      const slot: Slot = { kind: 'text', name };
      observe(slot, text, keys.length > 0);
      if (keys.length > 0) add(keys, text, offset, slot, { isAlias });
    }
  }
}

function isShellScript(content: string, relativePath: string): boolean {
  if (/\.(?:sh|bash|zsh|fish|ps1|psm1)$/i.test(relativePath)) return true;
  return /^#!.*\b(?:ba|z|fi|da)?sh\b/.test(content.slice(0, 80));
}

/** Arguments without quotes: `$(translate menu.open "$name")`. */
function collectShellWords(
  content: string,
  resolver: KeyResolver,
  observe: SlotObserver,
  add: AddReference,
): void {
  for (const match of content.matchAll(/(?<=[ \t])[\w-]+(?:\.[\w-]+)+(?=[\s)"';|]|$)/gm)) {
    const text = match[0];
    const command = /([\w-]+)[ \t]+$/.exec(
      content.slice(Math.max(0, match.index - 60), match.index),
    );
    if (!command) continue;
    const { keys, isAlias } = resolver.resolveText(text);
    const slot: Slot = { kind: 'call', name: command[1] ?? '' };
    observe(slot, text, keys.length > 0);
    if (keys.length > 0) add(keys, text, match.index, slot, { isAlias });
  }
}
