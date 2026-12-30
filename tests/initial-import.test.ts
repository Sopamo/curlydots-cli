import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseInitialImportArgs,
  validateInitialImportArgs,
} from '../src/commands/translations/initial-import-args';
import { uploadInitialImport } from '../src/services/api/translation-keys';
import type { HttpClient } from '../src/services/http/client';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('initial-import args', () => {
  test('parses targets, batch size, and required options', () => {
    const repo = mkdtempSync(join(tmpdir(), 'curlydots-init-import-'));
    tempDirs.push(repo);
    mkdirSync(join(repo, 'locales'), { recursive: true });
    writeFileSync(join(repo, 'locales', 'en.json'), '{}');

    const parsed = parseInitialImportArgs([
      '--project',
      '11111111-1111-1111-1111-111111111111',
      '--repo',
      repo,
      '-d',
      'locales',
      '-s',
      'en',
      '-t',
      'de,fr',
      '-p',
      'json',
      '--batch-size',
      '50',
    ]);

    expect(parsed.source).toBe('en');
    expect(parsed.targets).toEqual(['de', 'fr']);
    expect(parsed.batchSize).toBe(50);
    expect(validateInitialImportArgs(parsed)).toEqual([]);
  });

  test('rejects batch size above 500', () => {
    const repo = mkdtempSync(join(tmpdir(), 'curlydots-init-import-'));
    tempDirs.push(repo);
    mkdirSync(join(repo, 'locales'), { recursive: true });

    const parsed = parseInitialImportArgs([
      '--repo',
      repo,
      '-d',
      'locales',
      '-s',
      'en',
      '--batch-size',
      '501',
    ]);

    expect(validateInitialImportArgs(parsed)).toContain(
      'Batch size must be an integer between 1 and 500',
    );
  });
});

describe('uploadInitialImport', () => {
  test('batches entries and aggregates counts across batches', async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    const fakeClient = {
      post: async (path: string, body: unknown) => {
        calls.push({ path, body });
        const payload = body as { current_batch: number; total_batch: number; entries: unknown[] };
        return {
          data: {
            accepted_keys: payload.entries.length,
            skipped_keys: 0,
            imported_translations: payload.entries.length,
            skipped_translations: 0,
            missing_translations: 1,
            analysis_dispatched: payload.current_batch === payload.total_batch,
          },
        };
      },
    } as unknown as HttpClient;

    const result = await uploadInitialImport(
      fakeClient,
      'proj-uuid',
      'token-123',
      { language: 'en', formality: 'formal' },
      [
        { translationKey: 'a', sourceValue: 'A', translations: { de: 'A-de' } },
        { translationKey: 'b', sourceValue: 'B', translations: { de: 'B-de' } },
        { translationKey: 'c', sourceValue: 'C', translations: { de: 'C-de' } },
      ],
      2,
      undefined,
      { checkout_branch: 'main', ci_branch: null },
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.path).toBe('/api/projects/proj-uuid/translations/initial-import');
    expect(calls[1]?.body).toMatchObject({
      source_language: 'en',
      source_formality: 'formal',
      source: { checkout_branch: 'main', ci_branch: null },
    });
    expect(result.batches).toBe(2);
    expect(result.acceptedKeys).toBe(3);
    expect(result.importedTranslations).toBe(3);
    expect(result.missingTranslations).toBe(2);
    expect(result.analysisDispatched).toBe(true);
  });
});
