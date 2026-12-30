const COUNT_LABELS: Record<string, string> = {
  files: 'Files read',
  added: 'Added',
  changed: 'Changed',
  skipped: 'Skipped',
  unchanged: 'Unchanged',
  archived: 'Archived',
  restored: 'Restored',
  adopted_from_repository: 'Repository text adopted',
  kept_as_override: 'Kept as override',
  duplicates: 'Defined more than once',
  blank: 'Without text',
  missing_usages: 'Without usages',
};

/** Lists every count, also zeros: "Archived: 0" is an answer. */
export function formatSourceResult(counts: Record<string, number>): string {
  return Object.entries(COUNT_LABELS)
    .map(([name, label]) => `${label}: ${counts[name] ?? 0}`)
    .join('\n');
}
