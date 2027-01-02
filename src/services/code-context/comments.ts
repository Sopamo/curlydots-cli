export type Range = [start: number, end: number];

const HASH_COMMENTS = new Set(['.py', '.rb', '.php', '.yaml', '.yml', '.sh', '.ex', '.exs']);
const NO_SLASH_COMMENTS = new Set(['.py', '.rb', '.yaml', '.yml', '.html', '.htm', '.ex', '.exs']);

/** Comments mention keys without showing how the text is used. */
export function findCommentRanges(content: string, extension: string): Range[] {
  const sources = ['<!--[\\s\\S]*?-->', '\\{\\{--[\\s\\S]*?--\\}\\}'];
  if (!NO_SLASH_COMMENTS.has(extension)) {
    // Requires a boundary in front, so that globs and URLs in strings are not comments.
    sources.push('(?<![^\\s{}();,])/\\*[\\s\\S]*?\\*/', '(?<![^\\s{}();,])//[^\\n]*');
  }
  if (HASH_COMMENTS.has(extension)) sources.push('(?<=^[ \\t]*|\\s)#(?![{\\[])[^\\n]*');
  const ranges: Range[] = [];
  for (const match of content.matchAll(new RegExp(sources.join('|'), 'gm'))) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

export function isInRanges(ranges: Range[], offset: number): boolean {
  return findRange(ranges, offset) !== undefined;
}

export function findRange(ranges: Range[], offset: number): Range | undefined {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const [start, end] = ranges[middle] ?? [0, 0];
    if (offset < start) high = middle - 1;
    else if (offset >= end) low = middle + 1;
    else return [start, end];
  }
  return undefined;
}
