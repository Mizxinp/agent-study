import { Mastra } from '@mastra/core';
import { Agent, type AgentExecutionOptions } from '@mastra/core/agent';
import { ConsoleLogger } from '@mastra/core/logger';
import { InMemoryStore } from '@mastra/core/storage';
import { MastraLanguageModelV2Mock } from '@mastra/core/test-utils/llm-mock';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

export async function observeAgent(
  method: 'generate' | 'stream',
  limits: { maxSteps?: number; stopAt?: number } = {},
  durable = false,
) {
  const warnings: string[] = [];
  const predicateSteps: number[] = [];
  const toolCalls: number[] = [];
  let modelCalls = 0;
  class CaptureLogger extends ConsoleLogger {
    override warn(message: string) {
      warnings.push(message);
    }
  }
  const tick = createTool({
    id: 'tick',
    description: 'Record a local tick',
    inputSchema: z.object({}),
    execute: async () => {
      toolCalls.push(modelCalls);
      return { ok: true };
    },
  });
  function nextToolCall() {
    const step = ++modelCalls;
    if (step > 12) throw new Error('Script exceeded its 12-call safety bound');
    return { type: 'tool-call' as const, toolCallId: `tick-${step}`, toolName: 'tick', input: '{}' };
  }
  const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
  const model = new MastraLanguageModelV2Mock({
    provider: 'offline-script',
    modelId: 'always-tick',
    doGenerate: async () => ({
      content: [nextToolCall()],
      finishReason: 'tool-calls',
      usage,
      warnings: [],
    }),
    doStream: async () => {
      const call = nextToolCall();
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue(call);
            controller.enqueue({ type: 'finish', finishReason: 'tool-calls', usage });
            controller.close();
          },
        }),
      };
    },
  });
  const agent = new Agent({
    id: 'tick-agent',
    name: 'Tick agent',
    instructions: 'Call tick.',
    model,
    tools: { tick },
    ...(durable ? { durable: { executionEngine: 'default' as const, cleanupTimeoutMs: 20 } } : {}),
  });
  const mastra = new Mastra({
    agents: { agent },
    logger: new CaptureLogger({ name: 'experiment', level: 'warn' }),
    storage: new InMemoryStore(),
  });
  const runner = mastra.getAgent('agent');
  const stopCauses: (string | null)[] = [];
  const options: AgentExecutionOptions = {
    abortSignal: AbortSignal.timeout(8_000),
    ...(method === 'generate' ? {
      onChunk: (chunk) => {
        if (chunk.type === 'finish') stopCauses.push(chunk.payload.stopCause ?? null);
      },
    } : {}),
  };
  if (limits.maxSteps !== undefined) options.maxSteps = limits.maxSteps;
  const { stopAt } = limits;
  if (stopAt !== undefined) {
    options.stopWhen = ({ steps }: { steps: readonly { finishReason: string }[] }) => {
      const count = steps.filter(step => step.finishReason !== 'retry').length;
      predicateSteps.push(count);
      return count >= stopAt;
    };
  }

  const prompt = 'Continue calling tick.';
  const output = method === 'generate'
    ? await runner.generate(prompt, options)
    : await runner.stream(prompt, options);
  const streamErrors: string[] = [];
  const streamFinishReasons: string[] = [];
  if ('fullStream' in output) {
    for await (const chunk of output.fullStream) {
      if (chunk.type === 'finish') {
        streamFinishReasons.push(chunk.payload.stepResult.reason);
        stopCauses.push(chunk.payload.stopCause ?? null);
      }
      if (chunk.type === 'error') streamErrors.push(String(chunk.payload.error));
    }
  }
  const steps = (await output.steps).map(step => step.finishReason);
  return {
    steps,
    modelCalls,
    toolCalls,
    predicateSteps,
    finishReason: await output.finishReason,
    outputWarnings: (await output.warnings) ?? [],
    warnings,
    streamErrors,
    streamFinishReasons,
    stopCauses,
  };
}
