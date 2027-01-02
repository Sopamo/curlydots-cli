/** Classification of repository files for the code context search. */

import { Glob } from 'bun';

const TEST_PATH =
  /(?:^|\/)(?:__tests__|__mocks__|e2e|cypress|playwright|fixtures)\/|(?:^|\/)(?:test_[^/]*|conftest)\.py$|[._](?:test|tests|spec|specs|stories|e2e|cy)\.[^/]+$|_test\.(?:go|dart|py|rb)$|(?:Test|Spec)\.(?:php|java|kt|swift|cs)$/;

/** Also a common name for features, such as `components/test/RunnerModal.vue`. */
const TEST_DIRECTORY = /(?:^|\/)(?:tests?|specs?)\//i;
const TEST_CODE =
  /\b(?:describe|it|test|expect|beforeEach|assert\w*)\s*[.(]|\bassert\s|\b(?:unittest|pytest|PHPUnit)\b/;

const CATALOG_DIRECTORY =
  /(?:^|\/)(?:_?locales?|i18n|l10n|lang|langs|languages?|translations?|messages|strings)\//i;

const DATA_EXTENSION =
  /\.(?:json5?|jsonc|ya?ml|po|pot|mo|xliff?|xlf|arb|properties|strings|resx|toml|ini|csv|ftl)$/i;

const CONFIG_EXTENSION = 'json5?|jsonc|ya?ml|toml|ini|conf|cfg|cnf|config|properties|hcl|neon';

/** Settings name services and permissions, which look like keys, often next to passwords. */
const CONFIG_FILE = new RegExp(`\\.(?:${CONFIG_EXTENSION})$`, 'i');

const SETTINGS_CODE_EXTENSION =
  '(?:py|php|rb|[cm]?[jt]s|go|java|kts?|cs|exs?|rs|swift|dart|scala|lua)';

/** Settings that are written as code: `settings.py`, `config.production.ts`, `config/production/mail.ts`. */
const SETTINGS_CODE = [
  `(?:^|/)[\\w.-]*(?:settings?|configs?|configuration|secrets?|credentials?)(?:[._-][\\w.-]*)?\\.${SETTINGS_CODE_EXTENSION}$`,
  `(?:^|/)(?:env|environment|local|prod|production|staging|dev|development)(?:[._-][\\w.-]*)?\\.${SETTINGS_CODE_EXTENSION}$`,
  `(?:^|/)(?:configs?|configuration|conf|env|environments?|secrets|credentials)/(?:.+/)?[^/]+\\.${SETTINGS_CODE_EXTENSION}$`,
  // Also the name of a page, with its parts in directories below.
  '(?:^|/)settings/(?:[^/]+\\.[cm]?[jt]s|.+\\.(?:py|php|rb|exs?))$',
].map((pattern) => new RegExp(pattern, 'i'));

/** Files that usually hold passwords or keys. Nothing of them may be uploaded. */
const SENSITIVE_FILES = [
  // `.env`, `.env-production`, `.dev.vars`, `.npmrc`: settings of tools, never code.
  /(?:^|\/)\.[^/]+$/,
  /(?:^|\/)\.(?:ssh|aws|azure|gnupg|docker|kube|config)\//i,
  /\.(?:env|vars|secrets?|pem|key|p12|pfx|p8|jks|keystore|kdbx|tfvars|tfvars\.json|tfstate|tfstate\.backup|ovpn|rdp)$/i,
  /(?:^|\/)(?:env(?:\.(?:local|dev|development|prod|production|staging|test))?|_netrc|credentials|id_(?:rsa|dsa|ecdsa|ed25519)|settings\.xml|wp-config\.php|local_?settings\.(?:py|php)|settings_local\.py)$/i,
  new RegExp(
    `(?:^|[/._-])(?:secrets?|credentials?|service[._-]?account|auth|tokens?|passwords?|passwd|database)(?:[._-][^/]*)?\\.(?:${CONFIG_EXTENSION}|xml|txt)$`,
    'i',
  ),
];

/** Code that tools write, which repeats keys without using them. */
const GENERATED_FILE = /\.(?:gen|generated)\.(?:d\.)?[a-z]+$/i;

/** Files that never show how a text is used. */
const NOISE_FILE =
  /\.(?:md|mdx|markdown|rst|txt|log|lock|map|snap|svg|css|scss|sass|less|styl|csv|po|pot|xliff?|xlf|arb|resx|strings|xcstrings|stringsdict|ftl|patch|diff|sql|ipynb)$|^\.[^/]+\/.*\.json$|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|composer\.lock)$/i;

