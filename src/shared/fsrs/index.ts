import type { FsrsCardState, FsrsRating, MemoryStatus, WordMemoryRecord } from '../types/index.ts';

/**
 * Pure TypeScript FSRS v4.5/v5 lightweight standard scheduler.
 * Guarantees monotonic interval progression (Again < Hard <= Good < Easy)
 * and prevents mature cards from regressing on Easy/Good reviews.
 */

const W = [
  0.40255, // w0: initial stability for Again
  1.18385, // w1: initial stability for Hard
  3.173,   // w2: initial stability for Good
  15.69105,// w3: initial stability for Easy
  7.1949,  // w4: initial difficulty base
  0.5345,  // w5: initial difficulty slope
  1.4604,  // w6: difficulty delta
  0.0046,  // w7: mean reversion weight
  1.54575, // w8: recall stability factor
  0.1192,  // w9: stability decay exponent
  1.01925, // w10: retrievability factor
  1.9395,  // w11: lapse stability base
  0.11,    // w12: lapse difficulty exponent
  0.29605, // w13: lapse stability exponent
  2.2698,  // w14: lapse retrievability factor
  0.2315,  // w15: hard penalty
  2.9898,  // w16: easy bonus
  0.51655, // w17: short-term stability factor
  0.6621,  // w18: short-term offset
] as const;

const DECAY = -0.5;
const FACTOR = 19 / 81;
const TARGET_RETENTION = 0.9;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const MAX_INTERVAL_DAYS = 3650;

export interface FsrsScheduleResult {
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: FsrsCardState;
  status: MemoryStatus;
  intervalDays: number;
  intervalMs: number;
  nextReviewAt: number;
  lastReviewAt: number;
}

