import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import {
  convertToModelMessages, createUIMessageStream, createUIMessageStreamResponse,
  isStepCount, simulateReadableStream, streamText, tool, validateUIMessages,
  type UIMessage, type UIMessageStreamWriter, type UIMessageChunk,
} from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { appendLog, readLog } from './server-log';
import { fixtureTiming, prefix, runIdPattern, suffix, summarize, type Scenario } from './scenarios';

type Log = (event: object) => void;
type Writer = UIMessageStreamWriter<UIMessage>;
const signature = { test: { signature: 'x' } };
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const progress = (data: object): UIMessageChunk => ({ type: 'data-progress', id: 'p1', data });

function text(writer: Writer, content: string) {
  writer.write({ type: 'text-start', id: 'answer' });
  writer.write({ type: 'text-delta', id: 'answer', delta: content });
  writer.write({ type: 'text-end', id: 'answer' });
}

function tryLateWrite(writer: Writer, log: Log) {
  setTimeout(() => {
    try {
      writer.write({ type: 'data-late', data: { arrived: true } });
      log({ event: 'late-write', threw: false });
    } catch (error) {
      log({ event: 'late-write', threw: true, message: String(error) });
    }
  }, fixtureTiming.lateWriteMs);
}

async function executeFixture(writer: Writer, scenario: Scenario, messages: UIMessage[]) {
  writer.write({ type: 'start' });
  switch (scenario) {
    case 'reconcile':
      writer.write(progress({ step: 1, total: 3, label: '检索' }));
      await delay(80);
      text(writer, '进度之间的正文');
      await delay(80);
      writer.write(progress({ step: 2 }));
      await delay(100);
      writer.write(progress({ step: 3, label: '完成' }));
      for (let index = 1; index <= 3; index++) {
        writer.write({ type: 'data-log', data: { index } });
      }
      writer.write({ type: 'data-other', id: 'p1', data: { separate: true } });
      break;
    case 'transient':
      for (let index = 1; index <= 5; index++) {
        writer.write({ type: 'data-notice', transient: true, data: { index } });
      }
      text(writer, '已发送通知');
      break;
    case 'unthrottled':
    case 'throttled':
      for (let step = 1; step <= fixtureTiming.progressUpdates; step++) {
        writer.write(progress({ step }));
        if (step < fixtureTiming.progressUpdates) await delay(fixtureTiming.progressIntervalMs);
      }
      break;
    case 'invalid-progress':
    case 'invalid-notice':
      writer.write(progress({ step: 1 }));
      writer.write({ type: 'text-start', id: 'answer' });
      writer.write({ type: 'text-delta', id: 'answer', delta: prefix });
      await delay(100);
      writer.write(scenario === 'invalid-progress'
        ? progress({ step: 'invalid' })
        : { type: 'data-notice', transient: true, data: { text: 42 } });
      writer.write({ type: 'text-delta', id: 'answer', delta: suffix });
      writer.write({ type: 'text-end', id: 'answer' });
      break;
    case 'continuation':
      // The auto-send predicate only inspects tool calls in the latest step.
      writer.write({ type: 'start-step' });
      if (messages.at(-1)?.role === 'assistant') {
        writer.write(progress({ phase: '续发后' }));
        text(writer, '客户端工具已完成');
      } else if (messages.filter(message => message.role === 'user').length === 1) {
        writer.write(progress({ phase: '调用前' }));
        writer.write({
          type: 'tool-input-available', toolName: 'localLookup', toolCallId: 'lookup-client', input: {},
        });
      } else {
        writer.write(progress({ phase: '新一轮' }));
        text(writer, '新一轮回复');
      }
      writer.write({ type: 'finish-step' });
      break;
  }
  writer.write({ type: 'finish' });
}

function modelFinish(toolCall: boolean): LanguageModelV4StreamPart {
  return { type: 'finish', finishReason: { unified: toolCall ? 'tool-calls' : 'stop', raw: undefined }, usage };
}

function modelText(): LanguageModelV4StreamPart[] {
  return [
    { type: 'text-start', id: 'answer' },
    { type: 'text-delta', id: 'answer', delta: 'Mock 正文' },
    { type: 'text-end', id: 'answer' },
  ];
}

function reasoningStream(step: number) {
  const id = 'reason-' + step;
  const [first, second] = fixtureTiming.reasoningDeltas;
  const count = step === 1 ? first : second;
  const stream = async function* (): AsyncGenerator<LanguageModelV4StreamPart> {
    yield { type: 'stream-start', warnings: [] };
    yield { type: 'reasoning-start', id };
    for (let index = 0; index < count; index++) {
      await delay(fixtureTiming.reasoningDeltaMs);
      yield { type: 'reasoning-delta', id, delta: '思考 ' };
    }
    yield { type: 'reasoning-end', id };
    if (step === 1) {
      yield {
        type: 'tool-call', toolCallId: 'lookup-server',
        toolName: 'lookup', input: '{}',
      };
    } else {
      yield* modelText();
    }
    yield modelFinish(step === 1);
  };
  const iterator = stream();
  return new ReadableStream<LanguageModelV4StreamPart>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() { await iterator.return(undefined); },
  });
}

