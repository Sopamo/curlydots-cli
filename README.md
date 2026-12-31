# CurlyDots CLI

AI-powered CLI tool for translation management. Extract missing translations, translate using AI, and import translations back into your codebase.

## Features

- **Extract Missing Translations**: Compare source and target language files to identify untranslated keys with code context
- **AI Translation**: Translate missing keys using OpenAI GPT with code and translation context
- **Import Translations**: Import translated CSV back into your translation file structure *(coming soon)*
- **Code Context Collection**: Search codebase for usages of each missing key with surrounding code
- **Translation Context**: Find related translations to help AI understand terminology patterns
- **Pluggable Parsers**: Extensible architecture for different translation file formats

## Installation

```bash
# Global install from npm (recommended)
npm i -g @curlydots/cli

# Verify installation
curlydots --version
```

`@curlydots/cli` is a thin meta package. During install it pulls exactly one
platform package (`@curlydots/cli-<platform>-<arch>`) via `optionalDependencies`
and wires `curlydots` to a native Bun-compiled executable.

### Local Development

```bash
# Clone the repository
git clone <repo-url> curlydots-cli
cd curlydots-cli

# Install dependencies (requires Bun.js)
bun install

# Run the CLI directly from source
bun run src/index.ts --help
```

### Platform Support (Native Bun Executables)

| Platform | Architecture | Status |
|----------|--------------|--------|
| Linux | x64 (`@curlydots/cli-linux-x64`) | Supported |
| Linux | arm64 (`@curlydots/cli-linux-arm64`) | Supported |
| macOS | x64 (`@curlydots/cli-darwin-x64`) | Supported |
| macOS | arm64 (`@curlydots/cli-darwin-arm64`) | Supported |
| Windows | x64 (`@curlydots/cli-win32-x64`) | Supported |
| Windows | arm64 | Not yet supported (`bun-windows-arm64` unavailable as of February 7, 2026) |

## Usage

```bash
curlydots <command> [options]
```

### Commands

| Command | Description |
|---------|-------------|
| `auth login` | Browser-based authentication flow with long polling |
| `auth status` | Display authentication status, expiry, and token source |
| `auth logout` | Revoke current token and clear secure storage |
| `translations initial-import` | One-time onboarding import of existing source and target translations with glossary generation and quality checks |
| `translations push` | Add new source keys. With `--update-changed`, also update changed source texts. Never removes a key |
| `translations sync` | Bring CurlyDots in line with the repository. Without `--translations-dir` it also archives keys that are gone |
| `translations translate` | Queue AI batch translations for specific keys |
| `translations remove` | Permanently delete a translation key from a project |
| `translations status` | Check status of a push request |
| `extract` | Find missing translations with code context and export to CSV |
| `translate` | Translate a CSV file using AI (OpenAI) |
| `import` | Import translated CSV back into translation files |
| `projects select` | Pick which CurlyDots project the CLI should target |

### Authentication Commands

Think of the `auth` commands as the “log in / log out” buttons for the CLI.

1. `curlydots auth login` opens your browser, lets you approve the CLI, and then remembers that approval.
2. `curlydots auth status` tells you whether you are currently signed in and when that access will expire.
3. `curlydots auth logout` forgets the saved access so the computer is safe if you walk away.

The CLI keeps your access token in your operating system’s secure storage. If that isn’t available, it saves an encrypted backup in a hidden `.curlydots` folder in your home directory. You can also provide a token yourself (see the next section) when you automate things like CI jobs.

`curlydots auth status` also tells you where authentication is coming from:

- `environment token (CURLYDOTS_TOKEN)` when `CURLYDOTS_TOKEN` is set.
- `API token from auth.json` when a token is configured in `.curlydots/auth.json`.
- `browser session (keychain)` for normal browser login stored in the OS keychain.
- `browser session (file fallback)` when keychain is unavailable and secure file fallback is used.

### Configuration

Most people can ignore this section. The CLI “just works” once you run `curlydots auth login`.

