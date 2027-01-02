/** Finds functions and variables that stand for the start of a key. */

import type { KeyIndex } from './key-index';

export interface Scope {
  offset: number;
  /** End of the block with the declaration, when it is known. */
  end?: number;
  prefixes: string[];
  /** Set when it takes more to prove that the scope is about translations. */
  helper?: string;
}

/** Name of a function or variable -> its scopes, in the order of the file. */
export type Scopes = Map<string, Scope[]>;

/** Name of a function -> starts of keys that it adds. */
export type HelperScopes = Map<string, Set<string>>;

const SCOPE_FACTORY = /trans|i18n|intl|locale|lang|scoped|fixedt|^t$|^get[A-Z]?t$/i;
const SCOPE_DECLARATION =
  /(\{[^{}]{1,200}\}|\[[^[\]]{1,80}\]|(?<![\w$])[\w$]+)\s*=\s*(?:await\s+)?([\w$.]+)\s*(?:<[^<>()]*>)?\(([^()]{0,300})\)/g;
const BLOCK_LANGUAGE = /\.[cm]?[jt]sx?$/i;

type FindBlockEnd = (offset: number) => number | undefined;

/**
 * End of the block that a declaration belongs to: the next closing bracket with less indentation.
 * Unlike counting brackets, this is not misled by brackets in texts and regular expressions.
 */
function createBlockEndFinder(content: string, relativePath: string): FindBlockEnd {
  if (!BLOCK_LANGUAGE.test(relativePath)) return () => undefined;
  /** Last result per indentation, which often also holds for the next declaration. */
  const ends = new Map<number, number>();
  return (offset) => {
    const lineStart = content.lastIndexOf('\n', offset - 1) + 1;
    const indentation = /^[ \t]*/.exec(content.slice(lineStart, offset))?.[0].length ?? 0;
    if (indentation === 0) return undefined;
    let end = ends.get(indentation) ?? -1;
    if (end < offset) {
      const closing = new RegExp(`\\n[ \\t]{0,${indentation - 1}}[)}\\]]`, 'g');
      closing.lastIndex = offset;
      end = closing.exec(content)?.index ?? Number.POSITIVE_INFINITY;
      ends.set(indentation, end);
    }
    return end;
  };
}

function addScope(scopes: Scopes, name: string, scope: Scope): void {
  const list = scopes.get(name);
  if (list) list.push(scope);
  else scopes.set(name, [scope]);
}

/** `home.footer` also means `footer` when the catalog itself is called `home`. */
function findScopeNamespaces(literal: string, index: KeyIndex): string[] {
  const exact = index.findNamespaces(literal);
  const dot = literal.indexOf('.');
  return exact.length > 0 || dot < 0 ? exact : index.findNamespaces(literal.slice(dot + 1));
}

/**
 * Finds translation functions bound to a key prefix:
 * `const t = useTranslations('members')`, `const { t } = useTranslation('ns', { keyPrefix: 'a' })`.
 */
