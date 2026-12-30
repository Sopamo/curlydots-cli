import type { UsageContext } from '../../types';
import type { TranslationSyncKeyPayload } from '../../types/translation-sync';

export interface SyncKeyWithContext {
  key: string;
  sourceValue: string;
  contexts: UsageContext[];
}

export function formatUsageContexts(contexts: UsageContext[]): string {
  if (contexts.length === 0) {
    return '';
  }

  return contexts
    .map((context) =>
      [
        `File: ${context.filePath}`,
        `Line: ${context.lineNumber}`,
        `Snippet lines: ${context.snippetStartLine}-${context.snippetEndLine}`,
        'Snippet:',
        context.snippet,
      ].join('\n'),
    )
    .join('\n\n---\n\n');
}

/**
 * The server replaces the usages of every key that has a context and removes them when it is
 * empty. After a scan that missed files, no key has one, so the stored usages stay.
 */
export function buildTranslationSyncPayloads(
  keys: SyncKeyWithContext[],
  scan: { failed: boolean; partial: boolean },
): TranslationSyncKeyPayload[] {
  const removeMissing = !scan.partial && keys.some((entry) => entry.contexts.length > 0);

  return keys.map((entry) => ({
    key: entry.key,
    default_value: entry.sourceValue,
    ...(!scan.failed && (entry.contexts.length > 0 || removeMissing)
      ? { context: formatUsageContexts(entry.contexts) }
      : {}),
  }));
}