You can configure the CLI with two files:

- `config.json` for runtime settings (`apiEndpoint`, `frontendUrl`, `debug`, `defaultLocale`)
- `auth.json` for token-based auth overrides (`token`, `authMethod`, `tokenStorage`)

Project selection is stored in:

- Global default: `~/.curlydots/current-project.json`
- Local override (optional): `<project>/.curlydots/current-project.json`

How it works:

- If `<project>/.curlydots/current-project.json` exists, it takes precedence inside that project.
- If no local override exists, the global `~/.curlydots/current-project.json` is used.
- `curlydots projects select` writes to local override when `<project>/.curlydots/` (or the local override file) exists.
- Otherwise, `curlydots projects select` writes to the global file.

Example `current-project.json`:

```json
{
  "projectId": "8fdbf63d-5efe-40fa-8ff7-55eb9fd1f0a0",
  "projectName": "Frontend App",
  "teamName": "Async Avengers"
}
```

Both files support global and per-project locations:

- Global: `~/.curlydots/config.json`, `~/.curlydots/auth.json`
- Project override: `<project>/.curlydots/config.json`, `<project>/.curlydots/auth.json`

Project files override global files when both exist, except for `apiEndpoint`.
Project lookup only walks inside the current git project boundary.

> **Security note (`apiEndpoint`):** `apiEndpoint` is only honored from the global `~/.curlydots/config.json` (or an explicit `--api-host` CLI flag) and is ignored/removed in per-project `<project>/.curlydots/config.json`. Because project config files live inside a repository, allowing them to override the API host would let an untrusted repository redirect CLI authentication tokens (`CURLYDOTS_TOKEN`, `auth.json`, or browser sessions) to an attacker-controlled server.

On first run, the CLI will create global template files automatically if they do not exist.
Each file includes a `schemaVersion` so the CLI can detect outdated/newer config formats.
If a file has a newer schema version than your CLI supports, the CLI will warn you to update.
For supported schema versions, the CLI auto-heals config files by adding missing safe defaults and removing deprecated keys.

Example `config.json`:

```json
{
  "schemaVersion": 1,
  "apiEndpoint": "http://localhost/api",
  "frontendUrl": "http://localhost:5173",
  "debug": true
}
```

Example `auth.json`:

```json
{
  "schemaVersion": 1,
  "token": "sk-your-dashboard-token"
}
```

Environment variables:

| Setting | What it does |
|---------|--------------|
| `CURLYDOTS_TOKEN` | Drop in a pre-made `sk-...` token so the CLI can run without opening a browser. |
| `CURLYDOTS_SOURCE_BRANCH` | The branch a CI job builds, for CI services the CLI does not detect. See [Branches](#branches). |
| `CURLYDOTS_SOURCE_COMMIT` | The commit a CI job builds, when its checkout has no `.git` directory. |

When no custom settings are provided, the CLI follows the normal login flow.

### Global Options

| Option | Short | Description |
|--------|-------|-------------|
| `--help` | `-h` | Show help message |
| `--version` | `-v` | Show version number |

### Projects Command

`curlydots projects select` (or the shortcut `curlydots projects`) is a simple picker for “which project are we working on right now?”

1. The CLI shows all projects you can access, plus the team that owns each one.
2. Your current project has a green dot so you can spot it quickly.
3. Type the number next to a project to switch; the CLI remembers your choice in a small file so it sticks between runs.
   If `<project>/.curlydots/current-project.json` exists, that local file is updated instead of the global one.
4. If CurlyDots removes your access to a project, the CLI forgets it automatically and asks you to choose again.

Using an API token (`CURLYDOTS_TOKEN` or `.curlydots/auth.json`)? You only see the projects that token is allowed to touch. If there is just one, the CLI reminds you to sign in normally so you can switch between multiple projects.

Need a refresher on the available sub-commands? Run `curlydots projects --help` to show the projects picker instructions or `curlydots auth --help` to view the auth namespace commands.

---

## Initial Import Command (Existing Projects)

One-time onboarding command for repositories that already contain target-language translations. It imports source keys and existing translations without overwriting stored wording, generates a project glossary from your established terminology, runs deterministic and high-impact AI quality checks on the imported translations, and auto-translates any remaining missing keys.

Imported translations show the status **Imported** in the admin app and are protected like manual edits: automatic translation keeps them until the source text changes. Translations that already existed keep their wording and status, also when you run the command again.

> Use `translations initial-import` once during onboarding. For day-to-day updates and CI, use `curlydots translations push`.

```bash
curlydots translations initial-import \
  --repo . \
  --translations-dir src/locales \
  --source en \
  --parser json
```

### Options

| Option | Short | Default | Description |
|--------|-------|---------|-------------|
| `--project <uuid>` | | Selected project | Project UUID override |
| `--repo <path>` | | *(required)* | Root path of the repository to scan |
| `--translations-dir <path>` | `-d` | *(required)* | Path inside `--repo` where translation files live (repeatable, supports globs) |
| `--source <lang>` | `-s` | *(required)* | Source language code/folder (e.g. `en`) |
| `--source-formality <value>` | | | `formal`, `informal` or `neutral`. See [Variants of the source language](#variants-of-the-source-language) |
| `--targets <langs>` | `-t` | Auto-discovered | Comma-separated target language codes (e.g. `de,fr`). The folders `de_formal` and `de_informal` mean formal and informal German |
| `--parser <name>` | `-p` | `node-module` | Parser matching your translation file format (e.g. `json`, `node-module`) |
| `--parser-file <path>` | | | Load a custom parser module from file (`.js`/`.ts`) |
| `--extensions <list>` | `-e` | All files | File extensions to search for code context |
| `--api-host <url>` | | Configured endpoint | API host override |
| `--api-token <token>` | | Stored auth | API token override |
| `--batch-size <n>` | | `100` | Upload batch size (`1–500`) |

---

## Extract Command

Find missing translations with code context and export to CSV.

```bash
aitranslate extract <repo-path> [options]
```

### Required Options

| Option | Short | Description |
|--------|-------|-------------|
| `--source <lang>` | `-s` | Source language code (e.g., "en") |
| `--target <lang>` | `-t` | Target language code (e.g., "de") |
| `--translations-dir <path>` | `-d` | Translations directory relative to repo root |

### Optional Options

| Option | Short | Default | Description |
|--------|-------|---------|-------------|
| `--parser <name>` | `-p` | `node-module` | Parser to use |
| `--extensions <list>` | `-e` | `.js,.ts,.jsx,.tsx,.vue,.svelte,.html` | File extensions to search for code context |
| `--output <path>` | `-o` | `missing-translations.csv` | Output CSV path |

### Examples

```bash
# Basic usage
aitranslate extract ./my-project -s en -t de -d src/translations

# Custom output path
aitranslate extract ./my-project -s en -t fr -d locales -o ./reports/missing-fr.csv

# Limit file extensions to search
aitranslate extract ./my-project -s en -t es -d i18n -e .vue,.ts
```

---

## Translate Command

Translate a CSV file using OpenAI. Requires `OPENAI_API_KEY` environment variable.

```bash
aitranslate translate <csv-file> [options]
```

### Options

| Option | Short | Default | Description |
|--------|-------|---------|-------------|
| `--output <path>` | `-o` | `<input>-translated.csv` | Output CSV path |
| `--concurrency <N>` | `-c` | `5` | Parallel API requests (1-20) |
| `--force` | `-f` | | Re-translate all rows (ignore existing translations) |
| `--yes` | `-y` | | Skip confirmation prompt |
| `--traces` | | | Enable reasoning trace logging |

### Examples

```bash
# Basic translation
aitranslate translate missing-translations.csv

# Custom output with higher concurrency
aitranslate translate input.csv --output translated.csv --concurrency 10

# Force re-translate all rows
aitranslate translate input.csv --force --yes

# Enable reasoning traces for debugging
aitranslate translate input.csv --traces
```

---

## Import Command

Import translated CSV back into your translation file structure. This completes the translation workflow by writing AI-translated values back to your translation files.

```bash
aitranslate import <csv-file> [options]
```

### Options

| Option | Short | Description |
|--------|-------|-------------|
| `--translations-dir <path>` | `-d` | Translations directory (required) |
| `--parser <name>` | `-p` | Parser to use (default: node-module) |
| `--help` | `-h` | Show help message |

### Examples

```bash
# Import translations
aitranslate import translated.csv -d src/translations

# With explicit parser
aitranslate import translated.csv -d src/translations -p node-module
```

### Behavior

- **Merges with existing translations**: Existing keys not in the CSV remain unchanged
- **Creates missing files/directories**: New translation files are created as needed
- **Skips empty translations**: Rows with empty `translated_value` are skipped
- **Reports summary**: Shows files created/modified, keys imported, rows skipped

## Translation File Format

The `node-module` parser expects CommonJS module files:

```
translations/
├── en/
│   ├── generic.js    # module.exports = { key: "value" }
│   └── auth.js
└── de/
    ├── generic.js
    └── auth.js
```

Example translation file:

```javascript
// translations/en/generic.js
module.exports = {
  welcome: 'Welcome',
  settings: {
    title: 'Settings',
    notifications: 'Notifications',
  },
};
```

Nested keys are flattened: `settings.title`, `settings.notifications`

---

## Push and Sync

Both commands upload source texts and the places in your code that use them. They differ in what they may change:

| Command | New keys | Changed texts | Keys missing in the files read |
|---------|----------|---------------|--------------------------------|
| `translations push` | Added | Reported, not changed | Stay |
| `translations push --update-changed` | Added | Updated | Stay |
| `translations sync --translations-dir <path>` | Added | Updated | Stay |
| `translations sync` | Added | Updated | **Archived** |
| `translations initial-import` | Added with existing translations | Stay | Stay |

Only a sync **without** `--translations-dir` can archive keys. Any selection makes it partial, even one that covers every translation file.

### Example

CurlyDots has the keys `a`, `b` and `c`. Your `locales/en.json` now changes `a`, keeps `b`, adds `d` and no longer has `c`:

```json
{ "a": "Apricot", "b": "Bread", "d": "Dates" }
```

```bash
# Adds d. Reports that a changed. Leaves b and c alone.
curlydots translations push --project <uuid> --repo . -d locales -s en -p json

# Adds d and updates a. Leaves b and c alone.
curlydots translations push --project <uuid> --repo . -d locales -s en -p json --update-changed

# The same, and also refreshes where each key is used. c stays active.
curlydots translations sync --team <slug> --project <slug> --repo . -d locales -s en -p json
```

> **Warning:** The next command archives `c`, and every other active key that is missing in your saved source paths.

```bash
curlydots translations sync --team <slug> --project <slug> --repo . -s en
```

`-d` also accepts a single source file, such as `-d locales/en/shop.js`, and globs, such as `-d "packages/*/locales"`. Directories that a glob finds but that have no file for the source language are skipped with a warning.

### Save the source paths for a full sync

A full sync reads the paths and the parser saved in the project settings under **Source files**. List every directory that holds source texts. The CLI never guesses them from an earlier command.

You can also save them with the API. The request replaces all project settings, so read them first. It needs a personal access token with full access; a token for CI is refused, because these paths decide which keys a sync may archive.

```bash
SETTINGS="https://api.curlydots.com/api/teams/<team>/projects/<project>/settings"
AUTH="Authorization: Bearer $CURLYDOTS_PERSONAL_TOKEN"

curl -s "$SETTINGS" -H "$AUTH" -H "Accept: application/json" \
  | jq '.data + {source_paths: ["locales", "packages/admin/locales"], source_parser: "json"}' \
  | curl -s -X PUT "$SETTINGS" -H "$AUTH" -H "Accept: application/json" -H "Content-Type: application/json" -d @-
```

A full sync changes nothing at all when a saved path has no source file, a file cannot be parsed, or the settings change while it runs. A file that parses but defines nothing, such as `{}`, is a valid answer: if every file is empty, all keys are archived.

### What happens to archived keys

- They leave the translation list, automatic translation and quality checks, and stop counting toward your plan, at once.
- Exports keep their last text for 90 days by default, so released versions of your app still find it. Change the number of days under **Source files** in the project settings. It applies to keys archived from then on.
- When a key returns to the repository, the next sync restores it with its history and translations, also after the 90 days. A push only reports it.

Files you already downloaded and commits you already merged do not change.

### Unusual definitions

| In your files | Result |
|---------------|--------|
| Empty or blank text for a known key | Warning. The key keeps its text and translations and is not archived |
| Empty or blank text for a new key | Warning. The key is skipped |
| The same key twice with the same text | Warning with both places. Stored once |
| The same key with different texts | Nothing is written. The error shows both places |
| A key your code does not use | Stored, counted as "Without usages" |

### Texts edited in CurlyDots

A source text edited in CurlyDots is an override. It stays until the text in the repository changes:

1. Your repository says "Save", and a translator changes it to "Save now" in CurlyDots.
2. The repository still says "Save": every push and sync keeps "Save now".
3. The repository changes to "Save changes": `push --update-changed` or `sync` makes "Save changes" current. "Save now" stays in the history.

Keys from before CLI 0.2.0 have no recorded repository text, so CurlyDots cannot tell who wrote the current one. The first sync decides once for each of these keys:

- If "Save" and "Save now" mean the same, the repository wins.
- If the meaning may differ, as in "Save" and "Save as draft", the text in CurlyDots stays as an override and the sync warns about it.

Until then, `push --update-changed` reports such keys and leaves them alone.

### Branches

A project that delivers through GitHub accepts uploads only from its source branch, `main` by default. A project that delivers through the CDN accepts every branch.

The CLI reads the branch from the checkout. In a detached checkout, as many CI services create it, the branch comes from GitHub Actions, GitLab CI, CircleCI or Bitbucket. For any other service, set `CURLYDOTS_SOURCE_BRANCH`. Pull requests, tags and contradicting names are refused.

The branch name is reported by the client. It prevents mistakes, but it does not prove where the files came from. Access is decided by your token alone.

### Switch the source language

You change the source language in the project settings. From that moment the project refuses uploads that declare the old one. Nothing else pauses: uploads with the new language work at once.

This example switches from English to German:

```bash
# Before
curlydots translations push --project <uuid> --repo . -d locales -s en -p json

# After
curlydots translations push --project <uuid> --repo . -d locales -s de -p json
```

1. **Stop old jobs.** Queued CI jobs still say `-s en`. They fail without writing anything.
2. **Change `-s` everywhere**: in your CI, your scripts and on your computer. In the CI example below, `--repo . -s en` becomes `--repo . -s de`.
3. **Check that the parser reads the German files.** `-s de` makes the CLI look for `de.json` or `de/` in each directory. CurlyDots compares only the declared language and cannot see that a file still contains English. Check a custom parser and the saved source paths too.
4. **Sync once with `-d`.** A sync with `--translations-dir` never archives a key, and it records your German files as the texts to compare with:

   ```bash
   curlydots translations sync --team <slug> --project <slug> --repo . -d locales -s de -p json
   ```

   Until then, `push --update-changed` reports changed keys and leaves them alone, because CurlyDots has not seen their German text in your repository yet. If the German text in a file differs from the one in CurlyDots, this first sync takes the text from the file when both mean the same. Otherwise it keeps the one in CurlyDots and lists the key.
5. **Turn your usual full sync back on** when the German files contain every key you want to keep. A sync without `-d` archives every other key.

An upload with the old language ends with exit code 1:

```text
Request failed: This upload is declared as English (en), but the source language of this project is German (de).
Nothing was written. Change the command, also in your CI, to --source de, and make sure that the paths and the
parser read the German (de) files.
```

To recover, change `-s`, check the files as in step 3 and run the command again. Start a new CI job instead of repeating the old one, which would use the old workflow file.

### Variants of the source language

A project can use several variants of one language, such as German without a set formality, formal German and informal German. `-s` names the folder, and `--source-formality` names the variant when the folder does not:

| Folder of the source texts | Source language in the project | Arguments |
|----------------------------|--------------------------------|-----------|
| `locales/pt-BR` or `locales/pt_BR` | Brazilian Portuguese | `-s pt-BR` or `-s pt_BR` |
| `locales/de` | Formal German | `-s de --source-formality formal` |
| `locales/de_formal` | Formal German | `-s de_formal` |

`-s de` alone is accepted as long as only one variant of German can be meant. Otherwise the upload is refused and the error shows the arguments to use.

### Recovery

Nothing is written until everything has been uploaded and checked, so a command that fails has changed nothing. Exit code 0 means that everything was written, 1 that nothing was.

- **The connection broke.** Run the command again. If you did not see whether it was completed, add `--idempotency-key` with the operation ID that was printed. A completed upload then returns its result without writing again. In a GitHub project the CLI does this by itself for the same commit.
- **"Another sync changed this project".** A newer upload was faster. Update the checkout to the head of your source branch and run the command again. Do not re-run the old CI job: it would check out the old commit.
- **"Commit … is not newer".** The same, noticed from the Git history. If your checkout is the newest commit, fetch its history, for example with `fetch-depth: 0` in `actions/checkout`.
- **A file cannot be read.** The error names the file and the reason. Fix it and run the command again.

### CI example

```yaml
on:
  push:
    branches: [main]
concurrency: curlydots-sync
jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm install -g @curlydots/cli
      # Archives keys that are gone from the saved source paths.
      - run: curlydots translations sync --team <slug> --project <slug> --repo . -s en
        env:
          CURLYDOTS_TOKEN: ${{ secrets.CURLYDOTS_TOKEN }}
```

### Options

| Option | Command | Description |
|--------|---------|-------------|
| `--project <uuid>` | push | Project UUID (optional if a project is already selected) |
| `--team <slug>`, `--project <slug>` | sync | Team and project slug (required) |
| `--repo <path>` | both | Root of the repository. It is searched for usages, but selects no translation files (required) |
| `--translations-dir <path>`, `-d` | both | Directory or source file inside `--repo`; repeatable, supports globs. Required for push. Makes a sync partial |
| `--source <lang>`, `-s` | both | Source language folder or file name inside each directory, for example `en`. Has to be the source language of the project (required) |
| `--source-formality <value>` | both | `formal`, `informal` or `neutral`. See [Variants of the source language](#variants-of-the-source-language) |
| `--parser <name>`, `-p` | both | `node-module` or `json`. Default: `node-module`; a full sync uses the saved parser |
| `--parser-file <path>` | both | Custom parser module (`.js`/`.ts`). A full sync uses the saved file |
| `--extensions <list>`, `-e` | both | Extensions to search for usages. Default: all files; a full sync uses the saved list |
| `--update-changed` | push | Also update changed source texts and their translations |
| `--batch-size <n>` | push | Keys per request (default: 100) |
| `--idempotency-key <key>` | both | Repeats an upload. Accepts the printed operation ID |
| `--api-host <url>` | both | API host override |
| `--api-token <token>` | both | API token override (optional if logged in) |

`push` looks for its project, config and auth files from the common parent of all `--translations-dir` paths upward. With several directories, put `.curlydots/current-project.json`, `.curlydots/config.json` or `.curlydots/auth.json` at that parent or above it.

### Supported versions

| CLI | CurlyDots server | Result |
|-----|------------------|--------|
| 0.2.0 or newer | With source uploads | Everything on this page |
| 0.2.0 or newer | Older | `push`, `sync` and `initial-import` stop before they write anything |
| 0.1.26 or older | With source uploads, CDN project | `push` and `sync` work as before and never archive |
| 0.1.26 or older | With source uploads, GitHub project | Refused, because these versions do not report their branch |

`--source-formality` needs CLI 0.2.0. Older versions of the CLI declare only the language. They are refused when that could mean several variants, and they also exit with code 0 when they find nothing to upload, whatever the source language is.

## Workflow

The typical translation workflow is:

1. **Extract** - Find missing translations and export to CSV with context
2. **Translate** - Use AI to translate the CSV (or translate manually)
3. **Import** - Import translated CSV back into your translation files

```bash
# Step 1: Extract missing translations
aitranslate extract ./my-app -s en -t de -d src/i18n -o missing.csv

# Step 2: Translate using AI
export OPENAI_API_KEY="your-key"
aitranslate translate missing.csv -o translated.csv

# Step 3: Import translations back (coming soon)
aitranslate import translated.csv -d src/i18n
```

## Output Format

### Extract Output CSV

CSV columns from the `extract` command:

| Column | Description |
|--------|-------------|
| `translation_key` | The missing key path (e.g., `generic.welcome`) |
| `source_value` | Original text in source language |
| `source_language` | Source language code |
| `target_language` | Target language code |
| `code_context` | JSON array of code snippets where the key is used |
| `translation_context` | JSON array of related translations for context |

### Translate Output CSV

The `translate` command adds one column to the CSV:

| Column | Description |
|--------|-------------|
| `translated_value` | AI-generated translation

## Development

```bash
# Run tests
bun test

# Type check
bun run typecheck

# Lint
bun run lint
```

## Adding a Parser

Parsers must return full lookup keys, not leaf keys. For example, values used in code as `i18n.get('users.name')`, `i18n.get('products.name')`, and `i18n.get('admin.products.name')` must be returned as three distinct keys. Do not collapse them to `name`: different texts for one key stop the upload.

The returned map holds one text per key. It cannot show which files were read, or that a key was defined twice. Report both through the callbacks in `options`:

| Callback | When to call it |
|----------|-----------------|
| `onFile(filePath)` | After a file was parsed, also when it defines no key |
| `onDefinition({ filePath, key, value, line })` | For every definition, also repeated and empty ones. Pass `value: null` for a number, `null` or a list. `line` is optional |
| `onError({ filePath, error })` | When a single file cannot be parsed. Throw an error when nothing can be read |

Paths are absolute. A parser without `onFile` and `onDefinition` keeps working for `push` and for a sync with `--translations-dir`. A full sync refuses it, because it could not tell a deleted key from a file that was not read.

1. Create `src/parsers/my-parser.ts`. This one reads `key=value` lines from `<lang>.txt`:

```typescript
import { readFile } from 'node:fs/promises';
import type { Parser } from '../types';

export const myParser: Parser = {
  name: 'my-parser',
  async export(langDir, options) {
    const filePath = `${langDir}.txt`;
    const lines = (await readFile(filePath, 'utf8')).split('\n');
    const texts = new Map<string, string>();

    options?.onFile?.(filePath);
    for (const [index, content] of lines.entries()) {
      const separator = content.indexOf('=');
      if (separator < 1) continue;
      const key = content.slice(0, separator);
      const value = content.slice(separator + 1);
      options?.onDefinition?.({ filePath, key, value, line: index + 1 });
      texts.set(key, value);
    }

    return texts;
  },
  async import(langDir, translations) {
    // Write full lookup keys back to your format.
    return { filesCreated: 0, filesModified: 0, keysWritten: translations.size };
  },
};
```

2. Register in `src/parsers/index.ts`:

```typescript
import { myParser } from './my-parser';
registerParser(myParser);
```

3. Use: `--parser my-parser`

To use a parser without changing the CLI, make it the default export of a `.js` or `.ts` file and pass `--parser-file path/to/parser.ts`. For a full sync, save its path in the project settings under **Source files**.

## License

MIT
