import { describe, expect, it } from 'bun:test';
import { createContextReport } from '../../../../src/services/code-context/report';

describe('createContextReport', () => {
  it('only has a summary when every key has context', () => {
    expect(createContextReport([{ key: 'a', contexts: [{}] }])).toEqual({
      summary: 'Found code context for 1 of 1 key (100%)',
      details: [],
    });
  });

  it('groups keys without context by reason', () => {
    const report = createContextReport([
      { key: 'a', contexts: [{}], isDynamic: true },
      { key: 'b', contexts: [], missing: { reason: 'other-extension', extension: '.php' } },
      ...['c', 'd', 'e', 'f'].map((key) => ({
        key,
        contexts: [],
        missing: { reason: 'not-found' as const },
      })),
    ]);
    expect(report.summary).toBe(
      'Found code context for 1 of 6 keys (16%), 1 of them assembled at runtime',
    );
    expect(report.details).toEqual([
      '4 not found in the code, so they may be unused or assembled at runtime: c, d, e, …',
      '1 only used in files that --extensions leaves out (.php): b',
    ]);
  });

  it('explains Home Assistant keys', () => {
    const entries = Array.from({ length: 12 }, (_, i) => ({
      key: `entity.sensor.s${i}.name`,
      contexts: [],
    }));
    expect(createContextReport(entries).details.at(-1)).toContain('Home Assistant');
    expect(createContextReport(entries.slice(0, 5)).details.join()).not.toContain('Home Assistant');
  });
});
