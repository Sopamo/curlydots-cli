import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getAvailableParsers, getParser } from '../../parsers';
import { validateSourceFormality } from './source-command';

export interface InitialImportArgs {
  projectUuid?: string;
  repoPath: string;
  translationsDirs: string[];
  source: string;
  sourceFormality?: string;
  targets: string[];
  parser: string;
  parserFile?: string;
  extensions: string[];
  apiHost?: string;
  apiToken?: string;
  batchSize: number;
  rawBatchSize?: string;
  unknownArgs: string[];
  help: boolean;
}

export function parseInitialImportArgs(args: string[]): InitialImportArgs {
  const result: InitialImportArgs = {
    projectUuid: '',
    repoPath: '',
    translationsDirs: [],
    source: '',
    targets: [],
    parser: 'node-module',
    parserFile: undefined,
    extensions: [],
    apiHost: undefined,
    apiToken: undefined,
    batchSize: 100,
    rawBatchSize: undefined,
    unknownArgs: [],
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
      if (val) result.translationsDirs.push(val);
    } else if (arg === '-s' || arg === '--source') {
      result.source = args[++i] || '';
    } else if (arg === '--source-formality') {
      result.sourceFormality = args[++i] || '';
    } else if (arg === '-t' || arg === '--targets') {
      const raw = args[++i] || '';
      result.targets.push(
        ...raw
          .split(',')
          .map((lang) => lang.trim())
          .filter(Boolean),
      );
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
    } else if (arg === '--batch-size') {
      const raw = args[++i] || '';
      result.rawBatchSize = raw;
      result.batchSize = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
    } else if (arg) {
      result.unknownArgs.push(arg);
    }
    i += 1;
  }

  result.targets = Array.from(new Set(result.targets));

  return result;
}

export function validateInitialImportArgs(args: InitialImportArgs): string[] {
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
    errors.push('Missing required option: --translations-dir');
  } else if (args.repoPath) {
    for (const dir of args.translationsDirs) {
      if (dir.includes('*')) continue;
      const translationsPath = join(resolve(args.repoPath), dir);
      if (!existsSync(translationsPath)) {
        errors.push(`Translations directory not found: ${translationsPath}`);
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

  if (args.unknownArgs.length > 0) {
    errors.push(`Unknown argument(s): ${args.unknownArgs.join(', ')}`);
  }

  if (
    (args.rawBatchSize !== undefined && !/^\d+$/.test(args.rawBatchSize)) ||
    !Number.isInteger(args.batchSize) ||
    args.batchSize <= 0 ||
    args.batchSize > 500
  ) {
    errors.push('Batch size must be an integer between 1 and 500');
  }

  return errors;
}

export function printInitialImportHelp(): void {
  console.log(`
curlydots translations initial-import - One-time onboarding import of existing source and target translations

USAGE:
  curlydots translations initial-import [options]

  Use this command once when onboarding an existing project that already has translations.
  It imports existing source and target texts without overwriting stored values, builds a
  project glossary, runs quality checks on the imported translations, and auto-translates
  any remaining missing keys. For day-to-day updates, use "curlydots translations push".
  Imported translations show as "Imported" in the admin app and are protected like manual edits.

OPTIONS:
  --project <uuid>               Project UUID (optional, falls back to selected project)
  --repo <path>                  Path to the root of the app/repository to scan (required)
  -d, --translations-dir <path>  Path inside --repo where translation files live (required, repeatable, supports globs)
  -s, --source <lang>            Source language folder/code inside each translations dir, e.g. en (required)
  --source-formality <value>     formal, informal or neutral. Needed when the project uses several variants of the
                                 source language. The folder names de_formal and de_informal already say it
  -t, --targets <langs>          Comma-separated target language codes, e.g. de,fr (optional; auto-discovered if omitted).
                                 The folder names de_formal and de_informal mean formal and informal German
  -p, --parser <name>            Parser that matches how translations are stored [default: node-module]
  --parser-file <path>           Load parser module from file (.js/.ts)
  -e, --extensions <list>        File extensions to search for code context [default: all files]
  --api-host <url>               API host override (otherwise uses configured apiEndpoint)
  --api-token <token>            API token override
  --batch-size <n>               Upload batch size (1-500) [default: 100]
  -h, --help                     Show this help message

SOURCE LANGUAGE:
  An upload is refused when --source is not the source language of the project. After you switch the source
  language, change --source here and in your CI, and check that the parser reads the files of the new language.

PARSERS:
  ${getAvailableParsers().join(', ') || 'node-module'}
`);
}
