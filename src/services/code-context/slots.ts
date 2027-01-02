/**
 * Describes where in the code a string stands: as argument of `t(...)`, in an `i18nKey="..."`
 * attribute, in front of a `| translate` pipe and so on.
 *
 * The same word can be a translation key or something else entirely (`t('apply')` and
 * `func.apply`). The position decides, so the search learns from all keys of a project which
 * positions hold translation keys.
 */

export type SlotKind =
  | 'call'
  | 'attribute'
  | 'property'
  | 'pipe'
  | 'method'
  | 'member'
  | 'text'
  | 'placeholder'
  /** Through a helper or variable that adds the start of the key. */
  | 'scope'
  | 'other';

export interface Slot {
  kind: SlotKind;
  /** Callee, attribute, property or receiver name; empty when unknown. */
  name: string;
  /** Variable the call hangs on, to look up key prefixes: `t` in `t.rich('title')`. */
  root?: string;
  /** Narrower name: `translator.get` for calls, `Trans.key` for attributes. */
  qualifiedName?: string;
  /** Property names, operands and the like: not a key usage at all. */
  excluded?: boolean;
  /** The string is the first part of a concatenation. */
  concatenated?: boolean;
}

/** Positions that hold translation keys in common i18n libraries. */
const KNOWN_SLOTS: Partial<Record<SlotKind, RegExp>> = {
  call: /^(?:\$?_?t[cemnrx]?|\$t|__|_e|_n|_x|_|i18n|i18next|tr|trans|transChoice|trans_choice|translate|translatable|translation|translations|gettext|ngettext|ugettext|gettext_lazy|ugettext_lazy|lang|localize|localise|getMessage|formatMessage|getTranslation|translateText|instant|selectTranslate|getString|NSLocalizedString)$/,
  attribute:
    /^(?:i18nKey|i18n-key|data-i18n(?:-[\w-]+)?|data-l10n-id|data-translate|keypath|v-t|translate|translationKey|\[?translate\]?|transloco)$/i,
  property: /^(?:i18nKey|translationKey|labelKey|titleKey|messageKey|translation_key)$/,
  pipe: /^(?:translate|t|trans|transloco|i18n|i18next|localize|tr|lang)$/,
  method: /^(?:tr|t|translate|i18n|localized|trParams|plural)$/,
  member: /^(?:\$?t|\$ =>|R\.string|LL|S|m|loc|strings|LocaleKeys)$|transl|l10n|i18n|locali[sz]/i,
};
/** `t(($) => $.menu.open)`, unlike `$.ajax` in jQuery and `$.Name` in Go templates. */
export const SELECTOR = '$ =>';
/** Every string in these positions is a key or a translatable text. */
const CERTAIN_MEMBERS = new Set([SELECTOR, 'R.string']);
const KNOWN_TAGS =
  /^(?:Trans|Translate|Translation|FormattedMessage|FormatMessage|FormattedHTMLMessage|I18n|i18n-t|Localized|T)\.(?:id|key|path|keypath|i18nKey|k)$/;

export function isKnownSlot(slot: Slot): boolean {
  if (slot.kind === 'attribute' && KNOWN_TAGS.test(slot.qualifiedName ?? '')) return true;
  return KNOWN_SLOTS[slot.kind]?.test(slot.name) ?? false;
}

/** Accessors that exist for nothing but translations. */
export function isCertainSlot(slot: Slot): boolean {
  return slot.kind === 'member' && CERTAIN_MEMBERS.has(slot.name);
}

