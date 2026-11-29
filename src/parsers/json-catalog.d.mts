export function indexCatalog(catalog: Record<string, unknown>): {
  values: Record<string, string>;
  paths: Map<string, string[]>;
};
export function flattenCatalog(catalog: Record<string, unknown>): Record<string, string>;
export function applyCatalogValues(
  existing: Record<string, unknown>,
  entries: Iterable<[string, string]>,
  source?: Record<string, unknown>,
): { catalog: Record<string, unknown>; changedKeys: number };
