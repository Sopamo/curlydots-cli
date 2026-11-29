const unsafeSegments = new Set(['__proto__', 'prototype', 'constructor']);

export function indexCatalog(catalog) {
  const values = {};
  const paths = new Map();
  function visit(value, segments) {
    const key = segments.join('.');
    if (typeof value === 'string') {
      if (!key || Object.hasOwn(values, key)) throw new Error(`Ambiguous translation key: ${key}`);
      values[key] = value;
      paths.set(key, segments);
      return;
    }
    if (!value || typeof value !== 'object')
      throw new Error(`Expected a translation string, array or object at ${key || '<root>'}`);
    if (Array.isArray(value) && value.includes(undefined))
      throw new Error(`Incomplete translation array: ${key}`);
    for (const [segment, child] of Object.entries(value)) {
      if (!segment || unsafeSegments.has(segment))
        throw new Error(`Invalid translation key segment: ${segment}`);
      visit(child, [...segments, segment]);
    }
  }
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog))
    throw new Error('Expected a catalog object');
  visit(catalog, []);
  return { values, paths };
}

export function flattenCatalog(catalog) {
  return indexCatalog(catalog).values;
}

function createTranslatedArray(shape, prefix, incoming, arrayPath = prefix) {
  if (typeof shape === 'string') {
    if (!incoming.has(prefix)) throw new Error(`Incomplete translation array: ${arrayPath}`);
    return incoming.get(prefix);
  }
  if (Array.isArray(shape))
    return shape.map((child, index) =>
      createTranslatedArray(child, `${prefix}.${index}`, incoming, arrayPath),
    );
  return Object.fromEntries(
    Object.entries(shape).map(([segment, child]) => [
      segment,
      createTranslatedArray(child, `${prefix}.${segment}`, incoming, arrayPath),
    ]),
  );
}

export function applyCatalogValues(existing, entries, source = existing) {
  const sourceIndex = indexCatalog(source);
  const existingIndex = indexCatalog(existing);
  const catalog = structuredClone(existing);
  let changedKeys = 0;
  const incoming = new Map(entries);
  for (const [key, value] of incoming) {
    if (typeof value !== 'string') throw new Error(`Invalid translation value for ${key}`);
    const segments = sourceIndex.paths.get(key) || existingIndex.paths.get(key);
    if (!segments) throw new Error(`Unknown translation key: ${key}`);
    if (segments.some((segment) => !segment || unsafeSegments.has(segment)))
      throw new Error(`Invalid translation key: ${key}`);
    if (Object.hasOwn(existingIndex.values, key) && existingIndex.values[key] === value) continue;
    let node = catalog;
    let shape = source;
    for (const [index, segment] of segments.slice(0, -1).entries()) {
      shape = shape?.[segment];
      if (!Object.hasOwn(node, segment))
        node[segment] = Array.isArray(shape)
          ? createTranslatedArray(shape, segments.slice(0, index + 1).join('.'), incoming)
          : {};
      if (!node[segment] || typeof node[segment] !== 'object')
        throw new Error(`Conflicting structure for ${key}`);
      node = node[segment];
    }
    const leaf = segments.at(-1);
    if (Object.hasOwn(node, leaf) && typeof node[leaf] !== 'string')
      throw new Error(`Conflicting structure for ${key}`);
    node[leaf] = value;
    changedKeys++;
  }
  indexCatalog(catalog);
  return { catalog, changedKeys };
}
