import { describe, expect, it } from 'vitest';
import {
  ThinkTagStripper,
  consumeGeminiSseStream,
  consumeOpenAiSseStream,
} from '../src/background/streaming/sse.ts';

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('SSE streaming parsers & reasoning stripper', () => {
  it('strips split <think> blocks cleanly across arbitrary chunk boundaries', () => {
    const stripper = new ThinkTagStripper();
    const parts = ['<thi', 'nk>internal reasoning...', '</th', 'ink>最终译文', '输出'];
    const visible = parts.map((p) => stripper.push(p)).join('') + stripper.flush();
    expect(visible).toBe('最终译文输出');
  });

  it('parses OpenAI SSE stream while ignoring reasoning_content frames', async () => {
    const resp = makeSseResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"let me think"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"你好，"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"世界！"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    const deltas: string[] = [];
    const final = await consumeOpenAiSseStream(resp, {
      onDelta: (d) => deltas.push(d),
    });
    expect(deltas).toEqual(['你好，', '世界！']);
    expect(final).toBe('你好，世界！');
  });

  it('parses Gemini SSE stream while filtering thought parts', async () => {
    const resp = makeSseResponse([
      'data: {"candidates":[{"content":{"parts":[{"text":"thinking...","thought":true}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"流式"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"翻译完成"}]}}]}\n\n',
    ]);
    const deltas: string[] = [];
    const final = await consumeGeminiSseStream(resp, {
      onDelta: (d) => deltas.push(d),
    });
    expect(deltas).toEqual(['流式', '翻译完成']);
    expect(final).toBe('流式翻译完成');
  });
});
