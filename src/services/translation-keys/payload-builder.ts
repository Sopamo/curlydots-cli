import { realpathSync } from 'node:fs';
import { relative } from 'node:path';
import type { UsageContext } from '../../types';
import type { TranslationKeyPayload } from '../../types/translation-keys';

export interface KeyWithContext {
  key: string;
  sourceValue: string;
  contexts: UsageContext[];
}

/** Paths relative to the repository say the same on every machine and contain no user names. */
function toRepositoryPath(context: UsageContext, repoPath: string): UsageContext {
  const filePath = relative(repoPath, context.filePath).replaceAll('\\', '/');
  return { ...context, filePath: filePath || context.filePath };
}

/** Git reports files below the real path, which differs when the repository is a symlink. */
function resolveRepositoryPath(repoPath: string, keys: KeyWithContext[]): string {
  const [context] = keys.flatMap((entry) => entry.contexts.slice(0, 1));
  if (!context || !relative(repoPath, context.filePath).startsWith('..')) return repoPath;
  try {
    return realpathSync(repoPath);
  } catch {
    return repoPath;
  }
}

export function buildTranslationKeyPayloads(
  keys: KeyWithContext[],
  sourceLanguage: string,
  repoPath: string,
): TranslationKeyPayload[] {
  const basePath = resolveRepositoryPath(repoPath, keys);
  const seenKeys = new Set<string>();
  const payloads: TranslationKeyPayload[] = [];

  for (const entry of keys) {
    if (seenKeys.has(entry.key)) {
      continue;
    }

    seenKeys.add(entry.key);
    payloads.push({
      translationKey: entry.key,
      sourceValue: entry.sourceValue,
      sourceLanguage,
      codeContext: entry.contexts.map((context) => toRepositoryPath(context, basePath)),
    });
  }

  return payloads;
}
