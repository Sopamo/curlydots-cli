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

/** Files that usually hold passwords or keys. Nothing of them may be uploaded. */
const SENSITIVE_FILE =
  /(?:^|\/)(?:\.env(?:\..*)?|\.envrc|\.npmrc|\.yarnrc(?:\.yml)?|\.pypirc|\.netrc|_netrc|\.pgpass|\.htpasswd|\.git-credentials|\.dockercfg|id_(?:rsa|dsa|ecdsa|ed25519)|(?:[^/]*[._-])?(?:secrets?|credentials?|service[._-]?account)(?:[._-][^/]*)?\.(?:json5?|ya?ml|toml|ini|conf|cfg|properties|xml|txt)|credentials)$|(?:^|\/)\.(?:ssh|aws|gnupg|docker|kube)\/|\.(?:env|pem|key|p12|pfx|p8|jks|keystore|kdbx|tfvars|tfstate)$/i;

/** Code that tools write, which repeats keys without using them. */
const GENERATED_FILE = /\.(?:gen|generated)\.(?:d\.)?[a-z]+$/i;

/** Files that never show how a text is used. */
const NOISE_FILE =
  /\.(?:md|mdx|markdown|rst|txt|log|lock|map|snap|svg|css|scss|sass|less|styl|csv|po|pot|xliff?|xlf|arb|resx|strings|xcstrings|stringsdict|ftl|patch|diff|sql|ipynb)$|^\.[^/]+\/.*\.json$|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|composer\.lock)$/i;

/** Source files worth a look when `--extensions` leaves them out. */
const SOURCE_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|xhtml|hbs|handlebars|mustache|ejs|pug|jade|liquid|twig|njk|php|phtml|erb|haml|slim|rb|py|jinja2?|j2|go|tmpl|gohtml|rs|java|kt|kts|swift|mm?|dart|cs|cshtml|razor|ex|exs|heex|eex|elm|scala|qml|lua|cpp|cc|hpp)$/i;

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
  return SENSITIVE_FILE.test(relativePath);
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
    .filter((directory) => directory !== '' && directory !== '.')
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

  return (relativePath) => {
    const isData = DATA_EXTENSION.test(relativePath);
    if (isData && CATALOG_DIRECTORY.test(relativePath)) return true;
    for (let end = relativePath.indexOf('/'); end > 0; end = relativePath.indexOf('/', end + 1)) {
      if (!isTranslationsDir(relativePath.slice(0, end))) continue;
      // `<dir>/en/file.js` and `<dir>/en.js`, but not `<dir>/index.ts`
      const rest = relativePath.slice(end + 1);
      if (isData || /^[a-z]{2,3}(?:[-_][a-z\d]{2,8}){0,2}(?:\/|\.[^/.]+$)/i.test(rest)) return true;
    }
    return false;
  };
}

export function getExtension(relativePath: string): string {
  return /\.[^./]+$/.exec(relativePath)?.[0].toLowerCase() ?? '';
}
