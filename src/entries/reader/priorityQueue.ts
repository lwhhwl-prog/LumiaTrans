/**
 * Viewport-First Priority Translation Queue:
 * - Priority 0: Paragraphs currently visible in viewport (or within 1-screen overscan buffer)
 * - Priority 1: Background offscreen paragraphs
 * Supports live priority reprioritization on scroll, dynamic concurrency (free: 4, LLM: 3), and exponential backoff.
 */

export interface TranslationTask {
  paragraphId: string;
  texts: string[];
  sentenceIds: string[];
  priority: 0 | 1;
}

export class ViewportPriorityQueue {
  private pending = new Map<string, TranslationTask>();
  private inFlight = new Set<string>();
  private completed = new Set<string>();
  private visibleIds = new Set<string>();
  private running = false;
  private aborted = false;
  private concurrency: number;
  private executor: (texts: string[]) => Promise<string[]>;
  private onParagraphDone: (paragraphId: string, map: Record<string, string>) => void;
  private onProgress?: (done: number, total: number) => void;
  private totalCount = 0;

  constructor(options: {
    concurrency: number;
    executor: (texts: string[]) => Promise<string[]>;
    onParagraphDone: (paragraphId: string, map: Record<string, string>) => void;
    onProgress?: (done: number, total: number) => void;
  }) {
    this.concurrency = Math.max(1, options.concurrency);
    this.executor = options.executor;
    this.onParagraphDone = options.onParagraphDone;
    this.onProgress = options.onProgress;
  }

  setVisibleParagraphs(ids: ReadonlySet<string>): void {
    this.visibleIds = new Set(ids);
    for (const [pId, task] of this.pending.entries()) {
      task.priority = this.visibleIds.has(pId) ? 0 : 1;
    }
  }

  enqueue(tasks: Array<Omit<TranslationTask, 'priority'>>): void {
    this.aborted = false;
    for (const t of tasks) {
      if (this.completed.has(t.paragraphId) || this.inFlight.has(t.paragraphId)) continue;
      this.pending.set(t.paragraphId, {
        ...t,
        priority: this.visibleIds.has(t.paragraphId) ? 0 : 1,
      });
    }
    this.totalCount = this.completed.size + this.inFlight.size + this.pending.size;
    this.onProgress?.(this.completed.size, this.totalCount);
    if (!this.running) {
      void this.pump();
    }
  }

  stop(): void {
    this.aborted = true;
    this.pending.clear();
  }

  private pickNext(): TranslationTask | null {
    let fallback: TranslationTask | null = null;
    for (const task of this.pending.values()) {
      if (task.priority === 0) return task;
      if (!fallback) fallback = task;
    }
    return fallback;
  }

  private async runWithBackoff(texts: string[]): Promise<string[]> {
    let attempt = 0;
    while (true) {
      try {
        return await this.executor(texts);
      } catch (err) {
        attempt++;
        if (attempt > 2 || this.aborted) throw err;
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
      }
    }
  }

  private async pump(): Promise<void> {
    this.running = true;
    const worker = async () => {
      while (!this.aborted) {
        const next = this.pickNext();
        if (!next) break;
        this.pending.delete(next.paragraphId);
        this.inFlight.add(next.paragraphId);
        try {
          const translated = await this.runWithBackoff(next.texts);
          if (!this.aborted) {
            const map: Record<string, string> = {};
            for (let i = 0; i < next.sentenceIds.length; i++) {
              if (translated[i]) map[next.sentenceIds[i]] = translated[i];
            }
            this.completed.add(next.paragraphId);
            this.onParagraphDone(next.paragraphId, map);
            this.onProgress?.(this.completed.size, this.totalCount);
          }
        } catch {
          // Continue processing remaining paragraphs gracefully
        } finally {
          this.inFlight.delete(next.paragraphId);
        }
      }
    };

    await Promise.all(Array.from({ length: this.concurrency }, () => worker()));
    this.running = false;
  }
}
