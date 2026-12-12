import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearTtsAudioCache,
  getAllWordMemories,
  getCachedTtsAudio,
  getWordMemory,
  lookupWordOffline,
  putCachedTtsAudio,
  resetDbConnectionForTests,
  reviewWordWithFsrs,
} from '../src/shared/db/index.ts';
import { migrateV1StorageToIdb, type StorageAdapter } from '../src/shared/db/migrator.ts';

describe('IndexedDB lumina_db_v2, shard fallback & v1.7.x migrator', () => {
  afterEach(async () => {
    await resetDbConnectionForTests();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('lumina_db_v2');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });

  it('falls back transparently to alphabetical shard JSON before full seeding finishes', async () => {
    const mockFetcher = async (url: string): Promise<Response> => {
      if (url.endsWith('data/shards/a.json')) {
        return new Response(
          JSON.stringify({
            shard: 'a',
            dict: {
              abandon: ['/əˈbændən/', 'v. 放弃；抛弃', 'to leave completely', 'v.', 'cet4 toefl', 4, 1, 1200, 1300, '', 'a- + bandon', '放弃控制', [], []],
            },
            lemmas: {
              abandoned: 'abandon',
            },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const hit = await lookupWordOffline('abandoned', mockFetcher);
    expect(hit).not.toBeNull();
    expect(hit?.fromShard).toBe(true);
    expect(hit?.canonical).toBe('abandon');
    expect(hit?.record.translation).toContain('放弃');
  });

  it('losslessly migrates v1.7.x storage merging highest mastery and preserving original keys', async () => {
    const backing: Record<string, unknown> = {
      luminaVocab: [
        {
          word: 'translucent',
          translation: 'adj. 半透明的',
          status: 'learning',
          reviewCount: 2,
          nextReviewAt: 1_800_000_000_000,
          context: 'A translucent crystal panel.',
        },
        {
          word: 'ephemeral',
          translation: 'adj. 短暂的',
          status: 'new',
        },
      ],
      luminaExtBookProgress: {
        'preset-toefl:translucent': {
          status: 'mastered',
          reviewCount: 5,
          nextReviewAt: 1_790_000_000_000,
        },
        'preset-ielts:ubiquitous': {
          status: 'learning',
          reviewCount: 1,
          nextReviewAt: 1_795_000_000_000,
        },
      },
      luminaExtCustomBooks: [
        {
          name: 'My Paper Words',
          words: [['translucent', 'Ch1'], ['ubiquitous', 'Ch1']],
        },
      ],
    };

    const adapter: StorageAdapter = {
      get: async (keys) => {
        const res: Record<string, unknown> = {};
        for (const k of keys) if (k in backing) res[k] = backing[k];
        return res;
      },
      set: async (items) => {
        Object.assign(backing, items);
      },
    };

    const report = await migrateV1StorageToIdb(adapter);
    expect(report.skipped).toBe(false);
    expect(report.migratedWords).toBe(3);
    expect(report.migratedCustomBooks).toBe(1);

    // Original v1 keys remain intact for rollback safety
    expect(Array.isArray(backing.luminaVocab)).toBe(true);
    expect(backing.luminaExtBookProgress).toBeDefined();

    // Highest mastery merged across personal vocab + TOEFL progress
    const translucent = await getWordMemory('translucent');
    expect(translucent?.status).toBe('mastered');
    expect(translucent?.isFavorited).toBe(1);
    expect(translucent?.reps).toBe(5);
    expect(translucent?.nextReviewAt).toBe(1_790_000_000_000);
    expect(translucent?.contextSentence).toBe('A translucent crystal panel.');

    // Compact highlight set contains only unmastered words
    const highlights = backing.luminaHighlightSet as string[];
    expect(highlights).toContain('ephemeral');
    expect(highlights).toContain('ubiquitous');
    expect(highlights).not.toContain('translucent');

    // Second run is idempotent
    const second = await migrateV1StorageToIdb(adapter);
    expect(second.skipped).toBe(true);
    expect((await getAllWordMemories()).length).toBe(3);
  });

  it('persists TTS audio blobs and updates unified FSRS memory', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mpeg' });
    await putCachedTtsAudio({
      cacheKey: 'edge-test-key',
      blob,
      mimeType: 'audio/mpeg',
      engine: 'edge-tts',
      voiceName: 'Ava',
    });
    const cached = await getCachedTtsAudio('edge-test-key');
    expect(cached).not.toBeNull();
    expect(cached?.byteSize).toBe(4);
    await clearTtsAudioCache();
    expect(await getCachedTtsAudio('edge-test-key')).toBeNull();

    const reviewed = await reviewWordWithFsrs('resilient', 4, 'flashcard');
    expect(reviewed.status).toBe('mastered');
    expect(reviewed.reps).toBe(1);
  });
});
