import { plural } from '../../utils/plural';
import type { MissingContext, MissingContextReason } from './search';

interface ReportEntry {
  key: string;
  contexts: unknown[];
  isDynamic?: boolean;
  missing?: MissingContext;
}

export interface ContextReport {
  summary: string;
  /** One line per reason, most frequent first. */
  details: string[];
}

const MAX_EXAMPLES = 3;
const MAX_EXAMPLE_LENGTH = 60;

const HOME_ASSISTANT_KEY =
  /^(?:config|options|config_subentries|entity|entity_component|services|issues|exceptions|selector|device_automation)\./;

const REASONS: Record<MissingContextReason, string> = {
  'other-extension': 'only used in files that --extensions leaves out',
  'tests-or-comments': 'only found in tests or comments',
  ambiguous: 'common words that the code also uses for other things',
  'not-found': 'not found in the code, so they may be unused or assembled at runtime',
};

function shorten(key: string): string {
  const line = key.replace(/\s+/g, ' ');
  return line.length > MAX_EXAMPLE_LENGTH ? `${line.slice(0, MAX_EXAMPLE_LENGTH)}…` : line;
}

/** Explains how many keys got code context, and why the others did not. */
export function createContextReport(entries: ReportEntry[]): ContextReport {
  const missing = entries.filter(({ contexts }) => contexts.length === 0);
  const found = entries.length - missing.length;
  const dynamic = entries.filter((entry) => entry.isDynamic && entry.contexts.length > 0).length;
  const percentage = entries.length === 0 ? 100 : Math.floor((100 * found) / entries.length);

  const groups = new Map<MissingContextReason, ReportEntry[]>();
  for (const entry of missing) {
    const reason = entry.missing?.reason ?? 'not-found';
    const group = groups.get(reason);
    if (group) group.push(entry);
    else groups.set(reason, [entry]);
  }

  const details = [...groups]
    .sort(([, a], [, b]) => b.length - a.length)
    .map(([reason, group]) => {
      const extensions = [...new Set(group.map((entry) => entry.missing?.extension))].filter(
        Boolean,
      );
      const suffix = extensions.length > 0 ? ` (${extensions.sort().join(', ')})` : '';
      const examples = group.slice(0, MAX_EXAMPLES).map(({ key }) => shorten(key));
      const more = group.length > examples.length ? ', …' : '';
      return `${group.length} ${REASONS[reason]}${suffix}: ${examples.join(', ')}${more}`;
    });

  const byConvention = missing.filter(({ key }) => HOME_ASSISTANT_KEY.test(key)).length;
  if (byConvention >= 10 && byConvention > entries.length / 2) {
    details.push(
      'These look like Home Assistant keys. Home Assistant derives them from entity and step names, so they do not appear in the code.',
    );
  }

  return {
    summary: `Found code context for ${found} of ${entries.length} ${plural(entries.length, 'key')} (${percentage}%)${
      dynamic > 0 ? `, ${dynamic} of them assembled at runtime` : ''
    }`,
    details,
  };
}
