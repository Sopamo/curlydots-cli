# CurlyDots CLI

Push your app's texts to [CurlyDots](https://curlydots.com) from your terminal or CI. CurlyDots translates them with the code around each key as context, then delivers the results through its CDN or a GitHub pull request.

[Documentation](https://docs.curlydots.com) · [Quickstart](https://docs.curlydots.com/getting-started/quickstart/) · [Pricing](https://curlydots.com/pricing)

## Quick start

You need a [CurlyDots account](https://app.curlydots.com/signup) and a project.

```bash
npm i -g --allow-scripts=@curlydots/cli @curlydots/cli

curlydots auth login
curlydots projects select

# Run from your repository root
curlydots translations push --repo . --translations-dir src/locales --source en --parser json
```

If your app already has translations, run [`translations initial-import`](#initial-import-command-existing-projects) once instead of the first push.

## Features

- **Push and sync:** upload new source texts together with the code that uses them
- **Initial import:** bring in existing translations, generate a glossary and check their quality
- **CI-friendly:** authenticate with an API token instead of a browser
- **Any file format:** built-in `json` and `node-module` parsers, or your own [parser file](https://docs.curlydots.com/cli/parsers/)
- **Local CSV workflow:** `extract`, `translate` and `import` work without a CurlyDots account, using your own OpenAI API key

## Installation

```bash
# Global install from npm (recommended)
npm i -g --allow-scripts=@curlydots/cli @curlydots/cli

# Verify installation
curlydots --version
```

`@curlydots/cli` is a thin meta package. During install it pulls exactly one
platform package (`@curlydots/cli-<platform>-<arch>`) via `optionalDependencies`
and wires `curlydots` to a native Bun-compiled executable.

### Local Development

```bash
# Clone the repository
git clone https://github.com/curlydotshq/curlydots-cli.git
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
| `translations push` | Push translation JSON payload with context to backend |
| `translations sync` | Sync the full default-language key set with CurlyDots |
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
curlydots extract <repo-path> [options]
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
curlydots extract ./my-project -s en -t de -d src/translations

# Custom output path
curlydots extract ./my-project -s en -t fr -d locales -o ./reports/missing-fr.csv

# Limit file extensions to search
curlydots extract ./my-project -s en -t es -d i18n -e .vue,.ts
```

---

## Translate Command

Translate a CSV file using OpenAI. Requires `OPENAI_API_KEY` environment variable.

```bash
curlydots translate <csv-file> [options]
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
curlydots translate missing-translations.csv

# Custom output with higher concurrency
curlydots translate input.csv --output translated.csv --concurrency 10

# Force re-translate all rows
curlydots translate input.csv --force --yes

# Enable reasoning traces for debugging
curlydots translate input.csv --traces
```

---

## Import Command

Import translated CSV back into your translation file structure. This completes the translation workflow by writing AI-translated values back to your translation files.

```bash
curlydots import <csv-file> [options]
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
curlydots import translated.csv -d src/translations

# With explicit parser
curlydots import translated.csv -d src/translations -p node-module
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

Upload new translation keys to the backend, including code context and default language values. Existing keys are only updated with `--update-changed`, see [Changed source texts](#changed-source-texts).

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
| `--api-host <url>` | API host (default: the configured `apiEndpoint`, `https://api.curlydots.com/api`) |
| `--api-token <token>` | API token override (optional if logged in) |
| `--extensions <list>` | Comma-separated extensions to scan (default: all files) |
| `--batch-size <n>` | Upload batch size (default: 100) |
| `--update-changed` | Also upload changed source texts and update their translations |

### Code context

`push`, `sync` and `initial-import` search the repository for the code that uses each text, and report how many keys got context:

```
Found code context for 1205 of 1320 keys (91%), 74 of them assembled at runtime
  101 not found in the code, so they may be unused or assembled at runtime: …
  14 only used in files that --extensions leaves out (.php): …
```

- **Leave `--extensions` out** unless you need to restrict the search. Translation files, tests, comments and generated files are skipped anyway.
- Ignored files, symbolic links, dotfiles and files that usually hold secrets, such as `.env`, `auth.json` or `*.pem`, are never read.
- The search understands other spellings of a key (`a|b`, `ns:key`), plural forms, key prefixes (`useTranslations('members')`), generated accessors (`context.t.someKey`) and keys assembled at runtime (``t(`errors.${code}`)``).
- It learns how your project writes its keys: starts of keys that the code leaves out (`t('open')` for `translation.menu.open`), helpers that add them (``const say = (key) => t(`alerts.${key}`)``), and source texts used instead of keys.
- Common words such as `close` only count inside translation calls. The search learns from your project which functions those are.
- Keys that a framework derives by convention, as in Home Assistant integrations, do not appear in the code and get no context.

### Changed source texts

A normal push uploads new keys only. If a source text differs from the one stored in CurlyDots, the push leaves it alone and reports how many texts changed.

With `--update-changed`, the push also uploads changed texts. CurlyDots then revises their translations in every language, including ones edited by hand, and stays close to the existing wording.

All branches share the same translations. Use the flag only on the branch your translations follow, usually in CI after a merge to `main`. On a feature branch or an outdated checkout it would replace the current texts with unmerged or old ones.

## Local CSV Workflow

Without a CurlyDots account, you can translate files locally:

1. **Extract** - Find missing translations and export to CSV with context
2. **Translate** - Use AI to translate the CSV (or translate manually)
3. **Import** - Import translated CSV back into your translation files

```bash
# Step 1: Extract missing translations
curlydots extract ./my-app -s en -t de -d src/i18n -o missing.csv

# Step 2: Translate using AI
export OPENAI_API_KEY="your-key"
curlydots translate missing.csv -o translated.csv

# Step 3: Import translations back
curlydots import translated.csv -d src/i18n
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
| `translated_value` | AI-generated translation |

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

## Issues, not pull requests

Please [open an issue](../../issues) for bugs, questions and ideas. We do not accept pull requests or other code contributions.

## License

[MIT](LICENSE)