const modelScenarios: Scenario[] = ['late', 'weather', 'default-prompt', 'converted-prompt', 'reasoning', 'persist'];

async function executeModel(writer: Writer, scenario: Scenario, messages: UIMessage[], log: Log) {
  const first = messages.length === 1;
  const reasoning = scenario === 'reasoning';
  const tools = reasoning ? {
    lookup: tool({
      inputSchema: z.object({}),
      execute: async () => {
        log({ event: 'tool-start', time: Date.now() });
        await delay(fixtureTiming.serverToolMs);
        log({ event: 'tool-end', time: Date.now() });
        return { found: true };
      },
    }),
  } : undefined;

  const modelMessages = await convertToModelMessages(messages, {
    tools,
    convertDataPart: scenario === 'converted-prompt' ? part => part.type === 'data-progress'
      ? { type: 'text', text: '[进度] ' + JSON.stringify(part.data) }
      : undefined : undefined,
  });
  log({ event: 'converted', messages: modelMessages });
  let step = 0;
  const model = new MockLanguageModelV4({
    async doStream({ prompt }) {
      log({ event: 'prompt', prompt });
      if (reasoning) return { stream: reasoningStream(++step) };
      const signedReasoning: LanguageModelV4StreamPart[] = scenario === 'persist' && first ? [
        { type: 'reasoning-start', id: 'signed' },
        { type: 'reasoning-delta', id: 'signed', delta: '签名推理' },
        { type: 'reasoning-end', id: 'signed', providerMetadata: signature },
      ] : [];
      return { stream: simulateReadableStream<LanguageModelV4StreamPart>({
        chunks: [{ type: 'stream-start', warnings: [] }, ...signedReasoning, ...modelText(), modelFinish(false)],
      }) };
    },
  });

  if (first && ['default-prompt', 'converted-prompt', 'persist'].includes(scenario)) {
    writer.write(progress({ step: 1 }));
    writer.write(progress({ step: 2 }));
  }
  if (scenario === 'persist' && first) {
    writer.write({ type: 'data-notice', transient: true, data: { text: '仅回调' } });
  }
  if (scenario === 'weather') writer.write({ type: 'data-weather', id: 'w1', data: { status: 'loading' } });
  const result = streamText({
    model,
    messages: modelMessages,
    tools,
    stopWhen: isStepCount(reasoning ? 2 : 1),
    onEnd() {
      if (scenario === 'weather') writer.write({ type: 'data-weather', id: 'w1', data: { status: 'sunny' } });
    },
    onError: ({ error }) => log({ event: 'error', message: String(error) }),
  });
  writer.merge(result.toUIMessageStream());
  if (scenario === 'late') tryLateWrite(writer, log);
}

export function scenarioStream(scenario: Scenario, messages: UIMessage[], log: Log) {
  const stream = createUIMessageStream({
    originalMessages: messages,
    async execute({ writer }) {
      if (modelScenarios.includes(scenario)) {
        await executeModel(writer, scenario, messages, log);
      } else {
        log({ event: 'fixture', model: false });
        await executeFixture(writer, scenario, messages);
      }
    },
    onError(error) {
      log({ event: 'error', message: String(error) });
      return String(error);
    },
    onEnd({ responseMessage, messages: history, isContinuation }) {
      log({ event: 'end', responseMessage, history, isContinuation });
    },
  });
  return stream;
}

export async function postScenario(req: Request, scenario: Scenario) {
  const runId = new URL(req.url).searchParams.get('runId') ?? randomUUID();
  if (!runIdPattern.test(runId)) return new Response('Invalid runId', { status: 400 });
  const requestId = randomUUID();
  const log: Log = event => appendLog(runId, { requestId, scenario, ...event });
  try {
    const raw = await req.text();
    const body = JSON.parse(raw);
    const messages = await validateUIMessages({ messages: body.messages });
    log({ event: 'request', bytes: Buffer.byteLength(raw), trigger: body.trigger, messages: summarize(messages) });
    return createUIMessageStreamResponse({
      stream: scenarioStream(scenario, messages, log).pipeThrough(new TransformStream({
        transform(chunk, controller) {
          if (scenario === 'late' || scenario === 'weather') log({ event: 'wire', chunk });
          controller.enqueue(chunk);
        },
      })),
    });
  } catch (error) {
    log({ event: 'error', message: String(error) });
    return new Response('Invalid messages', { status: 400 });
  }
}

export function persistedHistory(runId: string, scenario: Scenario): UIMessage[] {
  if (!runIdPattern.test(runId)) return [];
  const rows = readLog(runId) as Array<{ event: string; scenario: Scenario; history?: UIMessage[] }>;
  return rows.findLast(row => row.event === 'end' && row.scenario === scenario)?.history ?? [];
}
