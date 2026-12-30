const unsafeSegments = new Set(['__proto__']);

export function indexCatalog(catalog) {
  const values = {};
  const paths = new Map();
  const skipped = [];
  function visit(value, segments) {
    const key = segments.join('.');
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      skipped.push(key);
      return;
    }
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
  return { values, paths, skipped };
}

// Reads the text of a valid JSON catalog instead of the parsed object, which has lost repeated keys and lines.
export function listDefinitions(text) {
  const definitions = [];
  const tokens = [];
  let currentLine = 1;
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+|\n/g)) {
    if (token === '\n') currentLine++;
    else tokens.push({ token, line: currentLine });
  }
  let position = 0;
  function visit(segments) {
    const { token, line } = tokens[position++];
    if (token !== '{' && token !== '[') {
      const value = token.startsWith('"') ? JSON.parse(token) : null;
      definitions.push({ key: segments.join('.'), value, line });
      return;
    }
    for (let index = 0; !['}', ']'].includes(tokens[position].token); index++) {
      let segment = String(index);
      if (token === '{') {
        segment = JSON.parse(tokens[position].token);
        position += 2;
      }
      if (!segment || unsafeSegments.has(segment))
        throw new Error(`Invalid translation key segment: ${segment}`);
      visit([...segments, segment]);
      if (tokens[position].token === ',') position++;
    }
    position++;
  }
  if (tokens[0]?.token !== '{') throw new Error('Expected a catalog object');
  visit([]);
  return definitions;
}

function createTranslatedArray(shape, prefix, incoming, arrayPath = prefix) {
  if (typeof shape === 'string') {
    if (!incoming.has(prefix)) throw new Error(`Incomplete translation array: ${arrayPath}`);
    return incoming.get(prefix);
  }
  if (shape === null || typeof shape !== 'object') return shape;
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
    const sourcePath = sourceIndex.paths.get(key);
    const segments = sourcePath || existingIndex.paths.get(key);
    if (!segments) throw new Error(`Unknown translation key: ${key}`);
    if (segments.some((segment) => !segment || unsafeSegments.has(segment)))
      throw new Error(`Invalid translation key: ${key}`);
    if (Object.hasOwn(existingIndex.values, key) && existingIndex.values[key] === value) continue;
    let node = catalog;
    let shape = sourcePath ? source : existing;
    for (const [index, segment] of segments.slice(0, -1).entries()) {
      shape = shape[segment];
      if (!Object.hasOwn(node, segment))
        node[segment] = Array.isArray(shape)
          ? createTranslatedArray(shape, segments.slice(0, index + 1).join('.'), incoming)
          : {};
      if (
        !node[segment] ||
        typeof node[segment] !== 'object' ||
        Array.isArray(node[segment]) !== Array.isArray(shape)
      )
        throw new Error(`Conflicting structure for ${key}`);
      node = node[segment];
    }
    const leaf = segments.at(-1);
    if (Object.hasOwn(node, leaf) && node[leaf] !== null && typeof node[leaf] !== 'string')
      throw new Error(`Conflicting structure for ${key}`);
    node[leaf] = value;
    changedKeys++;
  }
  indexCatalog(catalog);
  return { catalog, changedKeys };
}
