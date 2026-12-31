export interface RemoveKeyArgs {
  projectUuid: string;
  key?: string;
  keyId?: string;
  extraKeys: string[];
  extraKeyIds: string[];
  optionErrors: string[];
  unknownOptions: string[];
  apiHost?: string;
  apiToken?: string;
  json: boolean;
  help: boolean;
}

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

export function parseRemoveKeyArgs(args: string[]): RemoveKeyArgs {
  const result: RemoveKeyArgs = {
    projectUuid: '',
    key: undefined,
    keyId: undefined,
    extraKeys: [],
    extraKeyIds: [],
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
      if (arg) {
        if (result.key === undefined) {
          result.key = arg;
        } else {
          result.extraKeys.push(arg);
        }
      }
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
      if (taken.value !== null) {
        if (result.key === undefined) {
          result.key = taken.value;
        } else {
          result.extraKeys.push(taken.value);
        }
      }
    } else if (arg === '--key-id') {
      const taken = takeOptionValue(args, i, arg, result.optionErrors);
      i = taken.nextIndex;
      if (taken.value !== null) {
        if (result.keyId === undefined) {
          result.keyId = taken.value;
        } else {
          result.extraKeyIds.push(taken.value);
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
      if (result.key === undefined) {
        result.key = arg;
      } else {
        result.extraKeys.push(arg);
      }
    }
    i += 1;
  }

  return result;
}

export function validateRemoveKeyArgs(args: RemoveKeyArgs): string[] {
  const errors: string[] = [];

  for (const optionError of args.optionErrors) {
    errors.push(optionError);
  }

  for (const option of args.unknownOptions) {
    errors.push(`Unknown option: ${option}`);
  }

  if (args.extraKeys.length > 0 || args.extraKeyIds.length > 0) {
    errors.push('Remove accepts only one translation key at a time.');
  }

  if (args.key && args.keyId) {
    errors.push('Specify either a key name or --key-id, not both.');
  } else if (!args.key && !args.keyId) {
    errors.push('Specify a translation key to remove (<key>, --key, or --key-id).');
  }

  return errors;
}

export function printRemoveKeyHelp(): void {
  console.log(`
curlydots translations remove - Permanently delete a translation key from a project

USAGE:
  curlydots translations remove <key> [options]

OPTIONS:
  --key <key>                    Exact translation key name to delete
  --key-id <uuid>                Translation key UUID to delete (mutually exclusive with <key>)
  --project <uuid>               Project UUID (optional, falls back to selected project)
  --api-host <url>               API host override (otherwise uses configured apiEndpoint)
  --api-token <token>            API token override
  --json                         Print result as JSON
  -h, --help                     Show this help message
`);
}
