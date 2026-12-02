import { setTimeout as delay } from 'node:timers/promises';
import type {
  LanguageModelV4, LanguageModelV4StreamPart, LanguageModelV4ToolCall,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';

const usage: LanguageModelV4Usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

export function call(toolName: string): LanguageModelV4ToolCall {
  return { type: 'tool-call', toolCallId: 'call-' + toolName, toolName, input: '{}' };
}

type Options = Parameters<LanguageModelV4['doStream']>[0];

export function scriptedModel(
  plan: (options: Options) => { calls: LanguageModelV4ToolCall[] } | { chunks: string[]; interval?: number },
): LanguageModelV4 {
  return {
    specificationVersion: 'v4',
    provider: 'local-script',
    modelId: 'deterministic',
    supportedUrls: {},
    async doGenerate(options) {
      const turn = plan(options);
      return {
        content: 'calls' in turn ? turn.calls : [{ type: 'text', text: turn.chunks.join('') }],
        finishReason: { unified: 'calls' in turn ? 'tool-calls' : 'stop', raw: undefined },
        usage,
        warnings: [],
      };
    },
    async doStream(options) {
      const turn = plan(options);
      async function* parts(): AsyncGenerator<LanguageModelV4StreamPart> {
        yield { type: 'stream-start', warnings: [] };
        if ('calls' in turn) {
          yield* turn.calls;
        } else {
          yield { type: 'text-start', id: 'text' };
          for (const [index, delta] of turn.chunks.entries()) {
            if (index && turn.interval) await delay(turn.interval, undefined, { signal: options.abortSignal });
            yield { type: 'text-delta', id: 'text', delta };
          }
          yield { type: 'text-end', id: 'text' };
        }
        yield {
          type: 'finish', usage,
          finishReason: { unified: 'calls' in turn ? 'tool-calls' : 'stop', raw: undefined },
        };
      }
      const iterator = parts();
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          async pull(controller) {
            const next = await iterator.next();
            if (next.done) controller.close();
            else controller.enqueue(next.value);
          },
          async cancel() {
            await iterator.return(undefined);
          },
        }),
      };
    },
  };
}
