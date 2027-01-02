export type Range = [start: number, end: number];

const HASH_COMMENTS = new Set(['.py', '.rb', '.yaml', '.yml', '.sh', '.ex', '.exs']);
const NO_SLASH_COMMENTS = new Set(['.py', '.rb', '.yaml', '.yml', '.html', '.htm', '.ex', '.exs']);

/** Comments mention keys without showing how the text is used. */
export function findCommentRanges(content: string, extension: string): Range[] {
  const sources: string[] = [];
  // Without an end, every start would be followed to the end of the file.
  if (content.includes('-->')) sources.push('<!--[\\s\\S]*?-->');
  if (content.includes('--}}')) sources.push('\\{\\{--[\\s\\S]*?--\\}\\}');
  if (!NO_SLASH_COMMENTS.has(extension)) {
    // Requires a boundary in front, so that globs and URLs in strings are not comments.
    if (content.includes('*/')) sources.push('(?<![^\\s{}();,])/\\*[\\s\\S]*?\\*/');
    sources.push('(?<![^\\s{}();,])//[^\\n]*');
  }
  if (HASH_COMMENTS.has(extension)) sources.push('(?<=^[ \\t]*|\\s)#(?![{\\[])[^\\n]*');
  // Templates have colors and links as well: `style="color: #333"`.
  if (extension === '.php') sources.push('(?<=^[ \\t]*)#(?![{\\[])[^\\n]*');
  const ranges: Range[] = [];
  if (sources.length === 0) return ranges;
  for (const match of content.matchAll(new RegExp(sources.join('|'), 'gm'))) {
    ranges.push([match.index, match.index + match[0].length]);
  }
  return ranges;
}

/** Replaces the comments with spaces, so that offsets stay the same. */
export function maskRanges(content: string, ranges: Range[]): string {
  let result = '';
  let end = 0;
  for (const [start, next] of ranges) {
    result += content.slice(end, start) + content.slice(start, next).replace(/[^\n]/g, ' ');
    end = next;
  }
  return result + content.slice(end);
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
