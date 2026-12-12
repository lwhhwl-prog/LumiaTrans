import { describe, expect, it } from 'vitest';
import { createEmptyMemory, previewFsrsRatings, scheduleFsrs } from '../src/shared/fsrs/index.ts';

describe('FSRS spaced repetition scheduler', () => {
  const NOW = 1_750_000_000_000;
  const DAY_MS = 86_400_000;

  it('produces strictly monotonic intervals on a new card (Again < Hard < Good < Easy)', () => {
    const card = createEmptyMemory('translucent', {}, NOW);
    const previews = previewFsrsRatings(card, NOW);
    expect(previews).toHaveLength(4);
    expect(previews[0].intervalDays).toBeLessThan(previews[1].intervalDays);
    expect(previews[1].intervalDays).toBeLessThan(previews[2].intervalDays);
    expect(previews[2].intervalDays).toBeLessThan(previews[3].intervalDays);
    expect(previews[0].intervalLabel).toContain('分钟');
  });

  it('never regresses a 30-day mature card back to 15 days when rated Easy', () => {
    const mature = createEmptyMemory(
      'luminance',
      {
        state: 'review',
        status: 'mastered',
        stability: 30,
        difficulty: 4.5,
        reps: 5,
        lapses: 0,
        lastReviewAt: NOW - 30 * DAY_MS,
        nextReviewAt: NOW,
      },
      NOW,
    );

    const hard = scheduleFsrs(mature, 2, NOW);
    const good = scheduleFsrs(mature, 3, NOW);
    const easy = scheduleFsrs(mature, 4, NOW);

    expect(good.intervalDays).toBeGreaterThan(30);
    expect(easy.intervalDays).toBeGreaterThan(good.intervalDays);
    expect(easy.intervalDays).toBeGreaterThanOrEqual(45);
    expect(hard.intervalDays).toBeLessThan(good.intervalDays);
  });

  it('resets a lapsed card to short relearning interval while increasing lapse count', () => {
    const card = createEmptyMemory(
      'ubiquitous',
      {
        state: 'review',
        status: 'mastered',
        stability: 24,
        difficulty: 5.2,
        reps: 4,
        lapses: 0,
        lastReviewAt: NOW - 24 * DAY_MS,
      },
      NOW,
    );
    const again = scheduleFsrs(card, 1, NOW);
    expect(again.state).toBe('relearning');
    expect(again.status).toBe('learning');
    expect(again.lapses).toBe(1);
    expect(again.stability).toBeLessThan(24);
    expect(again.intervalMs).toBe(10 * 60_000);
  });
});
