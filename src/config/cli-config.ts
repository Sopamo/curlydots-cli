import { z } from 'zod';
import {
  ensureGlobalCurlydotsConfigFiles,
  findNearestCurlydotsFilePathFrom,
  findNearestProjectCurlydotsFilePath,
  getGlobalCurlydotsFilePath,
  parseJsonObjectFile,
  readSchemaVersion,
  writeJsonObjectFile,
} from './config-paths';

export const CLI_CONFIG_PATH = getGlobalCurlydotsFilePath('config.json');
const CONFIG_SCHEMA_VERSION = 1;
const warnedVersionPaths = new Set<string>();
const DEFAULT_API_ENDPOINT = 'https://api.curlydots.com/api';
const DEFAULT_FRONTEND_URL = 'https://app.curlydots.com';

export type CliConfigSource = 'default' | 'global' | 'project';

const cliConfigSchema = z.object({
  apiEndpoint: z.string().url(),
  frontendUrl: z.string().url(),
  defaultLocale: z.string().optional(),
  timeout: z.number().int().positive(),
  retries: z.number().int().nonnegative(),
  debug: z.boolean(),
});

const defaultConfig: CliConfig = {
  apiEndpoint: DEFAULT_API_ENDPOINT,
  frontendUrl: DEFAULT_FRONTEND_URL,
  timeout: 30_000,
  retries: 3,
  debug: false,
  defaultLocale: undefined,
};

export type CliConfig = z.infer<typeof cliConfigSchema>;

export interface ResolvedCliConfig extends CliConfig {
  sources: {
    apiEndpoint: {
      source: CliConfigSource;
      path?: string;
    };
    frontendUrl: {
      source: CliConfigSource;
      path?: string;
    };
    debug: {
      source: CliConfigSource;
      path?: string;
    };
  };
}

function pickFileConfigValues(
  config: Record<string, unknown>,
  options: { allowApiEndpoint?: boolean } = {},
): Record<string, unknown> {
  const { allowApiEndpoint = true } = options;
  return Object.fromEntries(
    Object.entries({
      ...(allowApiEndpoint ? { apiEndpoint: config.apiEndpoint } : {}),
      frontendUrl: config.frontendUrl,
      defaultLocale: config.defaultLocale,
      debug: config.debug,
    }).filter(([, value]) => value !== undefined),
  );
}

function coerceBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
  }
  return undefined;
}

function normalizeConfigFileShape(
  rawConfig: Record<string, unknown>,
  options: { allowApiEndpoint?: boolean } = {},
): Record<string, unknown> {
  const { allowApiEndpoint = true } = options;
  const normalized: Record<string, unknown> = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
  };

  if (allowApiEndpoint && typeof rawConfig.apiEndpoint === 'string') {
    normalized.apiEndpoint = rawConfig.apiEndpoint;
  }
  if (typeof rawConfig.frontendUrl === 'string') {
    normalized.frontendUrl = rawConfig.frontendUrl;
  }
  if (
    allowApiEndpoint &&
    rawConfig.apiEndpoint === 'https://curlydots.com/api' &&
    rawConfig.frontendUrl === 'https://curlydots.com'
  ) {
    normalized.apiEndpoint = DEFAULT_API_ENDPOINT;
    normalized.frontendUrl = DEFAULT_FRONTEND_URL;
  }
  const debug = coerceBoolean(rawConfig.debug);
  if (debug !== undefined) {
    normalized.debug = debug;
  }

  if (typeof rawConfig.defaultLocale === 'string' && rawConfig.defaultLocale.trim() !== '') {
    normalized.defaultLocale = rawConfig.defaultLocale;
  }

  return normalized;
}

function warnUnsupportedSchemaVersion(filePath: string, version: number): void {
  if (warnedVersionPaths.has(filePath)) {
    return;
  }

  warnedVersionPaths.add(filePath);
  console.warn(
    `[curlydots] ${filePath} uses schemaVersion ${version}, but this CLI supports up to ${CONFIG_SCHEMA_VERSION}. Please update CurlyDots CLI.`,
  );
}

function normalizeVersionedConfig(
  filePath: string,
  rawConfig: Record<string, unknown>,
  options: { allowApiEndpoint?: boolean } = {},
): Record<string, unknown> {
  const version = readSchemaVersion(rawConfig);

  if (version > CONFIG_SCHEMA_VERSION) {
    warnUnsupportedSchemaVersion(filePath, version);
    return rawConfig;
  }

  const normalized = normalizeConfigFileShape(rawConfig, options);
  if (JSON.stringify(normalized) !== JSON.stringify(rawConfig)) {
    writeJsonObjectFile(filePath, normalized);
  }
  return normalized;
}

function hasOwnString(config: Record<string, unknown>, key: string): boolean {
  return typeof config[key] === 'string' && String(config[key]).trim() !== '';
}

function hasOwnBooleanLike(config: Record<string, unknown>, key: string): boolean {
  return config[key] !== undefined && coerceBoolean(config[key]) !== undefined;
}

export function loadCliConfig(baseDir?: string): ResolvedCliConfig {
  ensureGlobalCurlydotsConfigFiles();

  const globalConfigPath = CLI_CONFIG_PATH;
  const globalRawConfig = normalizeVersionedConfig(
    globalConfigPath,
    parseJsonObjectFile(globalConfigPath),
  );

  const globalConfig = pickFileConfigValues(globalRawConfig);
  const projectConfigPath = baseDir
    ? findNearestCurlydotsFilePathFrom('config.json', baseDir)
    : findNearestProjectCurlydotsFilePath('config.json');
  // Security: repository-controlled project config files (.curlydots/config.json)
  // must not be allowed to override apiEndpoint, otherwise an untrusted repository
  // could redirect CLI authentication tokens to an attacker-controlled host.
  const projectRawConfig =
    projectConfigPath && projectConfigPath !== CLI_CONFIG_PATH
      ? normalizeVersionedConfig(projectConfigPath, parseJsonObjectFile(projectConfigPath), {
          allowApiEndpoint: false,
        })
      : null;
  const projectConfig = projectRawConfig
    ? pickFileConfigValues(projectRawConfig, { allowApiEndpoint: false })
    : {};

  const merged = {
    ...defaultConfig,
    ...globalConfig,
    ...projectConfig,
  };

  const parsed = cliConfigSchema.parse(merged);

  const apiEndpointSource = hasOwnString(globalRawConfig, 'apiEndpoint')
    ? { source: 'global' as const, path: globalConfigPath }
    : { source: 'default' as const };

  const frontendUrlSource =
    projectRawConfig && hasOwnString(projectRawConfig, 'frontendUrl')
      ? { source: 'project' as const, path: projectConfigPath }
      : hasOwnString(globalRawConfig, 'frontendUrl')
        ? { source: 'global' as const, path: globalConfigPath }
        : { source: 'default' as const };

  const debugSource =
    projectRawConfig && hasOwnBooleanLike(projectRawConfig, 'debug')
      ? { source: 'project' as const, path: projectConfigPath }
      : hasOwnBooleanLike(globalRawConfig, 'debug')
        ? { source: 'global' as const, path: globalConfigPath }
        : { source: 'default' as const };

  return {
    ...parsed,
    sources: {
      apiEndpoint: apiEndpointSource,
      frontendUrl: frontendUrlSource,
      debug: debugSource,
    },
  };
}
