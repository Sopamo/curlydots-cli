import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getAvailableParsers, getParser } from '../../parsers';
import { validateIdempotencyKey, validateSourceFormality } from './source-command';

export interface PushArgs {
  projectUuid?: string;
  repoPath: string;
  translationsDirs: string[];
  source: string;
  sourceFormality?: string;
  parser: string;
  parserFile?: string;
  extensions: string[];
  apiHost?: string;
  apiToken?: string;
  batchSize: number;
  updateChanged: boolean;
  idempotencyKey?: string;
  help: boolean;
}

// When empty, include all file extensions during context search.
const includeExtensions: string[] = [];

export function parsePushArgs(args: string[]): PushArgs {
  const result: PushArgs = {
    projectUuid: '',
    repoPath: '',
    translationsDirs: [],
    source: '',
    parser: 'node-module',
    parserFile: undefined,
    extensions: [...includeExtensions],
    apiHost: undefined,
    apiToken: undefined,
    batchSize: 100,
    updateChanged: false,
    help: false,
  };

  let i = 0;
  while (i < args.length) {
    const arg = args[i];

    if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '--project') {
      result.projectUuid = args[++i] || '';
    } else if (arg === '--repo') {
      result.repoPath = args[++i] || '';
    } else if (arg === '-d' || arg === '--translations-dir') {
      const val = args[++i] || '';
      result.translationsDirs.push(val);
    } else if (arg === '-s' || arg === '--source') {
      result.source = args[++i] || '';
    } else if (arg === '--source-formality') {
      result.sourceFormality = args[++i] || '';
    } else if (arg === '-p' || arg === '--parser') {
      result.parser = args[++i] || 'node-module';
    } else if (arg === '--parser-file') {
      result.parserFile = args[++i] || '';
    } else if (arg?.startsWith('--parser-file=')) {
      result.parserFile = arg.slice('--parser-file='.length);
    } else if (arg === '-e' || arg === '--extensions') {
      const extString = args[++i] || '';
      result.extensions = extString
        .split(',')
        .map((ext) => ext.trim())
        .filter(Boolean);
    } else if (arg === '--api-host') {
      result.apiHost = args[++i] || result.apiHost;
    } else if (arg === '--api-token') {
      result.apiToken = args[++i] || '';
    } else if (arg === '--update-changed') {
      result.updateChanged = true;
    } else if (arg === '--idempotency-key') {
      result.idempotencyKey = args[++i] || '';
    } else if (arg === '--batch-size') {
      result.batchSize = Number.parseInt(args[++i] || '100', 10);
    }
    i += 1;
  }

  return result;
}

export function validatePushArgs(args: PushArgs): string[] {
  const errors: string[] = [];

  if (!args.repoPath) {
    errors.push('Missing required option: --repo');
  } else {
    const resolvedPath = resolve(args.repoPath);
    if (!existsSync(resolvedPath)) {
      errors.push(`Repository path does not exist: ${resolvedPath}`);
    }
  }

  if (!args.source) {
    errors.push('Missing required option: --source');
  }
  errors.push(...validateSourceFormality(args.sourceFormality));

  if (args.translationsDirs.length === 0) {
    // The user is using --translation-dir which is repeatable, hence the difference in pluralization.
    errors.push('Missing required option: --translations-dir');
  } else if (args.translationsDirs.includes('')) {
    errors.push('Missing required value for --translations-dir');
  } else if (args.repoPath) {
    for (const dir of args.translationsDirs) {
      // Skip glob patterns — they'll be resolved at runtime
      if (dir.includes('*')) continue;
      const translationsPath = join(resolve(args.repoPath), dir);
      if (!existsSync(translationsPath)) {
        errors.push(`Translations directory or file not found: ${translationsPath}`);
      }
    }
  }

  if (args.parserFile !== undefined) {
    if (!args.parserFile.trim()) {
      errors.push('Missing required value for --parser-file');
    } else {
      const resolvedParserFile = resolve(args.parserFile);
      if (!existsSync(resolvedParserFile)) {
        errors.push(`Parser file not found: ${resolvedParserFile}`);
      }
    }
  } else if (!getParser(args.parser)) {
    errors.push(`Unknown parser: ${args.parser} (available: ${getAvailableParsers().join(', ')})`);
  }

  if (!Number.isFinite(args.batchSize) || args.batchSize <= 0) {
    errors.push('Batch size must be a positive integer');
  }

  errors.push(...validateIdempotencyKey(args.idempotencyKey));

  return errors;
}

export function printPushHelp(): void {
  console.log(`
curlydots translations push - Add new source keys and, on request, update changed source texts

A push never removes a key, even when it reads every translation file.
Only "curlydots translations sync" without --translations-dir archives keys that are gone.

USAGE:
  curlydots translations push [options]

WHAT IT CHANGES:
  push                    Adds new keys with their usages. Reports changed texts, but skips them.
  push --update-changed   Also updates changed source texts and their translations.

OPTIONS:
  --project <uuid>               Project UUID (optional, falls back to selected project)
  --repo <path>                  Path to the root of the app/repository to scan (required)
  -d, --translations-dir <path>  Path inside --repo where translation files live, or a single source file (required, repeatable, supports globs)
  -s, --source <lang>            Source language folder/code inside each translations dir, e.g. en (required)
  --source-formality <value>     formal, informal or neutral. Needed when the project uses several variants of the
                                 source language. The folder names de_formal and de_informal already say it
  -p, --parser <name>            Parser that matches how translations are stored, e.g. node-module [default: node-module]
  --parser-file <path>           Load parser module from file (.js/.ts)
  -e, --extensions <list>        File extensions to search for usages [default: all files]
  --api-host <url>               API host override (otherwise uses configured apiEndpoint)
  --api-token <token>            API token override
  --batch-size <n>               Keys per request [default: 100]
  --update-changed               Also update changed source texts and their translations.
                                 Use it only on the branch your translations follow, e.g. main
  --idempotency-key <key>        Repeat an upload whose result you did not receive. Accepts the printed operation ID
  -h, --help                     Show this help message

SOURCE LANGUAGE:
  An upload is refused when --source is not the source language of the project. After you switch the source
  language, change --source here and in your CI, and check that the parser reads the files of the new language.

BRANCHES:
  A project that delivers through GitHub only accepts its source branch, main by default. The branch comes
  from the checkout and from GitHub Actions, GitLab CI, CircleCI or Bitbucket. Elsewhere, set
  CURLYDOTS_SOURCE_BRANCH. A CDN project accepts every branch.

EXIT CODES:
  0  Everything was written, or there was nothing to write
  1  Nothing was written

PARSERS:
  ${getAvailableParsers().join(', ') || 'node-module'}
`);
}
