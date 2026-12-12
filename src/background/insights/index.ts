import { lookupWordOffline } from '../../shared/db/index.ts';
import type { LuminaSettings, WordInsightsResult } from '../../shared/types/index.ts';
import { executeTranslation } from '../providers/index.ts';

function isSingleEnglishWord(text: string): boolean {
  return /^[A-Za-z][A-Za-z'-]{1,34}$/.test(text.trim());
}

/**
 * Fetches rich dictionary insights (US/UK phonetics, POS, Collins/Oxford, etymology, mnemonic, examples).
 * Prioritizes IndexedDB offline dictionary (with transparent alphabetical shard fallback);
 * optionally enriches missing etymology/mnemonic using the user's configured LLM.
 */
export async function fetchWordInsights(
  rawWord: string,
  settings: LuminaSettings,
  enrichWithAi = false,
): Promise<WordInsightsResult | null> {
  const clean = rawWord.trim();
  if (!isSingleEnglishWord(clean)) return null;

  const offline = await lookupWordOffline(clean);
  const baseResult: WordInsightsResult | null = offline
    ? {
        word: clean,
        canonical: offline.canonical,
        source: 'offline',
        phoneticUs: offline.record.phoneticUs || offline.record.phonetic,
        phoneticUk: offline.record.phoneticUk || offline.record.phonetic,
        pos: offline.record.pos,
        translation: offline.record.translation,
        definition: offline.record.definition,
        tag: offline.record.tag,
        collins: offline.record.collins,
        oxford: offline.record.oxford,
        exchange: offline.record.exchange,
        etymology: offline.record.etymology,
        mnemonic: offline.record.mnemonic,
        examples: offline.record.examples,
        cognates: offline.record.cognates,
      }
    : null;

  if (!enrichWithAi) {
    return baseResult;
  }

  // Enrich only if etymology/mnemonic is missing and an LLM provider is configured
  const needsAi = !baseResult || (!baseResult.etymology && !baseResult.mnemonic);
  const hasLlmKey =
    (settings.provider === 'deepseek' && Boolean(settings.apiKeys.deepseek)) ||
    (settings.provider === 'qwen' && Boolean(settings.apiKeys.qwen)) ||
    (settings.provider === 'gemini' && Boolean(settings.apiKeys.gemini)) ||
    (settings.provider === 'custom-openai' && Boolean(settings.customOpenAi.baseUrl));

  if (!needsAi || !hasLlmKey) {
    return baseResult;
  }

  try {
    const aiPrompt = `For the English word "${clean}", return ONLY valid JSON with keys: {"phoneticUs":"/../","phoneticUk":"/../","etymology":"brief root breakdown in Chinese","mnemonic":"one-sentence memory tip in Chinese","translation":"concise Chinese meaning"}.`;
    const res = await executeTranslation(settings, {
      text: aiPrompt,
      provider: settings.provider,
      targetLang: 'zh-CN',
      isProbe: true,
    });
    const jsonMatch = res.translated.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return baseResult;
    const parsed = JSON.parse(jsonMatch[0]) as {
      phoneticUs?: string;
      phoneticUk?: string;
      etymology?: string;
      mnemonic?: string;
      translation?: string;
    };

    if (baseResult) {
      return {
        ...baseResult,
        source: 'hybrid',
        phoneticUs: baseResult.phoneticUs || parsed.phoneticUs || '',
        phoneticUk: baseResult.phoneticUk || parsed.phoneticUk || '',
        etymology: baseResult.etymology || parsed.etymology || '',
        mnemonic: baseResult.mnemonic || parsed.mnemonic || '',
      };
    }

    return {
      word: clean,
      canonical: clean.toLowerCase(),
      source: 'ai',
      phoneticUs: parsed.phoneticUs || '',
      phoneticUk: parsed.phoneticUk || '',
      pos: '',
      translation: parsed.translation || '',
      definition: '',
      tag: '',
      collins: 0,
      oxford: 0,
      exchange: '',
      etymology: parsed.etymology || '',
      mnemonic: parsed.mnemonic || '',
      examples: [],
      cognates: [],
    };
  } catch {
    return baseResult;
  }
}
