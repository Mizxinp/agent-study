import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import {
  generateText, isStepCount, isToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses,
  lastAssistantMessageIsCompleteWithToolCalls as toolCallsComplete,
  Output, streamText, tool, type ChatInit, type UIMessage,
} from 'ai';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';
import { call, scriptedModel } from '../lib/model';
import { caseIds, type CaseId, type Evidence, type Observations } from '../lib/observations';
import { evaluate } from '../lib/evaluate';
import { bounded, client, nextServer, until } from './harness';

const observations = {} as Observations;
let server: Awaited<ReturnType<typeof nextServer>> | undefined;
let startupError: unknown;

beforeAll(async () => {
  try {
    server = await nextServer();
  } catch (error) {
    startupError = error;
  }
}, 35_000);

afterAll(async () => {
  try {
    await server?.stop();
  } finally {
    mkdirSync('results', { recursive: true });
    writeFileSync('results/observations.json', JSON.stringify(observations, null, 2) + '\n');
  }
}, 8000);

function experiment(
  id: CaseId, transport: Evidence['transport'], run: (evidence: Evidence) => Promise<void>,
) {
  test(id, async () => {
    const start = performance.now();
    const evidence: Evidence = observations[id] = { transport, elapsedMs: 0 };
    try {
      await run(evidence);
    } catch (error) {
      evidence.failure = String(error);
    } finally {
      evidence.elapsedMs = Math.round(performance.now() - start);
    }
    const result = evaluate(id, evidence);
    // Counterexamples are valid captures. A missing observation fails the capture suite.
    expect(result.conclusion, result.reason).not.toBe('无法运行');
    if (id === 'H4d') expect(result.conclusion).toBe('记录');
  }, 8000);
}

type Client = ReturnType<typeof client>;

function chatExperiment(
  id: CaseId, scenario: string,
  run: (h: Client, evidence: Evidence) => Promise<void>,
  configure: (get: () => Client, evidence: Evidence) => ChatInit<UIMessage> = () => ({}),
  transport: 'Next HTTP' | 'direct POST' = 'direct POST',
) {
  experiment(id, transport, async evidence => {
    if (transport === 'Next HTTP' && !server) throw startupError;
    const h: Client = client(evidence, scenario, configure(() => h, evidence),
      transport === 'Next HTTP' ? server!.api : undefined);
    try {
      await run(h, evidence);
    } finally {
      h.snapshot('final');
      h.dispose();
    }
  });
}

const locationOutput = (h: Client, toolCallId: string) =>
  h.chat.addToolOutput({ tool: 'getLocation', toolCallId, output: { city: '杭州' } });

for (const automatic of [true, false]) {
  chatExperiment(automatic ? 'H1' : 'H1 control', 'location', async h => {
    await h.measure('send', h.chat.sendMessage({ text: '定位' }));
    await h.waitFinished(automatic ? 2 : 1);
  }, get => ({
    sendAutomaticallyWhen: automatic ? toolCallsComplete : undefined,
    onToolCall: ({ toolCall }) => { void locationOutput(get(), toolCall.toolCallId); },
  }), 'Next HTTP');
}

chatExperiment('H2', 'location', async (h, evidence) => {
  void h.chat.sendMessage({ text: '定位' });
  await until(() => evidence.timings?.output, 2500);
  h.snapshot('beforeStop');
  await h.measure('stop', h.chat.stop());
}, (get, evidence) => ({
  sendAutomaticallyWhen: toolCallsComplete,
  async onToolCall({ toolCall }) {
    evidence.facts!.entered = true;
    const output = Promise.resolve(locationOutput(get(), toolCall.toolCallId));
    void get().measure('output', output);
    await output;
  },
}));

chatExperiment('H3', 'parallel', async (h, evidence) => {
  await h.measure('send', h.chat.sendMessage({ text: '并行' }));
  await until(() => evidence.facts?.bSubmitted ? true : undefined);
  await h.waitFinished(2);
}, (get, evidence) => ({
  sendAutomaticallyWhen: toolCallsComplete,
  onToolCall({ toolCall }) {
    const h = get();
    if (toolCall.toolName === 'A') {
      void Promise.resolve(h.chat.addToolOutput({ tool: 'A', toolCallId: toolCall.toolCallId, output: 'ok' }))
        .then(() => h.snapshot('afterA'));
    } else {
      evidence.facts!.bScheduledAt = Date.now();
      void delay(300).then(async () => {
        h.snapshot('beforeB');
        evidence.facts!.bSubmitted = true;
        await h.chat.addToolOutput({
          tool: 'B', toolCallId: toolCall.toolCallId, state: 'output-error', errorText: 'fixture failure',
        });
        h.snapshot('afterB');
      });
    }
  },
}));

experiment('H3 preliminary', 'Node', async evidence => {
  const complete = (preliminary: boolean) => toolCallsComplete({
    messages: [{
      id: 'assistant', role: 'assistant',
      parts: [{ type: 'step-start' }, {
        type: 'tool-getLocation', toolCallId: 'location', state: 'output-available',
        input: {}, output: { city: '杭州' }, preliminary,
      }],
    }],
  });
  evidence.facts = { preliminary: complete(true), final: complete(false) };
});

