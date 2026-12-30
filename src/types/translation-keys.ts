import type { UsageContext } from './index';

export interface TranslationKeyPayload {
  translationKey: string;
  sourceValue: string;
  sourceLanguage: string;
  codeContext: UsageContext[];
}

/** Code usages of a stored key. The source value names the text they belong to; it is never saved. */
export interface TranslationKeyUsagesPayload {
  translationKey: string;
  sourceValue: string;
  codeContext: UsageContext[];
}

export interface ExistingKeysResponse {
  data: {
    keys: string[];
    sourceKeys?: string[];
    sourceValues?: Record<string, string>;
    /** Keys without a usable code usage. Missing on servers that cannot add usages alone. */
    keysMissingUsages?: string[];
  };
}