/** `en.ts` and `pt-BR/menu.ts`, but not `src/menu.ts`. */
const LANGUAGE_PATH =
  /^(?!(?:ai|api|app|bin|cli|cmd|css|db|dev|doc|env|img|io|js|lib|log|pkg|run|src|ts|ui|web)[/.])[a-z]{2,3}(?:[-_][a-z\d]{2,8}){0,2}(?:\/|\.[^/.]+$)/i;

/** Source files worth a look when `--extensions` leaves them out. */
const SOURCE_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|xhtml|hbs|handlebars|mustache|ejs|pug|jade|liquid|twig|njk|php|phtml|erb|haml|slim|rb|py|jinja2?|j2|go|tmpl|gohtml|rs|java|kt|kts|swift|mm?|dart|cs|cshtml|razor|ex|exs|heex|eex|elm|scala|qml|lua|cpp|cc|hpp)$/i;

/** Scripts and templates that only count when they contain the key as it is in the catalog. */
const OTHER_CODE =
  /\.(?:g[jt]s|sh|bash|zsh|fish|ps1|psm1|bat|cmd|xaml|axaml|ui|blp|desktop|lp|vim|p[lm]|tcl|nix|r|jl|fs|vb|pas|dfm|lfm|c|h|hh|cxx|groovy|gradle|scm|el|clj[sc]?|hs|ml|cr|nim|zig|v|gd|tscn|as|hx|coffee|mts|cts|marko|ftlh?|mjml|tpl|latte|blade|volt|vm|jsp|jspx|tag|asp|aspx|ascx|rhtml|dust|eta|edge)$/i;

export function isTestFile(relativePath: string, content: string): boolean {
  if (TEST_PATH.test(relativePath)) return true;
  return TEST_DIRECTORY.test(relativePath) && TEST_CODE.test(content);
}

export function isNoiseFile(relativePath: string): boolean {
  return NOISE_FILE.test(relativePath);
}

export function isGeneratedFile(relativePath: string): boolean {
  return GENERATED_FILE.test(relativePath);
}

export function isSensitiveFile(relativePath: string): boolean {
  return SENSITIVE_FILES.some((pattern) => pattern.test(relativePath));
}

export function isConfigFile(relativePath: string): boolean {
  return CONFIG_FILE.test(relativePath);
}

export function isSettingsCode(relativePath: string): boolean {
  return SETTINGS_CODE.some((pattern) => pattern.test(relativePath));
}

/** Neither known as code nor as template: `Dockerfile`, `plugin.xml`, `app.yml.dist`. */
export function isUnknownFile(relativePath: string): boolean {
  return !isSourceFile(relativePath) && !OTHER_CODE.test(relativePath);
}

export function isSourceFile(relativePath: string): boolean {
  return SOURCE_FILE.test(relativePath);
}

/**
 * Translation files contain every key but no usage.
 * @param translationsDirs - Directories or glob patterns relative to the searched directory
 */
export function createCatalogMatcher(translationsDirs: string[]): (path: string) => boolean {
  const directories = translationsDirs
    .map((directory) => directory.replaceAll('\\', '/').replace(/^(?:\.\/)+|\/+$/g, ''))
    .filter((directory) => directory !== '')
    .map((directory) => ({ directory, glob: new Glob(directory) }));
  const known = new Map<string, boolean>();
  const isTranslationsDir = (path: string): boolean => {
    let result = known.get(path);
    if (result === undefined) {
      result = directories.some(({ directory, glob }) => directory === path || glob.match(path));
      known.set(path, result);
    }
    return result;
  };

  const isInRoot = directories.some(({ directory }) => directory === '.');

  return (relativePath) => {
    const isData = DATA_EXTENSION.test(relativePath);
    if (isData && CATALOG_DIRECTORY.test(relativePath)) return true;
    for (let end = relativePath.indexOf('/'); end > 0; end = relativePath.indexOf('/', end + 1)) {
      if (!isTranslationsDir(relativePath.slice(0, end))) continue;
      // `<dir>/en/file.js` and `<dir>/en.js`, but not `<dir>/index.ts`
      const rest = relativePath.slice(end + 1);
      if (isData || LANGUAGE_PATH.test(rest)) return true;
    }
    // The root also holds all other files, so only `en.ts` and the like count.
    return isInRoot && !relativePath.includes('/') && LANGUAGE_PATH.test(relativePath);
  };
}

export function getExtension(relativePath: string): string {
  return /\.[^./]+$/.exec(relativePath)?.[0].toLowerCase() ?? '';
}
