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
| `translations push` | Upload new keys and add missing code usages to stored keys |
| `translations sync` | Upload new and changed source texts and refresh the code usages of all keys |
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

Environment variable support is limited to authentication tokens:

| Setting | What it does |
|---------|--------------|
| `CURLYDOTS_TOKEN` | Drop in a pre-made `sk-...` token so the CLI can run without opening a browser. |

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
| `--targets <langs>` | `-t` | Auto-discovered | Comma-separated target language codes (e.g. `de,fr`) |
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

## Translations Push Command

Upload new translation keys with their source texts and code usages. Stored keys without a usage get the ones the CLI finds, see [Code usages](#code-usages). Stored texts only change with `--update-changed`, see [Changed source texts](#changed-source-texts).

```bash
curlydots translations push --project <uuid> --repo <path> --translations-dir <path> --source <lang> --parser <name>
```

`--repo` means the root folder of the app you want to scan. For example, if your project lives in `/Users/you/my-app`, then `--repo /Users/you/my-app`.

`--translations-dir` is the folder inside that repo where your translation files live. For example, if your files are in `/Users/you/my-app/src/locales/en`, then use `--repo /Users/you/my-app --translations-dir src/locales` and `--source en`.

Config caveat: `translations push` resolves project, config, and auth files from the common ancestor of all resolved `--translations-dir` paths. With one directory, a repo-root `.curlydots` folder is still found because lookup walks upward. With multiple directories, put shared `.curlydots/current-project.json`, `.curlydots/config.json`, or `.curlydots/auth.json` at their common parent, or any parent above it, so one project/config applies to the whole push.

### Options

| Option | Description |
|--------|-------------|
| `--project <uuid>` | Project UUID (optional if a project is already selected) |
| `--repo <path>` | Path to the root of the app/repository to scan for code usage and translation folders (required) |
| `--translations-dir <path>` | Path inside `--repo` where translation files live; repeatable and can use globs (required) |
| `--source <lang>` | Source language folder/code inside each translations directory, for example `en` (required) |
| `--parser <name>` | Parser that matches how your translations are stored, for example `node-module` (default: node-module) |
| `--api-host <url>` | API host (default: https://curlydots.com) |
| `--api-token <token>` | API token override (optional if logged in) |
| `--extensions <list>` | Comma-separated extensions to scan (default: all files) |
| `--batch-size <n>` | Upload batch size (default: 100) |
| `--update-changed` | Also upload changed source texts and update their translations |

### Changed source texts

A normal push uploads new keys only. If a source text differs from the one stored in CurlyDots, the push leaves it alone and reports how many texts changed.

With `--update-changed`, the push also uploads changed texts. CurlyDots then revises their translations in every language, including ones edited by hand, and stays close to the existing wording.

All branches share the same translations. Use the flag only on the branch your translations follow, usually in CI after a merge to `main`. On a feature branch or an outdated checkout it would replace the current texts with unmerged or old ones.

## Code usages

`translations push`, `translations sync` and `translations initial-import` search your repository for the places that use each key. CurlyDots shows them to translators in the editor and uses them when it translates the key.

| Command | Source texts | Code usages |
|---------|--------------|-------------|
| `translations push` | Adds new keys. Reports changed texts and leaves them alone. | Adds them to new keys and to stored keys that have none |
| `translations push --update-changed` | Adds new keys and updates changed texts | Same, and replaces them for changed texts |
| `translations sync` | Adds new keys and updates changed texts | Replaces them for every key. Usages that are gone from the code are removed. |
| `translations initial-import` | Adds keys and existing translations, never overwrites | Adds them to keys without context |

None of these commands removes keys. Adding or replacing usages never changes a text and never starts a translation. A key whose text differs from the stored one gets no usages from a plain push, because they belong to the new text.

### What leaves your repository

For each usage, the CLI uploads the path relative to `--repo`, the line number, and the matching line with up to 15 lines before and after it. A snippet has at most 5,000 characters and a key at most 10 usages. No other code is uploaded.

The CLI skips files that Git ignores, binary files, generated bundles, `node_modules`, `dist`, `build` and `.curlydots`. It also skips the translation files, because an entry such as `"save": "Save"` does not show where the text appears. `--extensions .vue,.ts` limits the search to these files.

### Keys without a usage

A usage must contain the whole key, for example `t('orders.title')`. The search cannot find a key your code builds at runtime, such as ``t(`status.${name}`)``. That is not an error: the key is uploaded and translated as usual, and you can edit it. The next push looks for it again.

If the CLI cannot read a file, it names the file and continues. A sync then leaves all stored usages as they are. With `--extensions`, a sync does not remove usages, because it searched only part of the code.

### Example

An imported key has no usage yet. A push has no text to upload and only adds the usage:

```
$ curlydots translations push --repo . --translations-dir src/i18n --source en --parser json
✔ [OK] Server has 5 existing keys
ℹ [INFO] Searching code usages of 0 new keys and 5 existing keys without usages...
✔ [OK] Found usages of 3/5 keys
✔ [OK] Added code usages to 3 existing keys. Their texts and translations stay as they are.
```

Older CurlyDots servers cannot add usages to stored keys. The push says so and does everything else.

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

Parsers must return full lookup keys, not leaf keys. For example, values used in code as `i18n.get('users.name')`, `i18n.get('products.name')`, and `i18n.get('admin.products.name')` must be returned as three distinct keys. Do not collapse them to `name`, because CurlyDots de-duplicates uploads by the final `translationKey` string.

1. Create `src/parsers/my-parser.ts`:

```typescript
import type { Parser } from '../types';

export const myParser: Parser = {
  name: 'my-parser',
  async export(langDir: string): Promise<Map<string, string>> {
    // Parse your format and return full lookup key-value pairs.
    return new Map([
      ['users.name', 'Name'],
      ['products.name', 'Name'],
    ]);
  },
  async import(langDir: string, translations: Map<string, string>) {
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

## License

MIT
