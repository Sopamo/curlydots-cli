import type { TranslateKeysMode } from '../../services/api/translation-keys';

export const MAX_TRANSLATE_KEYS = 100;

export interface TranslateKeysArgs {
  projectUuid: string;
  keys: string[];
  keyIds: string[];
  languages: string[];
  mode: TranslateKeysMode;
  invalidMode?: string;
  optionErrors: string[];
  unknownOptions: string[];
  apiHost?: string;
  apiToken?: string;
  json: boolean;
  help: boolean;
}

const VALID_MODES: ReadonlySet<string> = new Set(['missing_only', 'overwrite_ai']);

function takeOptionValue(
  args: string[],
  index: number,
  option: string,
  optionErrors: string[],
): { value: string | null; nextIndex: number } {
  const next = args[index + 1];
  if (next === undefined || next === '' || next.startsWith('-')) {
    optionErrors.push(`Missing value for option: ${option}`);
    return { value: null, nextIndex: index };
  }

  return { value: next, nextIndex: index + 1 };
}

function addCommaSeparated(
  target: string[],
  raw: string,
  option: string,
  optionErrors: string[],
): void {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    optionErrors.push(`Missing value for option: ${option}`);
    return;
  }
  target.push(...parts);
}

export function parseTranslateKeysArgs(args: string[]): TranslateKeysArgs {
  const result: TranslateKeysArgs = {
    projectUuid: '',
    keys: [],
    keyIds: [],
    languages: [],
    mode: 'missing_only',
    optionErrors: [],
    unknownOptions: [],
    apiHost: undefined,
    apiToken: undefined,
    json: false,
    help: false,
  };

  let positionalOnly = false;
  let i = 0;
  while (i < args.length) {
    const arg = args[i] ?? '';

    if (positionalOnly) {
      if (arg) result.keys.push(arg);
      i += 1;
      continue;
    }

    if (arg === '--') {
      positionalOnly = true;
    } else if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '--project') {
      const taken = takeOptionValue(args, i, arg, result.optionErrors);
      i = taken.nextIndex;
      if (taken.value !== null) result.projectUuid = taken.value;
    } else if (arg === '--key') {
      const taken = takeOptionValue(args, i, arg, result.optionErrors);
      i = taken.nextIndex;
      if (taken.value !== null) result.keys.push(taken.value);
    } else if (arg === '--key-id') {
      const taken = takeOptionValue(args, i, arg, result.optionErrors);
      i = taken.nextIndex;
      if (taken.value !== null) result.keyIds.push(taken.value);
    } else if (arg === '-l' || arg === '--languages' || arg === '--language') {
      const taken = takeOptionValue(args, i, arg, result.optionErrors);
      i = taken.nextIndex;
      if (taken.value !== null) {
        addCommaSeparated(result.languages, taken.value, arg, result.optionErrors);
      }
    } else if (arg === '--retranslate-ai') {
      result.mode = 'overwrite_ai';
    } else if (arg === '--mode') {
      const taken = takeOptionValue(args, i, arg, result.optionErrors);
      i = taken.nextIndex;
      if (taken.value !== null) {
        if (VALID_MODES.has(taken.value)) {
          result.mode = taken.value as TranslateKeysMode;
        } else {
          result.invalidMode = taken.value;
        }
      }
    } else if (arg === '--api-host') {
      const taken = takeOptionValue(args, i, arg, result.optionErrors);
      i = taken.nextIndex;
      if (taken.value !== null) result.apiHost = taken.value;
    } else if (arg === '--api-token') {
      const taken = takeOptionValue(args, i, arg, result.optionErrors);
      i = taken.nextIndex;
      if (taken.value !== null) result.apiToken = taken.value;
    } else if (arg === '--json') {
      result.json = true;
    } else if (arg.startsWith('-')) {
      result.unknownOptions.push(arg);
    } else if (arg) {
      result.keys.push(arg);
    }
    i += 1;
  }

  return result;
}

export function validateTranslateKeysArgs(args: TranslateKeysArgs): string[] {
  const errors: string[] = [];

  for (const optionError of args.optionErrors) {
    errors.push(optionError);
  }

  for (const option of args.unknownOptions) {
    errors.push(`Unknown option: ${option}`);
  }

  if (args.invalidMode !== undefined) {
    errors.push(
      `Invalid --mode value: ${args.invalidMode} (expected missing_only or overwrite_ai)`,
    );
  }

  if (args.keys.length === 0 && args.keyIds.length === 0) {
    errors.push('Specify at least one translation key (positional <key>, --key, or --key-id).');
  } else if (args.keys.length + args.keyIds.length > MAX_TRANSLATE_KEYS) {
    errors.push(`You can translate at most ${MAX_TRANSLATE_KEYS} keys per request.`);
  }

  return errors;
}

export function printTranslateKeysHelp(): void {
  console.log(`
curlydots translations translate - Queue AI batch translations for specific keys

USAGE:
  curlydots translations translate <key> [key...] [options]

OPTIONS:
  --key <key>                    Translation key name to translate (repeatable)
  --key-id <uuid>                Translation key UUID to translate (repeatable)
  -l, --languages <list>         Target language tags/tokens, comma-separated or repeatable
                                 [default: all configured target languages]
  --mode <mode>                  missing_only (default) or overwrite_ai
  --retranslate-ai               Shorthand for --mode overwrite_ai (retranslates existing AI
                                 values while keeping human-edited translations untouched)
  --project <uuid>               Project UUID (optional, falls back to selected project)
  --api-host <url>               API host override (otherwise uses configured apiEndpoint)
  --api-token <token>            API token override
  --json                         Print result as JSON
  -h, --help                     Show this help message
`);
}
