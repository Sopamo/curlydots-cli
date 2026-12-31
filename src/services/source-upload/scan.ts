import { readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { Glob } from 'bun';
import type { Parser } from '../../types';

export interface SourceDefinition {
  key: string;
  file: string;
  line: number | null;
  value: string | null;
}

/** Everything read from the translation files, with paths relative to the repository. */
export interface SourceScan {
  /** Each requested path with the files found under it. */
  paths: Array<{ path: string; files: string[] }>;
  definitions: SourceDefinition[];
  errors: Array<{ file: string; reason: string }>;
  /** Pattern matches without a file for the source language. */
  skippedDirectories: string[];
  /** Whether the parser named every file and definition, as a full sync needs. */
  reportsFiles: boolean;
}

interface DirectoryScan {
  files: Set<string>;
  definitions: SourceDefinition[];
  errors: SourceScan['errors'];
  reportsFiles: boolean;
}

interface Target {
  directory: string;
  /** Set when a single file was selected instead of a directory. */
  file?: string;
}

const MAX_REASON_LENGTH = 500;

export async function scanSource(options: {
  parser: Parser;
  repoPath: string;
  paths: string[];
  language: string;
}): Promise<SourceScan> {
  const { parser, paths, language } = options;
  const root = realpathSync(options.repoPath);
  const scan: SourceScan = {
    paths: [],
    definitions: [],
    errors: [],
    skippedDirectories: [],
    reportsFiles: true,
  };
  // Two paths can lead to the same directory, whose definitions still count once.
  const directories = new Map<string, DirectoryScan>();
  const selectedFiles = new Set<string>();
  const errors = new Set<SourceScan['errors'][number]>();

  for (const requestedPath of new Set(paths)) {
    const isPattern = requestedPath.includes('*');
    const path = isPattern ? requestedPath : toRepositoryPath(root, resolve(root, requestedPath));
    const files = new Set<string>();
    const targets = isPattern
      ? await matchPattern(root, requestedPath, language)
      : [toTarget(root, path, language)];

    if (targets.length === 0) {
      errors.add({ file: path, reason: 'Nothing matches this pattern.' });
    }

    for (const target of targets) {
      if (typeof target === 'string') {
        errors.add({ file: path, reason: target });
        continue;
      }
      if (isPattern && !hasLanguage(join(root, target.directory), language)) {
        scan.skippedDirectories.push(target.directory);
        continue;
      }

      let directory = directories.get(target.directory);
      if (!directory) {
        directory = await scanDirectory(parser, root, target.directory, language);
        directories.set(target.directory, directory);
        scan.reportsFiles &&= directory.reportsFiles;
      }

      const { file } = target;
      if (file === undefined) {
        for (const name of directory.files) files.add(name);
        for (const definition of directory.definitions) selectedFiles.add(definition.file);
        for (const error of directory.errors) errors.add(error);
      } else if (directory.files.has(file)) {
        files.add(file);
        selectedFiles.add(file);
      } else {
        const languageName = join(target.directory, language).replaceAll('\\', '/');
        const known = directory.errors.find((error) => [file, languageName].includes(error.file));
        // "locales/en/*.js" also matches an index.js, which is no translation file.
        if (!known && isPattern && directory.reportsFiles) continue;
        errors.add(
          known ?? {
            file,
            reason: directory.reportsFiles
              ? `The parser "${parser.name}" does not read this file.`
              : `The parser "${parser.name}" does not name the files it reads, so only a whole directory can be selected.`,
          },
        );
      }
    }

    scan.paths.push({ path, files: [...files].sort() });
  }

  scan.definitions = [...directories.values()]
    .flatMap(({ definitions }) => definitions)
    .filter(({ file }) => selectedFiles.has(file));
  scan.errors = [...errors];

  return scan;
}

async function scanDirectory(
  parser: Parser,
  root: string,
  directory: string,
  language: string,
): Promise<DirectoryScan> {
  const languagePath = join(root, directory, language);
  const languageName = toRepositoryPath(root, languagePath);
  const files = new Set<string>();
  const definitions: SourceDefinition[] = [];
  const errors: SourceScan['errors'] = [];
  const toName = (filePath: string) => toRepositoryPath(root, resolve(root, filePath));

  let texts: Map<string, string>;
  try {
    texts = await parser.export(languagePath, {
      onFile: (filePath) => files.add(toName(filePath)),
      onDefinition: ({ filePath, key, value, line }) =>
        definitions.push({
          key,
          file: toName(filePath),
          line: line ?? null,
          value: typeof value === 'string' ? value : null,
        }),
      onError: ({ filePath, error }) =>
        errors.push({ file: toName(filePath), reason: describeError(root, error) }),
    });
  } catch (error) {
    return {
      files: new Set(),
      definitions: [],
      errors: [...errors, { file: languageName, reason: describeError(root, error) }],
      reportsFiles: files.size > 0,
    };
  }

  // A parser from before the callbacks only returns the texts, so its directory stands in for the files.
  const reportsFiles = texts.size === 0 || (files.size > 0 && definitions.length > 0);
  if (definitions.length === 0) {
    for (const [key, value] of texts) {
      definitions.push({
        key,
        file: languageName,
        line: null,
        value: typeof value === 'string' ? value : null,
      });
    }
  }

  // Without this check a full sync would archive keys the parser forgot to report.
  const reportedKeys = new Set(definitions.map(({ key }) => key));
  const unreported = [...texts.keys()].find((key) => !reportedKeys.has(key));
  if (unreported !== undefined) {
    errors.push({
      file: languageName,
      reason: `The parser "${parser.name}" returned the key "${unreported}" without calling onDefinition for it.`,
    });
  }

  return { files, definitions, errors, reportsFiles };
}

/** Directories and source files that match. Installed packages have catalogs of their own. */
async function matchPattern(root: string, pattern: string, language: string): Promise<Target[]> {
  const matches: string[] = [];
  for await (const match of new Glob(pattern).scan({ cwd: root, onlyFiles: false })) {
    if (pattern.includes('node_modules') || !match.split(/[\\/]/).includes('node_modules')) {
      matches.push(match.replaceAll('\\', '/'));
    }
  }

  return matches
    .sort()
    .map((match) => toTarget(root, match, language))
    .filter((target) => typeof target !== 'string');
}

/** The existing directories the paths lead to, to find the configuration closest to them. */
export async function resolveTranslationDirectories(
  repoPath: string,
  paths: string[],
  language: string,
): Promise<string[]> {
  const targets = await Promise.all(
    paths.map((path) =>
      path.includes('*')
        ? matchPattern(repoPath, path, language)
        : [toTarget(repoPath, path, language)],
    ),
  );

  return targets
    .flat()
    .flatMap((target) => (typeof target === 'string' ? [] : [resolve(repoPath, target.directory)]));
}

/** @returns the reason as text when the path cannot be read */
function toTarget(root: string, path: string, language: string): Target | string {
  const stats = statSync(resolve(root, path), { throwIfNoEntry: false });
  if (!stats) return 'This path does not exist.';
  if (stats.isDirectory()) return { directory: path };

  // "locales/en/shop.js" and "locales/en.json" both belong to the translations directory "locales".
  const segments = path.replaceAll('\\', '/').split('/');
  const position = segments.findLastIndex(
    (segment, index) =>
      segment === language || (index === segments.length - 1 && segment.startsWith(`${language}.`)),
  );
  if (position === -1) return `This file does not belong to the source language "${language}".`;

  return { directory: segments.slice(0, position).join('/') || '.', file: path };
}

function hasLanguage(directory: string, language: string): boolean {
  return readdirSync(directory).some(
    (name) => name === language || name.startsWith(`${language}.`),
  );
}

export function toRepositoryPath(root: string, absolutePath: string): string {
  return relative(root, absolutePath).replaceAll('\\', '/') || '.';
}

function describeError(root: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replaceAll(`${root}/`, '').slice(0, MAX_REASON_LENGTH);
}

/**
 * Matches the translation files themselves, in every language. A key is always found in the files that
 * define it, which says nothing about whether the application uses it.
 */
export function catalogFileMatcher(
  definitions: Array<{ file: string }>,
  language: string,
): (file: string) => boolean {
  const quote = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [...new Set(definitions.map(({ file }) => file))].map((file) => {
    const segments = file.split('/');
    const position = segments.findLastIndex(
      (segment) => segment === language || segment.startsWith(`${language}.`),
    );
    return segments
      .map((segment, index) =>
        index === position ? `[^/]+${quote(segment.slice(language.length))}` : quote(segment),
      )
      .join('/');
  });
  if (patterns.length === 0) return () => false;
  const matcher = new RegExp(`^(?:${patterns.join('|')})$`);

  return (file) => matcher.test(file);
}