export function findScopes(content: string, relativePath: string, index: KeyIndex): Scopes {
  const scopes: Scopes = new Map();
  const findBlockEnd = createBlockEndFinder(content, relativePath);
  for (const match of content.matchAll(SCOPE_DECLARATION)) {
    const [, target = '', factory = '', args = ''] = match;
    const factoryName = factory.split('.').at(-1) ?? '';
    const isTranslation = SCOPE_FACTORY.test(factoryName);

    const literals = [...args.matchAll(/(['"`])([\w$.:|/-]+)\1/g)].map((m) =>
      (m[2] ?? '').replace(/::|[|:]/g, '.'),
    );
    const candidates = literals.length > 1 ? [literals.join('.'), ...literals] : literals;
    const prefixes = [
      ...new Set(candidates.flatMap((candidate) => findScopeNamespaces(candidate, index))),
    ];
    if (!isTranslation && prefixes.length === 0) continue;
    const names = /^[{[]/.test(target)
      ? target
          .slice(1, -1)
          .split(',')
          .map((part) => part.split(':').at(-1)?.split('=')[0]?.trim() ?? '')
      : [target];
    const end = findBlockEnd(match.index);
    for (const name of names) {
      if (!/^[\w$]+$/.test(name)) continue;
      // Also keep declarations without prefix: they end the previous scope.
      addScope(scopes, name, {
        offset: match.index,
        end,
        prefixes,
        ...(isTranslation ? {} : { helper: `${factoryName}()` }),
      });
    }
  }
  return scopes;
}

export interface ActiveScope extends Scope {
  /** The block of the declaration is over, but functions often get `t` as an argument. */
  isOver: boolean;
}

/** The scope that applies to a name at a position. */
export function findScope(scopes: Scopes, name: string, offset: number): ActiveScope | undefined {
  let current: Scope | undefined;
  let over: Scope | undefined;
  for (const scope of scopes.get(name) ?? []) {
    if (scope.offset > offset) break;
    if (scope.end === undefined || offset < scope.end) current = scope;
    else over = scope;
  }
  if (current) return { ...current, isOver: false };
  return over && { ...over, isOver: true };
}

const FUNCTION_HEADER =
  /(export\s+(?:default\s+)?(?:async\s+)?)?(?:function|const|let|var|func|def|fn|fun)\s+([\w$]+)\s*(?:=[^;(]{0,60})?(?:\((?=\s*\())?(?:<[^<>]*>)?\(([^()]{0,300})\)/g;
const ADDED_PREFIX =
  /`([\w$.-]*)(?:\$\{([A-Za-z_]\w*)\}([\w$-]*\.))?\$\{(\w+)\}`|(['"])([\w$-]+(?:\.[\w$-]+)*\.)\5\s*\+\s*(\w+)\b/g;

/** Other files can have a function with the same name that does something else. */
function isImported(content: string, name: string): boolean {
  if (!content.includes(name)) return false;
  const word = `(?<![\\w$])${name.replaceAll('$', '\\$')}(?![\\w$])`;
  return new RegExp(
    `\\bimport\\s[^;'"]{0,2000}?${word}[^;'"]{0,2000}?\\bfrom\\b|\\{[^{}]{0,500}?${word}[^{}]{0,500}\\}\\s*=\\s*(?:await\\s+import|require)\\b`,
  ).test(content);
}

/**
 * Finds functions that add the start of a key: `const say = (key) => t(`alerts.${key}`)`.
 * Adds them to the scopes and returns those that other files can import.
 */
export function collectHelperScopes(
  content: string,
  index: KeyIndex,
  scopes: Scopes,
  projectHelpers?: HelperScopes,
): HelperScopes {
  const helpers: HelperScopes = new Map();
  const local: HelperScopes = new Map();
  for (const match of content.matchAll(ADDED_PREFIX)) {
    const [, start = '', constant, afterConstant = '', variable, , concatenated, operand] = match;
    const parameter = variable ?? operand ?? '';
    let prefix = concatenated ?? start;
    if (constant) {
      const value = new RegExp(
        `\\b${constant}\\s*(?::\\s*\\w+\\s*)?=\\s*(['"\`])([\\w.-]+)\\1`,
      ).exec(content);
      if (!value) continue;
      prefix = `${start}${value[2]}${afterConstant}`;
    }
    if (!prefix.endsWith('.')) continue;
    const namespaces = index.findNamespaces(prefix.slice(0, -1));
    if (namespaces.length === 0) continue;

    const before = content.slice(Math.max(0, match.index - 500), match.index);
    const header = [...before.matchAll(FUNCTION_HEADER)].at(-1);
    const [, exported, name = '', parameters = ''] = header ?? [];
    if (name === '' || !new RegExp(`(?:^|[^\\w$])${parameter}\\b`).test(parameters)) continue;
    for (const target of exported ? [local, helpers] : [local]) {
      target.set(name, new Set([...(target.get(name) ?? []), ...namespaces]));
    }
  }
  for (const [name, prefixes] of [...local, ...(projectHelpers ?? [])]) {
    if (scopes.has(name) || (!local.has(name) && !isImported(content, name))) continue;
    addScope(scopes, name, { offset: 0, prefixes: [...prefixes] });
  }
  return helpers;
}

/** Variables for a part of a typed catalog: `const copy = useI18n().t.assistant.thread`. */
export function collectMemberScopes(content: string, index: KeyIndex): Scopes {
  const scopes: Scopes = new Map();
  for (const match of content.matchAll(
    /\b(?:const|let|var|final|val)\s+(\w+)(?:\s*:\s*[\w<>[\].'"]+)?\s*=\s*([\w$]+(?:\(\w*\))?(?:[!?]?\.[\w$]+(?:\(\w*\))?)+)(?=\s*(?:;|\n|$))/g,
  )) {
    const [, name = '', chain = ''] = match;
    const names = chain.split(/[!?]?\./);
    let scope: Scope = { offset: match.index, prefixes: [] };
    for (let start = 1; start < Math.min(names.length, 8); start++) {
      const path = names.slice(start).join('.');
      if (!index.isNamespace(path)) continue;
      const receiver = (names[start - 1] ?? '').replace(/\(.*\)$/, '()');
      scope = { offset: match.index, prefixes: [path], helper: `${receiver}.*` };
      break;
    }
    // Also keep other declarations: they end the previous scope.
    addScope(scopes, name, scope);
  }
  return scopes;
}