const MAX_LOOKBEHIND = 400;
const WORD = /[\w$]/;
const ATTRIBUTE_CHARACTER = /[\w$:@.[\]()#*-]/;
const OTHER: Slot = { kind: 'other', name: '' };
const EXCLUDED: Slot = { kind: 'other', name: '', excluded: true };
const NOT_A_CALLEE = new Set(['if', 'while', 'for', 'switch', 'return', 'in', 'of', 'and', 'or']);

function skipSpaceBack(content: string, index: number): number {
  let i = index;
  while (i >= 0 && /\s/.test(content[i] ?? '')) i--;
  return i;
}

function wordEndingAt(content: string, end: number): string {
  let start = end;
  while (start >= 0 && WORD.test(content[start] ?? '')) start--;
  return content.slice(start + 1, end + 1);
}

/** Name in front of an opening parenthesis: `this.$t<string>(` -> call `$t`, root `$t`. */
function readCallee(content: string, parenthesis: number): Slot | null {
  let end = skipSpaceBack(content, parenthesis - 1);
  if (content[end] === '>') {
    const open = content.lastIndexOf('<', end);
    if (open > 0 && end - open < 60 && WORD.test(content[open - 1] ?? '')) end = open - 1;
  }
  // Ruby and PHP allow `name!(`, TypeScript `name?.(`.
  if (content[end] === '.' && content[end - 1] === '?') end -= 2;
  if (content[end] === '!') end--;
  const name = wordEndingAt(content, end);
  if (name === '' || NOT_A_CALLEE.has(name)) return null;

  let root = name;
  let position = end - name.length;
  const receiver = content[position] === '.' ? wordEndingAt(content, position - 1) : '';
  while (content[position] === '.') {
    const receiver = wordEndingAt(content, position - 1);
    if (receiver === '' || receiver === 'this') break;
    root = receiver;
    position -= receiver.length + 1;
  }
  return receiver === ''
    ? { kind: 'call', name, root }
    : { kind: 'call', name, root, qualifiedName: `${receiver}.${name}` };
}

/** Finds the call around a string that is not the first thing in it: `t(open ? 'a' : 'b')`. */
function climbToCall(content: string, from: number): Slot {
  let depth = 0;
  let argument = 0;
  const limit = Math.max(0, from - MAX_LOOKBEHIND);
  for (let i = from; i >= limit; i--) {
    const character = content[i];
    if (character === ')' || character === ']' || character === '}') depth++;
    else if (character === '(' || character === '[' || character === '{') {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (character !== '(') {
        // JSX: `label={open ? 'a' : 'b'}`
        if (character === '{' && content[i - 1] === '=') return readAttribute(content, i - 1);
        return OTHER;
      }
      const call = readCallee(content, i);
      if (!call) continue;
      if (argument === 0) return call;
      return {
        ...call,
        name: `${call.name}#${argument}`,
        ...(call.qualifiedName ? { qualifiedName: `${call.qualifiedName}#${argument}` } : {}),
      };
    } else if (character === ';' && depth === 0) return OTHER;
    else if (character === ',' && depth === 0) argument++;
  }
  return OTHER;
}

/** Reads the name in front of `=`. */
function readAttribute(content: string, equals: number): Slot {
  const before = content[equals - 1] ?? '';
  // Comparisons and assignments: `a === 'b'`, `const a = 'b'`.
  if (/[=!<>+*/%&|^~\s-]/.test(before)) return OTHER;
  const end = equals - 1;
  let start = end;
  while (start >= 0 && ATTRIBUTE_CHARACTER.test(content[start] ?? '')) start--;
  const name = content.slice(start + 1, end + 1).replace(/^[:@[(#*]+|[\])]+$/g, '');
  if (name === '') return OTHER;
  const shortName = name.split('.').at(-1) ?? name;
  const beforeName = content.slice(Math.max(0, start - MAX_LOOKBEHIND), start + 1);
  const tag = /<([A-Za-z][\w.-]*)\s[^<]*$/.exec(beforeName)?.[1];
  return tag
    ? { kind: 'attribute', name: shortName, qualifiedName: `${tag}.${shortName}` }
    : { kind: 'attribute', name: shortName };
}

function readProperty(content: string, colon: number): Slot | null {
  let end = skipSpaceBack(content, colon - 1);
  if (content[end] === '?') end--;
  const quote = /['"`]/.test(content[end] ?? '') ? 1 : 0;
  const name = wordEndingAt(content, end - quote);
  if (name === '') return null;
  const before = skipSpaceBack(content, end - 2 * quote - name.length);
  // `condition ? first : 'second'` looks similar but is not preceded by a delimiter.
  return before < 0 ||
    /[{,([;]/.test(content[before] ?? '') ||
    content.slice(before + 1, end).includes('\n')
    ? { kind: 'property', name }
    : null;
}

/** Call around the call that contains the string: `t(joinKey('event', type))` -> `t`. */
export function describeOuterCall(content: string, open: number): Slot {
  const parenthesis = content.lastIndexOf('(', open);
  return parenthesis < 1 ? OTHER : climbToCall(content, parenthesis - 1);
}

/**
 * @param open - Index of the opening quote
 * @param close - Index of the closing quote
 */
export function describeSlot(content: string, open: number, close: number): Slot {
  const after = content.slice(close + 1, close + 60);
  const slot = describeBefore(content, open, after);
  if (slot.excluded) return slot;

  const pipe = /^(?:\s*:\s*(?:'[^']*'|"[^"]*"))?\s*\)?\s*\|\s*([\w$]+)/.exec(after)?.[1];
  if (pipe) return { kind: 'pipe', name: pipe };
  const method = /^\s*\.([\w$]+)\b/.exec(after)?.[1];
  if (method) return { kind: 'method', name: method };
  return slot;
}

/** Android and .NET catalogs: `<string name="some_key">`, `<data name="SomeKey"`. */
function isDefinition(content: string, equals: number): boolean {
  return (
    content[equals] === '=' &&
    /<(?:string|plurals|string-array|data|public|java-symbol)\s[^<>]*\bname\s*$/.test(
      content.slice(Math.max(0, equals - 200), equals),
    )
  );
}

/** Function around a selector: `t` in `t(($) => $.menu.open)`. */
export function findSelectorRoot(content: string, offset: number): string | undefined {
  return /([\w$]+)\s*(?:<[^<>()]*>)?\(\s*\(?\s*\$\s*\)?\s*=>\s*\(?\s*$/.exec(
    content.slice(Math.max(0, offset - 100), offset),
  )?.[1];
}

function describeBefore(content: string, open: number, after: string): Slot {
  // t`Some text`
  if (content[open] === '`' && WORD.test(content[open - 1] ?? '')) {
    return readCallee(content, open) ?? OTHER;
  }
  const previous = skipSpaceBack(content, open - 1);
  const character = content[previous] ?? '';
  const startsLine = character !== '?' && content.slice(previous + 1, open).includes('\n');
  const isPropertyName =
    /^\s*(?:=>|\??:(?!:))/.test(after) && (/[{,([;]/.test(character) || startsLine);
  // Types and generated catalogs: `["some.key"](): string`, `["some.key"]: "Text"`.
  const isComputedName = character === '[' && /^\]\s*(?:\(\s*\)\s*:|\??:(?!:))/.test(after);
  if (isPropertyName || isComputedName || isDefinition(content, previous)) return EXCLUDED;
  const concatenated = /^\s*\+(?!\+)/.test(after) || /^\s*\.\s*[$\w]+[\s$([-]/.test(after);

  const slot = ((): Slot => {
    switch (character) {
      case '(':
        return readCallee(content, previous) ?? climbToCall(content, previous - 1);
      case '=':
        return readAttribute(content, previous);
      case '{':
        return content[previous - 1] === '=' ? readAttribute(content, previous - 1) : OTHER;
      case '"':
      case "'":
        // A quoted expression inside of an attribute: `v-t="'key'"`.
        return content[previous - 1] === '=' ? readAttribute(content, previous - 1) : OTHER;
      case ':':
        return readProperty(content, previous) ?? climbToCall(content, previous - 1);
      case '?':
      case '|':
      case '&':
      case ',':
        return climbToCall(content, previous);
      case '[': {
        // `LL['some.key']`
        const name = wordEndingAt(content, previous - 1);
        return name !== '' && after.startsWith(']') ? { kind: 'member', name } : OTHER;
      }
      case '+':
        return EXCLUDED;
      default: {
        // Helpers in templates and Ruby calls: `{{t 'key'}}`, `<%= t 'key' %>`.
        const word = previous < open - 1 ? wordEndingAt(content, previous) : '';
        return word !== '' && !NOT_A_CALLEE.has(word) && word !== 'case'
          ? { kind: 'call', name: word, root: word }
          : OTHER;
      }
    }
  })();
  return concatenated ? { ...slot, concatenated } : slot;
}
