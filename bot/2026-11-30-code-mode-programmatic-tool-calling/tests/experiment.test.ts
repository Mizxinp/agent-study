import { mkdirSync, writeFileSync } from 'node:fs';
import { anthropic, forwardAnthropicContainerIdFromLastStep } from '@ai-sdk/anthropic';
import { generateText, isStepCount, streamText, tool, type ModelMessage } from 'ai';
import { expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  caller, containerId, modes, providerCallId,
  type Mapping, type ModeObservations, type Observations, type Run,
} from '../lib/observations';
import { scriptedModel, type CallOptions, type Frame } from '../lib/scripted-model';

const deferredCall = {
  type: 'tool-call',
  toolCallId: providerCallId,
  toolName: 'code_execution',
  providerExecuted: true,
  input: '{"type":"programmatic-tool-call","code":"await read_stock()"}',
} as const;

function clientCall(index: number) {
  return {
    type: 'tool-call',
    toolCallId: `stock-${index}`,
    toolName: 'read_stock',
    input: JSON.stringify({ aisle: index }),
  } as const;
}

const deferredResult: Frame = {
  finishReason: 'stop',
  content: [
    { type: 'tool-result', toolName: 'code_execution', toolCallId: providerCallId, result: { inspected: true } },
    { type: 'text', text: 'Inventory checked.' },
  ],
};

const providerOnly: Frame[] = [
  { finishReason: 'tool-calls', content: [deferredCall] },
  deferredResult,
];

const fiveSteps: Frame[] = [
  {
    finishReason: 'tool-calls',
    content: [deferredCall, clientCall(1)],
    providerMetadata: { anthropic: { container: { id: containerId } } },
  },
  ...[2, 3, 4].map((index): Frame => ({ finishReason: 'tool-calls', content: [clientCall(index)] })),
  deferredResult,
];

async function run(
  mode: typeof modes[number],
  frames: Frame[],
  { deferred = true, approval = false, forward = false } = {},
): Promise<{ observation: Run; calls: CallOptions[] }> {
  const { model, calls } = scriptedModel(frames);
  const executions: Run['executions'] = [];
  const options = {
    model,
    prompt: 'Check stock in the warehouse.',
    tools: {
      code_execution: { ...anthropic.tools.codeExecution_20260120(), supportsDeferredResults: deferred },
      read_stock: tool({
        inputSchema: z.object({ aisle: z.number().int() }),
        needsApproval: approval,
        providerOptions: { anthropic: { allowedCallers: [caller] } },
        execute: async ({ aisle }, { toolCallId }) => {
          executions.push({ modelCall: calls.length, toolCallId });
          return { aisle, inStock: aisle * 10 };
        },
      }),
    },
    maxRetries: 0,
    stopWhen: isStepCount(8),
    prepareStep: forward ? forwardAnthropicContainerIdFromLastStep : undefined,
  };

  const result = mode === 'generateText' ? await generateText(options) : streamText(options);
  if ('consumeStream' in result) {
    await result.consumeStream({ onError: error => { throw error; } });
  }

  return {
    calls,
    observation: {
      modelCalls: calls.length,
      executions,
      finishReason: await result.finishReason,
      stoppedBy: (await result.stoppedBy) ?? null,
      steps: (await result.steps).map(step => ({
        finishReason: step.finishReason,
        providerCalls: step.toolCalls.filter(call => call.providerExecuted).map(call => call.toolCallId),
        providerResults: step.toolResults.filter(result => result.providerExecuted).map(result => result.toolCallId),
        clientResults: step.toolResults.filter(result => !result.providerExecuted).map(result => result.toolCallId),
        approvalRequests: step.content.flatMap(part =>
          part.type === 'tool-approval-request' ? [part.toolCall.toolCallId] : [],
        ),
      })),
      requests: calls.map(call => {
        const client = call.tools?.find(tool => tool.type === 'function' && tool.name === 'read_stock');
        const container = call.providerOptions?.anthropic?.container;
        return {
          allowedCallers: client?.type === 'function' ? client.providerOptions?.anthropic?.allowedCallers ?? null : null,
          containerId: container && typeof container === 'object' && 'id' in container ? container.id : null,
        };
      }),
    },
  };
}

async function observeMapping(call: CallOptions): Promise<Mapping> {
  try {
    const { prepareTools } = await import('@ai-sdk/anthropic/internal');
    const mapped = await prepareTools({
      tools: call.tools,
      toolChoice: call.toolChoice,
      supportsStrictTools: true,
      supportsStructuredOutput: false,
    });
    const client = mapped.tools?.find(tool => 'name' in tool && tool.name === 'read_stock');
    return {
      allowed_callers: client && 'allowed_callers' in client ? client.allowed_callers : null,
      betas: [...mapped.betas].sort(),
    };
  } catch (error) {
    return { error: String(error) };
  }
}

