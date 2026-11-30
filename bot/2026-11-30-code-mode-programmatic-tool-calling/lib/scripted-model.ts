import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

type GenerateResult = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;
type Stream = Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'];
type StreamPart = Stream extends ReadableStream<infer Part> ? Part : never;

export type CallOptions = Parameters<MockLanguageModelV4['doGenerate']>[0];
export type Frame = Pick<GenerateResult, 'providerMetadata'> & {
  finishReason: GenerateResult['finishReason']['unified'];
  content: Extract<GenerateResult['content'][number], {
    type: 'tool-call' | 'tool-result' | 'text';
  }>[];
};

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

export function scriptedModel(frames: Frame[]) {
  const calls: CallOptions[] = [];

  function reply(options: CallOptions) {
    const frame = frames[calls.length];
    calls.push(options);
    if (!frame) throw new Error(`Unexpected model call ${calls.length}`);
    return {
      ...frame,
      warnings: [],
      usage,
      finishReason: { unified: frame.finishReason, raw: frame.finishReason },
    };
  }

  const model = new MockLanguageModelV4({
    provider: 'fixture',
    modelId: 'offline-tool-loop',
    doGenerate: async options => reply(options),
    doStream: async options => {
      const result = reply(options);
      const chunks: StreamPart[] = [{ type: 'stream-start', warnings: result.warnings }];
      for (const [index, part] of result.content.entries()) {
        if (part.type === 'text') {
          const id = `text-${index}`;
          chunks.push(
            { type: 'text-start', id },
            { type: 'text-delta', id, delta: part.text },
            { type: 'text-end', id },
          );
        } else {
          chunks.push(part);
        }
      }
      chunks.push({
        type: 'finish',
        finishReason: result.finishReason,
        usage,
        providerMetadata: result.providerMetadata,
      });
      return {
        stream: simulateReadableStream({ chunks, initialDelayInMs: null, chunkDelayInMs: null }),
      };
    },
  });
  return { model, calls };
}