const waitStreaming = (h: Client) => until(() => h.chat.status === 'streaming' ? true : undefined);

for (const id of ['H4a', 'H4b', 'H4c', 'H4d'] as const) {
  chatExperiment(id, 'slow', async h => {
    const first = h.chat.sendMessage({ text: '第一条' });
    await waitStreaming(h);
    let secondResolved = false;
    const second = h.chat.sendMessage({ text: '第二条' }).then(() => { secondResolved = true; });
    // sendMessage prepares the input asynchronously before changing either collection.
    await until(() => h.chat.experimental_queuedMessages.length || h.requests.length >= 2 || secondResolved
      ? true : undefined);
    h.snapshot('afterSecond');

    if (id === 'H4b') {
      await h.measure('stop', h.chat.stop());
      await delay(550);
      h.snapshot('afterStop');
      await h.measure('third', h.chat.sendMessage({ text: '第三条' }));
    } else if (id === 'H4c') {
      const regenerate = h.chat.regenerate();
      await h.measure('regenerate', regenerate);
    }

    await h.measure('sends', Promise.all([first, second]));
    await h.waitFinished(id === 'H4b' ? 3 : 2);
  }, () => ({ experimental_queue: id === 'H4d' ? undefined : true }));
}

for (const stop of [true, false]) {
  const id = stop ? 'H5' : 'H5 control';
  chatExperiment(id, 'location', async (h, evidence) => {
    const send = h.chat.sendMessage({ text: '定位' });
    await until(() => evidence.facts?.decisionStartedAt ?? undefined);
    h.snapshot('duringDecision');
    if (stop) {
      evidence.facts!.stopStartedAt = Date.now();
      await h.measure('stop', h.chat.stop());
    }
    await h.measure('send', send);
    if (!stop) await h.waitFinished(2);
  }, (get, evidence) => ({
    onToolCall: ({ toolCall }) => { void locationOutput(get(), toolCall.toolCallId); },
    async sendAutomaticallyWhen({ messages }) {
      const eligible = toolCallsComplete({ messages });
      if (eligible) evidence.facts!.decisionStartedAt = Date.now();
      await delay(300);
      if (eligible) evidence.facts!.decisionEndedAt = Date.now();
      return toolCallsComplete({ messages });
    },
  }));
}

const schema = z.object({ city: z.string(), degrees: z.number(), unit: z.string() });

for (const id of ['H6a', 'H6b', 'H6c'] as const) {
  experiment(id, 'Node', async evidence => {
    let executions = 0;
    let calls = 0;
    const options = {
      model: scriptedModel(({ prompt }) => {
        calls++;
        if (prompt.some(message => message.role === 'tool')) {
          return { chunks: ['{"city":"杭州"', ',"degrees":23', ',"unit":"C"}'], interval: 20 };
        }
        return { calls: [call('readWeather')] };
      }),
      tools: {
        readWeather: tool({
          inputSchema: z.object({}),
          execute: async () => { executions++; return { degrees: 23 }; },
        }),
      },
      output: Output.object({ schema }),
      prompt: '天气',
      stopWhen: isStepCount(id === 'H6a' ? 1 : 2),
      abortSignal: AbortSignal.timeout(2000),
      maxRetries: 0,
    };
    const partials: unknown[] = [];
    const operation = async () => {
      const result = id === 'H6c' ? streamText({ ...options, onError: () => {} }) : await generateText(options);
      if ('partialOutputStream' in result) {
        for await (const partial of result.partialOutputStream) partials.push(partial);
      }
      const steps = (await result.steps).length;
      try {
        const output = await result.output;
        return { steps, output, schemaValid: schema.safeParse(output).success };
      } catch (error) {
        return { steps, outputError: error instanceof Error ? error.name : String(error) };
      }
    };
    const outcome = await bounded(operation());
    evidence.timings = { generation: { elapsedMs: outcome.elapsedMs, timedOut: outcome.timedOut } };
    evidence.facts = { calls, executions, partials, ...('value' in outcome ? outcome.value : {}) };
  });
}

for (const approved of [true, false]) {
  chatExperiment(approved ? 'H7a' : 'H7b', 'approval', async h => {
    await h.measure('send', h.chat.sendMessage({ text: '需要审批' }));
    const part = h.chat.lastMessage?.parts.find(part => isToolUIPart(part) && part.state === 'approval-requested');
    h.snapshot('beforeApproval');
    if (part && isToolUIPart(part) && part.state === 'approval-requested') {
      await h.measure('approval', h.chat.addToolApprovalResponse({ id: part.approval.id, approved }));
      await h.waitFinished(2);
    }
  }, () => ({ sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses }));
}

test('capture includes every experiment', () => {
  expect(Object.keys(observations)).toEqual([...caseIds]);
});
