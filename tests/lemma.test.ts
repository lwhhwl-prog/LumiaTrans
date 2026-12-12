import { describe, expect, it } from 'vitest';
import { getLemmaCandidates, matchTextTokensAgainstVocab } from '../src/shared/lemma/index.ts';

describe('English lemmatizer & single-pass vocab matcher', () => {
  it('resolves regular suffixes and irregular verb/noun/comparative forms', () => {
    expect(getLemmaCandidates('abandoned')).toContain('abandon');
    expect(getLemmaCandidates('running')).toContain('run');
    expect(getLemmaCandidates('studies')).toContain('study');
    expect(getLemmaCandidates('went')).toContain('go');
    expect(getLemmaCandidates('children')).toContain('child');
    expect(getLemmaCandidates('better')).toContain('good');
    expect(getLemmaCandidates('analyses')).toContain('analysis');
  });

  it('matches inflected tokens across >500 vocab words with no 160-word limit', () => {
    const vocab = new Set<string>(['abandon', 'study', 'run', 'criterion', 'create']);
    for (let i = 0; i < 600; i++) {
      vocab.add(`vocabword${i}`);
    }
    const text =
      'They abandoned the old criteria while studying how running experiments created better results.';
    const matches = matchTextTokensAgainstVocab(text, vocab);
    const canonicals = matches.map((m) => m.canonical);
    expect(canonicals).toEqual(['abandon', 'criterion', 'study', 'run', 'create']);
    expect(matches[0].surface).toBe('abandoned');
    expect(text.slice(matches[0].start, matches[0].end)).toBe('abandoned');
  });
});
