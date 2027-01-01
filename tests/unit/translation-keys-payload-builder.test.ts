import { describe, expect, it } from 'bun:test';
import { buildTranslationKeyPayloads } from '../../src/services/translation-keys/payload-builder';

describe('translation-keys payload-builder', () => {
  it('keeps only the first payload for duplicate translation keys', () => {
    const payloads = buildTranslationKeyPayloads(
      [
        { key: 'common.save', sourceValue: 'Save', contexts: [] },
        { key: 'common.cancel', sourceValue: 'Cancel', contexts: [] },
        { key: 'common.save', sourceValue: 'Save now', contexts: [] },
      ],
      'en',
      '/repo',
    );

    expect(payloads).toEqual([
      {
        translationKey: 'common.save',
        sourceValue: 'Save',
        sourceLanguage: 'en',
        codeContext: [],
      },
      {
        translationKey: 'common.cancel',
        sourceValue: 'Cancel',
        sourceLanguage: 'en',
        codeContext: [],
      },
    ]);
  });

  it('keeps entries with the same leaf name when their full translation keys differ', () => {
    const payloads = buildTranslationKeyPayloads(
      [
        { key: 'users.name', sourceValue: 'Name', contexts: [] },
        { key: 'products.name', sourceValue: 'Name', contexts: [] },
        { key: 'admin.products.name', sourceValue: 'Name', contexts: [] },
      ],
      'en',
      '/repo',
    );

    expect(payloads.map((payload) => payload.translationKey)).toEqual([
      'users.name',
      'products.name',
      'admin.products.name',
    ]);
  });

  it('sends file paths relative to the repository', () => {
    const context = { filePath: '/repo/src/a.ts', lineNumber: 1, snippet: 'x' };
    const [payload] = buildTranslationKeyPayloads(
      [
        {
          key: 'common.save',
          sourceValue: 'Save',
          contexts: [{ ...context, snippetStartLine: 1, snippetEndLine: 1 }],
        },
      ],
      'en',
      '/repo',
    );

    expect(payload?.codeContext).toEqual([
      { ...context, filePath: 'src/a.ts', snippetStartLine: 1, snippetEndLine: 1 },
    ]);
  });
});
