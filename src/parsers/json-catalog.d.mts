export function indexCatalog(catalog: Record<string, unknown>): {
  values: Record<string, string>;
  paths: Map<string, string[]>;
  skipped: string[];
};
export function listDefinitions(
  text: string,
): Array<{ key: string; value: string | null; line: number }>;
export function applyCatalogValues(
  existing: Record<string, unknown>,
  entries: Iterable<[string, string]>,
  source?: Record<string, unknown>,
): { catalog: Record<string, unknown>; changedKeys: number };