export interface FsrsPreviewItem {
  rating: FsrsRating;
  label: string;
  intervalLabel: string;
  intervalDays: number;
  nextReviewAt: number;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function computeRetrievability(elapsedDays: number, stability: number): number {
  if (stability <= 0 || elapsedDays <= 0) return 1;
  return Math.pow(1 + FACTOR * (elapsedDays / stability), DECAY);
}

function initialStability(rating: FsrsRating): number {
  return Math.max(0.1, W[rating - 1]);
}

function initialDifficulty(rating: FsrsRating): number {
  return clamp(W[4] - Math.exp(W[5] * (rating - 1)) + 1, 1, 10);
}

function nextDifficulty(currentD: number, rating: FsrsRating): number {
  const d0Easy = initialDifficulty(4);
  const delta = -W[6] * (rating - 3);
  const linear = currentD + delta * ((10 - currentD) / 9);
  const reverted = W[7] * d0Easy + (1 - W[7]) * linear;
  return clamp(reverted, 1, 10);
}

function nextRecallStability(d: number, s: number, r: number, rating: FsrsRating): number {
  const hardPenalty = rating === 2 ? W[15] : 1;
  const easyBonus = rating === 4 ? W[16] : 1;
  const growth =
    Math.exp(W[8]) *
    (11 - d) *
    Math.pow(Math.max(0.1, s), -W[9]) *
    (Math.exp((1 - r) * W[10]) - 1) *
    hardPenalty *
    easyBonus;
  return Math.max(0.1, s * (1 + growth));
}

function nextForgetStability(d: number, s: number, r: number): number {
  const candidate =
    W[11] *
    Math.pow(d, -W[12]) *
    (Math.pow(Math.max(0.1, s) + 1, W[13]) - 1) *
    Math.exp((1 - r) * W[14]);
  return Math.max(0.1, Math.min(s, candidate));
}

function stabilityToIntervalDays(stability: number, retention = TARGET_RETENTION): number {
  const raw = (stability / FACTOR) * (Math.pow(retention, 1 / DECAY) - 1);
  return clamp(Math.round(raw), 1, MAX_INTERVAL_DAYS);
}

export function deriveMemoryStatus(state: FsrsCardState, stability: number, reps: number): MemoryStatus {
  if (state === 'new' && reps === 0) return 'new';
  if (state === 'review' && stability >= 14 && reps >= 2) return 'mastered';
  return 'learning';
}

export function scheduleFsrs(
  card: Pick<WordMemoryRecord, 'stability' | 'difficulty' | 'reps' | 'lapses' | 'state' | 'lastReviewAt'>,
  rating: FsrsRating,
  now = Date.now(),
): FsrsScheduleResult {
  const isNew = card.state === 'new' || card.reps === 0 || card.stability <= 0;

  if (isNew) {
    const s = initialStability(rating);
    const d = initialDifficulty(rating);
    const reps = card.reps + 1;
    const lapses = rating === 1 ? card.lapses + 1 : card.lapses;

    if (rating === 1) {
      const intervalMs = 10 * MS_PER_MINUTE;
      return {
        stability: s,
        difficulty: d,
        reps,
        lapses,
        state: 'learning',
        status: 'learning',
        intervalDays: intervalMs / MS_PER_DAY,
        intervalMs,
        lastReviewAt: now,
        nextReviewAt: now + intervalMs,
      };
    }

    if (rating === 2) {
      const intervalDays = 1;
      const intervalMs = intervalDays * MS_PER_DAY;
      return {
        stability: s,
        difficulty: d,
        reps,
        lapses,
        state: 'learning',
        status: 'learning',
        intervalDays,
        intervalMs,
        lastReviewAt: now,
        nextReviewAt: now + intervalMs,
      };
    }

    if (rating === 3) {
      const intervalDays = Math.max(2, stabilityToIntervalDays(s));
      const intervalMs = intervalDays * MS_PER_DAY;
      return {
        stability: s,
        difficulty: d,
        reps,
        lapses,
        state: 'review',
        status: 'learning',
        intervalDays,
        intervalMs,
        lastReviewAt: now,
        nextReviewAt: now + intervalMs,
      };
    }

    // rating === 4 (Easy on new card)
    const intervalDays = Math.max(7, stabilityToIntervalDays(s));
    const intervalMs = intervalDays * MS_PER_DAY;
    return {
      stability: Math.max(s, 14),
      difficulty: d,
      reps,
      lapses,
      state: 'review',
      status: 'mastered',
      intervalDays,
      intervalMs,
      lastReviewAt: now,
      nextReviewAt: now + intervalMs,
    };
  }

  // Existing card review
  const prevStability = Math.max(0.1, card.stability);
  const prevDifficulty = clamp(card.difficulty || 5.0, 1, 10);
  const elapsedDays = card.lastReviewAt > 0 ? Math.max(0, (now - card.lastReviewAt) / MS_PER_DAY) : 0;
  const r = computeRetrievability(elapsedDays, prevStability);
  const newD = nextDifficulty(prevDifficulty, rating);
  const reps = card.reps + 1;

  if (rating === 1) {
    // Again -> Relearning (10 minutes)
    const newS = nextForgetStability(newD, prevStability, r);
    const intervalMs = 10 * MS_PER_MINUTE;
    return {
      stability: newS,
      difficulty: newD,
      reps,
      lapses: card.lapses + 1,
      state: 'relearning',
      status: 'learning',
      intervalDays: intervalMs / MS_PER_DAY,
      intervalMs,
      lastReviewAt: now,
      nextReviewAt: now + intervalMs,
    };
  }

  // Compute monotonic recall intervals for Hard, Good, Easy
  const effectiveElapsed = Math.max(elapsedDays, prevStability * 0.5);
  const effectiveR = computeRetrievability(effectiveElapsed, prevStability);

  const sHardRaw = nextRecallStability(newD, prevStability, effectiveR, 2);
  const sGoodRaw = nextRecallStability(newD, prevStability, effectiveR, 3);
  const sEasyRaw = nextRecallStability(newD, prevStability, effectiveR, 4);

  // Guarantee non-regression for mature cards:
  // Hard >= max(1, round(prevStability * 0.85))
  // Good >= max(hardDays + 1, round(prevStability * 1.15))
  // Easy >= max(goodDays + 1, round(prevStability * 1.5))
  const hardDays = clamp(
    Math.max(1, stabilityToIntervalDays(sHardRaw), Math.round(prevStability * 0.85)),
    1,
    MAX_INTERVAL_DAYS,
  );
  const goodDays = clamp(
    Math.max(hardDays + 1, stabilityToIntervalDays(sGoodRaw), Math.round(prevStability * 1.15)),
    2,
    MAX_INTERVAL_DAYS,
  );
  const easyDays = clamp(
    Math.max(goodDays + 1, stabilityToIntervalDays(sEasyRaw), Math.round(prevStability * 1.5)),
    3,
    MAX_INTERVAL_DAYS,
  );

  const chosenDays = rating === 2 ? hardDays : rating === 3 ? goodDays : easyDays;
  const chosenStability =
    rating === 2
      ? Math.max(sHardRaw, hardDays)
      : rating === 3
        ? Math.max(sGoodRaw, goodDays)
        : Math.max(sEasyRaw, easyDays);

  const intervalMs = chosenDays * MS_PER_DAY;
  const state: FsrsCardState = 'review';
  const status = deriveMemoryStatus(state, chosenStability, reps);

  return {
    stability: Number(chosenStability.toFixed(3)),
    difficulty: Number(newD.toFixed(3)),
    reps,
    lapses: card.lapses,
    state,
    status,
    intervalDays: chosenDays,
    intervalMs,
    lastReviewAt: now,
    nextReviewAt: now + intervalMs,
  };
}

export function formatIntervalLabel(intervalMs: number): string {
  if (intervalMs < 60 * MS_PER_MINUTE) {
    const mins = Math.max(1, Math.round(intervalMs / MS_PER_MINUTE));
    return `${mins} 分钟`;
  }
  const days = intervalMs / MS_PER_DAY;
  if (days < 1) {
    const hours = Math.max(1, Math.round(intervalMs / (60 * MS_PER_MINUTE)));
    return `${hours} 小时`;
  }
  if (days < 30) {
    return `${Math.round(days)} 天`;
  }
  if (days < 365) {
    const months = Number((days / 30).toFixed(1));
    return `${months} 个月`;
  }
  const years = Number((days / 365).toFixed(1));
  return `${years} 年`;
}

const RATING_LABELS: Record<FsrsRating, string> = {
  1: '忘记',
  2: '困难',
  3: '记得',
  4: '秒答',
};

export function previewFsrsRatings(
  card: Pick<WordMemoryRecord, 'stability' | 'difficulty' | 'reps' | 'lapses' | 'state' | 'lastReviewAt'>,
  now = Date.now(),
): FsrsPreviewItem[] {
  const ratings: FsrsRating[] = [1, 2, 3, 4];
  return ratings.map((rating) => {
    const res = scheduleFsrs(card, rating, now);
    return {
      rating,
      label: RATING_LABELS[rating],
      intervalLabel: formatIntervalLabel(res.intervalMs),
      intervalDays: res.intervalDays,
      nextReviewAt: res.nextReviewAt,
    };
  });
}

export function createEmptyMemory(
  word: string,
  partial: Partial<WordMemoryRecord> = {},
  now = Date.now(),
): WordMemoryRecord {
  const normalized = word.trim().toLowerCase();
  return {
    word: normalized,
    status: 'new',
    isFavorited: 0,
    stability: 0,
    difficulty: 5.0,
    reps: 0,
    lapses: 0,
    state: 'new',
    lastReviewAt: 0,
    nextReviewAt: 0,
    translation: '',
    phonetic: '',
    phoneticUs: '',
    phoneticUk: '',
    contextSentence: '',
    sourceUrl: '',
    sourceTitle: '',
    lookupCount: 0,
    customNote: '',
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}
