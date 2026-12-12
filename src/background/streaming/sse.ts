/**
 * Fetch ReadableStream SSE parser for OpenAI-compatible & Gemini SSE streams.
 * Filters out reasoning_content / <think>...</think> blocks so only final translation tokens emit.
 */

export interface SseStreamCallbacks {
  onDelta: (delta: string, accumulated: string) => void;
}

export class ThinkTagStripper {
  private inThink = false;
  private buffer = '';

  push(chunk: string): string {
    this.buffer += chunk;
    let out = '';

    while (this.buffer.length > 0) {
      if (this.inThink) {
        const closeIdx = this.buffer.indexOf('</think>');
        if (closeIdx === -1) {
          // Keep trailing 8 chars in case </think> is split across frames
          if (this.buffer.length > 8) {
            this.buffer = this.buffer.slice(-8);
          }
          break;
        }
        this.buffer = this.buffer.slice(closeIdx + '</think>'.length);
        this.inThink = false;
      } else {
        const openIdx = this.buffer.indexOf('<think>');
        if (openIdx === -1) {
          // Hold potential partial "<think" prefix at tail
          const partialIdx = this.buffer.lastIndexOf('<');
          if (partialIdx !== -1 && '<think>'.startsWith(this.buffer.slice(partialIdx))) {
            out += this.buffer.slice(0, partialIdx);
            this.buffer = this.buffer.slice(partialIdx);
          } else {
            out += this.buffer;
            this.buffer = '';
          }
          break;
        }
        out += this.buffer.slice(0, openIdx);
        this.buffer = this.buffer.slice(openIdx + '<think>'.length);
        this.inThink = true;
      }
    }

    return out;
  }

  flush(): string {
    if (this.inThink) {
      this.buffer = '';
      return '';
    }
    const rem = this.buffer;
    this.buffer = '';
    return rem;
  }
}

export async function consumeOpenAiSseStream(
  response: Response,
  callbacks: SseStreamCallbacks,
): Promise<string> {
  if (!response.body) {
    throw new Error('响应不支持流式读取');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const stripper = new ThinkTagStripper();

  let sseBuffer = '';
  let accumulated = '';

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return;
    const dataStr = trimmed.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') return;

    try {
      const parsed = JSON.parse(dataStr) as {
        choices?: Array<{
          delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
          message?: { content?: string | null };
        }>;
      };
      const deltaContent = parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content;
      if (typeof deltaContent === 'string' && deltaContent.length > 0) {
        const visible = stripper.push(deltaContent);
        if (visible) {
          accumulated += visible;
          callbacks.onDelta(visible, accumulated);
        }
      }
    } catch {
      // Ignore malformed/keepalive SSE JSON frames
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sseBuffer += decoder.decode(value, { stream: true });
    const lines = sseBuffer.split(/\r?\n/);
    sseBuffer = lines.pop() ?? '';
    for (const line of lines) {
      processLine(line);
    }
  }

  if (sseBuffer.trim()) {
    processLine(sseBuffer);
  }
  const tail = stripper.flush();
  if (tail) {
    accumulated += tail;
    callbacks.onDelta(tail, accumulated);
  }

  return accumulated.trim();
}

export async function consumeGeminiSseStream(
  response: Response,
  callbacks: SseStreamCallbacks,
): Promise<string> {
  if (!response.body) {
    throw new Error('Gemini 响应不支持流式读取');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const stripper = new ThinkTagStripper();

  let sseBuffer = '';
  let accumulated = '';

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || !trimmed.startsWith('data:')) return;
    const dataStr = trimmed.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') return;

    try {
      const parsed = JSON.parse(dataStr) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ text?: string; thought?: boolean }>;
          };
        }>;
      };
      const parts = parsed.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.thought) continue;
        if (typeof part.text === 'string' && part.text.length > 0) {
          const visible = stripper.push(part.text);
          if (visible) {
            accumulated += visible;
            callbacks.onDelta(visible, accumulated);
          }
        }
      }
    } catch {
      // Ignore incomplete keepalive frames
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sseBuffer += decoder.decode(value, { stream: true });
    const lines = sseBuffer.split(/\r?\n/);
    sseBuffer = lines.pop() ?? '';
    for (const line of lines) {
      processLine(line);
    }
  }

  if (sseBuffer.trim()) {
    processLine(sseBuffer);
  }
  const tail = stripper.flush();
  if (tail) {
    accumulated += tail;
    callbacks.onDelta(tail, accumulated);
  }

  return accumulated.trim();
}
