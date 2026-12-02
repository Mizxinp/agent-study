import { setTimeout as delay } from 'node:timers/promises';
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { createTextStreamResponse, Output, streamText, toTextStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { choices } from './fixtures';
import { item } from './schemas';
import { observeRequest } from './server-log';

type Input = { label: string };

export async function postObject(req: Request) {
  const log = observeRequest(req);
  let input: Input;
  try {
    input = await req.json() as Input;
  } catch {
    log.end({ status: 400 });
    return new Response('Invalid object request', { status: 400 });
  }
  const scenario = log.scenario;
  const choice = scenario.startsWith('H5 choice');
  const array = scenario === 'H5 array';
  const output = choice ? Output.choice({ options: [...choices] })
    : array ? Output.array({ element: item }) : Output.object({ schema: item });
  const value = { label: input.label, value: scenario === 'H4a' ? 'invalid' : 7 };
  const model = new MockLanguageModelV4({
    async doStream({ abortSignal, responseFormat }) {
      const schema = responseFormat?.type === 'json' ? responseFormat.schema : undefined;
      // The mock follows the requested wrapper rather than forcing an envelope in the HTTP route.
      const field = Object.keys(schema?.properties ?? {})[0];
      const json = choice ? JSON.stringify(field ? { [field]: choices[0] } : choices[0])
        : array ? JSON.stringify(field ? { [field]: [value, value] } : [value, value]) : JSON.stringify(value);
      log.record('model', { label: input.label, schema });
      const pieces = json.match(/.{1,5}/g) ?? [];
      let index = 0;
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: 'json' });
          },
          async pull(controller) {
            try {
              const piece = pieces[index++];
              if (piece != null) {
                await delay(input.label === 'second' ? 110 : 80, undefined, { signal: abortSignal });
                controller.enqueue({ type: 'text-delta', id: 'json', delta: piece });
                return;
              }
              controller.enqueue({ type: 'text-end', id: 'json' });
              controller.enqueue({
                type: 'finish', finishReason: { unified: 'stop', raw: undefined },
                usage: {
                  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 1, text: 1, reasoning: 0 },
                },
              });
              controller.close();
            } catch (error) {
              if (!abortSignal?.aborted) throw error;
              controller.error(error);
            }
          },
        }),
      };
    },
  });
  const result = streamText({
    model, output, prompt: 'Generate the fixture', abortSignal: req.signal,
    maxRetries: 0,
  });
  let text = '';
  const source = toTextStream({ stream: result.stream }).getReader();
  const end = (reason: string) => log.end({ status: 200, text, reason, label: input.label });
  return createTextStreamResponse({
    stream: new ReadableStream<string>({
      async pull(controller) {
        try {
          const next = await source.read();
          if (next.done) {
            end('complete');
            controller.close();
          } else {
            text += next.value;
            controller.enqueue(next.value);
          }
        } catch (error) {
          end('error');
          controller.error(error);
        }
      },
      async cancel() {
        end('cancelled');
        await source.cancel();
      },
    }),
  });
}