function measureHistory(): Observations['history'] {
  const stock = Array.from({ length: 10_000 }, (_, index) => ({
    sku: `SKU-${String(index + 1).padStart(5, '0')}`,
    warehouse: 'north',
    quantity: index % 40,
  }));
  const matches = stock.filter(row => row.quantity === 0);
  const sample = matches.slice(0, 5);

  function historyLength(output: typeof stock | { matched: number; sample: typeof stock }) {
    const messages: ModelMessage[] = [
      { role: 'user', content: 'How many SKUs are out of stock? Show at most five.' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'stock', toolName: 'list_stock', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'stock', toolName: 'list_stock', output: { type: 'json', value: output } }] },
    ];
    return JSON.stringify(messages).length;
  }

  return {
    rows: stock.length,
    matched: matches.length,
    sampleRows: sample.length,
    full: historyLength(stock),
    filtered: historyLength({ matched: matches.length, sample }),
    method: 'JSON.stringify(messages).length (UTF-16 code units)',
  };
}

test('records and checks H1–H6 entirely in process', async () => {
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network disabled in the experiment'));
  const observeMode = async (mode: typeof modes[number]) => {
    const delayed = await run(mode, fiveSteps, { forward: true });
    const runs: ModeObservations = {
      delayed: delayed.observation,
      providerOnly: (await run(mode, providerOnly)).observation,
      withoutDeferred: (await run(mode, providerOnly, { deferred: false })).observation,
      interrupted: (await run(mode, [{ ...providerOnly[0], finishReason: 'interrupted' }])).observation,
      approval: (await run(mode, [{
        finishReason: 'tool-calls',
        content: [deferredCall, clientCall(1)],
      }], { approval: true })).observation,
      withoutForwarding: (await run(mode, fiveSteps)).observation,
    };
    return { runs, firstCall: delayed.calls[0] };
  };

  try {
    const generated = await observeMode('generateText');
    const streamed = await observeMode('streamText');
    const observations: Observations = {
      runs: { generateText: generated.runs, streamText: streamed.runs },
      mapping: await observeMapping(generated.firstCall),
      history: measureHistory(),
    };

    mkdirSync('results', { recursive: true });
    writeFileSync('results/observations.json', JSON.stringify(observations, null, 2) + '\n');

    expect(streamed.runs).toEqual(generated.runs);
    for (const { delayed, interrupted, approval, providerOnly, withoutDeferred, withoutForwarding } of Object.values(observations.runs)) {
      expect(delayed.modelCalls).toBe(5);
      expect(delayed.steps.map(step => step.finishReason)).toEqual(['tool-calls', 'tool-calls', 'tool-calls', 'tool-calls', 'stop']);
      expect(delayed.finishReason).toBe('stop');
      expect(delayed.executions.map(execution => execution.modelCall)).toEqual([1, 2, 3, 4]);
      expect(delayed.steps.map(step => step.clientResults)).toEqual([['stock-1'], ['stock-2'], ['stock-3'], ['stock-4'], []]);
      expect(delayed.steps.map(step => step.providerCalls)).toEqual([[providerCallId], [], [], [], []]);
      expect(delayed.steps.map(step => step.providerResults)).toEqual([[], [], [], [], [providerCallId]]);
      expect(providerOnly.modelCalls).toBe(2);
      expect(providerOnly.steps[1].providerResults).toEqual([providerCallId]);
      expect(providerOnly.executions).toEqual([]);
      expect(withoutDeferred.modelCalls).toBe(1);
      expect(interrupted).toMatchObject({
        modelCalls: 1, executions: [], finishReason: 'interrupted',
        steps: [{ providerCalls: [providerCallId], providerResults: [] }],
      });
      expect(approval).toMatchObject({
        modelCalls: 1, executions: [], finishReason: 'tool-calls',
        steps: [{ providerCalls: [providerCallId], providerResults: [], approvalRequests: ['stock-1'] }],
      });
      expect(delayed.requests[0].allowedCallers).toEqual([caller]);
      expect(delayed.requests[0].containerId).toBeNull();
      expect(delayed.requests[1].containerId).toBe(containerId);
      expect(withoutForwarding.requests[1].containerId).toBeNull();
    }
    if (!('error' in observations.mapping)) {
      expect(observations.mapping.allowed_callers).toEqual([caller]);
      expect(observations.mapping.betas).toContain('advanced-tool-use-2025-11-20');
    }
    expect(observations.history.filtered).toBeLessThan(observations.history.full / 10);
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});
