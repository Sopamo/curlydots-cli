import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getAvailableParsers, getParser } from '../../parsers';
import { validateIdempotencyKey, validateSourceFormality } from './source-command';

export interface SyncArgs {
  teamSlug: string;
  projectSlug: string;
  repoPath: string;
  /** Empty for a full sync, which uses the saved source paths. */
  translationsDirs: string[];
  source: string;
  sourceFormality?: string;
  /** Undefined unless passed: a full sync then uses the saved parser. */
  parser?: string;
  parserFile?: string;
  extensions: string[];
  apiHost: string;
  apiToken?: string;
  idempotencyKey?: string;
  help: boolean;
}

export function parseSyncArgs(args: string[]): SyncArgs {
  const { values } = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      team: { type: 'string' },
      project: { type: 'string' },
      repo: { type: 'string' },
      'translations-dir': { type: 'string', short: 'd', multiple: true },
      source: { type: 'string', short: 's' },
      'source-formality': { type: 'string' },
      parser: { type: 'string', short: 'p' },
      'parser-file': { type: 'string' },
      extensions: { type: 'string', short: 'e' },
      'api-host': { type: 'string' },
      'api-token': { type: 'string' },
      'idempotency-key': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  return {
    teamSlug: values.team ?? '',
    projectSlug: values.project ?? '',
    repoPath: values.repo ?? '',
    translationsDirs: values['translations-dir'] ?? [],
    source: values.source ?? '',
    sourceFormality: values['source-formality'],
    parser: values.parser || undefined,
    parserFile: values['parser-file'],
    extensions: (values.extensions ?? '')
      .split(',')
      .map((ext) => ext.trim())
      .filter(Boolean),
    apiHost: values['api-host'] ?? '',
    apiToken: values['api-token'],
    idempotencyKey: values['idempotency-key'],
    help: values.help ?? false,
  };
}

export function validateSyncArgs(args: SyncArgs): string[] {
  const errors: string[] = [];

  if (!args.teamSlug) {
    errors.push('Missing required option: --team');
  }

  if (!args.projectSlug) {
    errors.push('Missing required option: --project');
  }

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

  for (const path of args.translationsDirs) {
    // An unset variable in a script must not turn a selection into a full sync.
    if (!path.trim()) {
      errors.push('Missing required value for --translations-dir');
    } else if (args.repoPath && !path.includes('*')) {
      const translationsPath = resolve(args.repoPath, path);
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
  } else if (args.parser !== undefined && !getParser(args.parser)) {
    errors.push(`Unknown parser: ${args.parser} (available: ${getAvailableParsers().join(', ')})`);
  }

  errors.push(...validateIdempotencyKey(args.idempotencyKey));

  return errors;
}

export function printSyncHelp(): void {
  console.log(`
curlydots translations sync - Bring CurlyDots in line with the source texts of the repository

USAGE:
  curlydots translations sync [options]                             Full sync of the saved source paths
  curlydots translations sync --translations-dir <path> [options]   Partial sync of a selection

WHAT IT CHANGES:
  Both add new keys, update changed texts and usages, and restore archived keys that are back.

  WARNING: A full sync also archives every active key that is missing in the saved source paths.
  Archived keys are no longer translated and no longer count toward your plan. Exports keep their last
  text for 90 days by default. Set the paths, the parser and the days in the project settings under
  "Source files". A full sync changes nothing when a saved path has no source files, or when a file
  cannot be read.

  A partial sync never archives a key, even if the selection contains every translation file.

OPTIONS:
  --team <slug>                  Team slug (required)
  --project <slug>               Project slug (required)
  --repo <path>                  Repository root. It does not select anything (required)
  -d, --translations-dir <path>  Sync only this directory or source file (repeatable, supports globs)
  -s, --source <lang>            Source language folder/code inside each translations dir, e.g. en (required)
  --source-formality <value>     formal, informal or neutral. Needed when the project uses several variants of the
                                 source language. The folder names de_formal and de_informal already say it
  -p, --parser <name>            Parser to use [default: node-module, or the saved parser in a full sync]
  --parser-file <path>           Load parser module from file (.js/.ts) [default: the saved file in a full sync]
  -e, --extensions <list>        File extensions to search for usages [default: all files, or the saved ones in a full sync]
  --api-host <url>               API host [default: CLI config]
  --api-token <token>            API token override
  --idempotency-key <key>        Repeat a sync whose result you did not receive. Accepts the printed operation ID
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
  1  Nothing was written. If another sync was faster, update the checkout and run the command again

PARSERS:
  ${getAvailableParsers().join(', ') || 'node-module'}
`);
}
