import {
  consumeStream,
  createUIMessageStreamResponse,
  streamText,
  toUIMessageStream,
  type UIMessageChunk,
} from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { traceFor } from './trace';

export function minimalUIStream() {
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      controller.enqueue({ type: 'start' });
      controller.enqueue({ type: 'finish' });
      controller.close();
    },
  });
}

export function abortableResponse(signal: AbortSignal, drain: boolean, trace: ReturnType<typeof traceFor>) {
  const model = new MockLanguageModelV4({
    async doStream({ abortSignal }) {
      // Stay pending after the delta so the disconnect decides the outcome.
      let detach = () => {};
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: 'answer' });
            controller.enqueue({ type: 'text-delta', id: 'answer', delta: 'first' });
            const abort = () => {
              trace('model-signal-abort');
              controller.error(abortSignal?.reason);
            };
            if (abortSignal?.aborted) {
              abort();
            } else {
              abortSignal?.addEventListener('abort', abort, { once: true });
              detach = () => abortSignal?.removeEventListener('abort', abort);
            }
          },
          cancel() {
            detach();
          },
        }),
      };
    },
  });
  signal.addEventListener('abort', () => trace('request-signal-abort'), { once: true });
  const result = streamText({
    model,
    prompt: 'Emit one delta and wait.',
    abortSignal: signal,
    onAbort: () => trace('stream-text-on-abort'),
    onError: () => {},
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      onEnd: ({ isAborted, isCancelled, outcome }) => {
        trace('on-end', { isAborted, isCancelled, outcome: { status: outcome.status } });
      },
    }),
    consumeSseStream: drain ? consumeStream : undefined,
  });
}
