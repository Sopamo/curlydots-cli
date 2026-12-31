import packageJson from '../../package.json' with { type: 'json' };
import { authLoginCommand } from '../commands/auth/login';
import { authLogoutCommand } from '../commands/auth/logout';
import { authStatusCommand } from '../commands/auth/status';
import { runExtract } from '../commands/extract';
import { importCommand } from '../commands/import';
import { printProjectsHelp, projectsCommand } from '../commands/projects';
import { translateCommand } from '../commands/translate';
import { runTranslationsInitialImport } from '../commands/translations/initial-import';
import { runTranslationsPush } from '../commands/translations/push';
import { runTranslationsRemove } from '../commands/translations/remove';
import { runTranslationsStatus } from '../commands/translations/status';
import { runTranslationsSync } from '../commands/translations/sync';
import { runTranslationsTranslate } from '../commands/translations/translate';
import { globalLogger } from '../utils/logger';

export type CommandHandler = (args: string[]) => Promise<void>;

function isHelpFlag(value: string | undefined): boolean {
  return value === '-h' || value === '--help';
}

function printAuthNamespaceHelp(): void {
  globalLogger.info(`
Usage:
  curlydots auth <command> [--help]

Commands:
  login   Authenticate via browser
  logout  Remove stored credentials locally
  status  Display stored authentication info

Examples:
  curlydots auth login
  curlydots auth status
`);
}

async function handleAuthNamespace(args: string[]): Promise<void> {
  if (args.length === 0 || args.some(isHelpFlag)) {
    printAuthNamespaceHelp();
    return;
  }

  globalLogger.error(`Unknown auth subcommand: ${args[0]}`);
  printAuthNamespaceHelp();
  process.exitCode = 1;
}

async function handleProjectsNamespace(args: string[]): Promise<void> {
  if (args.length === 0 || args.some(isHelpFlag)) {
    printProjectsHelp();
    return;
  }

  globalLogger.error(`Unknown projects command: ${args[0]}`);
  printProjectsHelp();
  process.exitCode = 1;
}

const commandMap: Record<string, CommandHandler> = {
  extract: async (args) => runExtract(args),
  translate: async (args) => translateCommand(args),
  import: async (args) => importCommand(args),
  'projects select': async (args) => projectsCommand(args),
  projects: async (args) => handleProjectsNamespace(args),
  auth: async (args) => handleAuthNamespace(args),
  'auth login': async (args) => authLoginCommand(args),
  'auth logout': async (args) => authLogoutCommand(args),
  'auth status': async (args) => authStatusCommand(args),
  'translations initial-import': async (args) => runTranslationsInitialImport(args),
  'translations push': async (args) => runTranslationsPush(args),
  'translations sync': async (args) => runTranslationsSync(args),
  'translations translate': async (args) => runTranslationsTranslate(args),
  'translations remove': async (args) => runTranslationsRemove(args),
  'translations status': async (args) => runTranslationsStatus(args),
};

function normalizeCommand(args: string[]): { key: string; rest: string[] } {
  const [first, second, ...rest] = args;
  if (!first) {
    return { key: '', rest: [] };
  }

  const combined = second ? `${first} ${second}` : first;
  if (commandMap[combined]) {
    return { key: combined, rest };
  }

  return { key: first, rest: [second, ...rest].filter((part): part is string => Boolean(part)) };
}

function printHelp() {
  globalLogger.info(`
CurlyDots CLI

Usage:
  curlydots <command> [options]

Commands:
  auth login             Authenticate via browser
  auth logout            Remove stored credentials locally
  auth status            Display stored authentication info
  projects               List available projects
  translations initial-import  One-time onboarding import of existing translations
  translations push      Add new source keys; --update-changed also updates texts. Never removes keys
  translations sync      Sync all saved source paths and archive missing keys, or sync a selection
  translations translate Queue AI batch translations for specific keys
  translations remove    Permanently delete a translation key from a project
  translations status    Check translation push status
  extract                Find missing translations
  translate              Translate CSV using AI
  import                 Import translated CSV
`);
}

function printVersion() {
  console.log(`curlydots CLI v${packageJson.version}`);
}

export async function runCli(argv: string[]): Promise<void> {
  const [firstArg] = argv;

  if (!firstArg || firstArg === '-h' || firstArg === '--help') {
    printHelp();
    return;
  }

  if (firstArg === '-v' || firstArg === '--version') {
    printVersion();
    return;
  }

  const { key, rest } = normalizeCommand(argv);
  const handler = commandMap[key];

  if (!handler) {
    globalLogger.error(`Unknown command: ${key || firstArg}`);
    printHelp();
    process.exitCode = 1;
    return;
  }

  await handler(rest);
}
