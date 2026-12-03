import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { appendFileSync, rmSync } from 'node:fs';
import { Chat } from '@ai-sdk/react';
import { DefaultChatTransport, createUIMessageStreamResponse, readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai';
import { expect, test } from 'vitest';
import { appendLog, readLog } from '../lib/server-log';
import { scenarioStream } from '../lib/server';
import { prefix, schemas, suffix, type Scenario } from '../lib/scenarios';

type Event = { event: string; responseMessage?: UIMessage; [key: string]: unknown };
const user = (turn: number): UIMessage => ({
  id: 'user-' + turn, role: 'user', parts: [{ type: 'text', text: '实验 ' + turn }],
});
const select = (message: UIMessage, type: string) => message.parts.filter(part => part.type === type);
const persisted = (events: Event[]) => events.find(event => event.event === 'end')!.responseMessage!;

async function consume(scenario: Scenario, messages = [user(1)]) {
  const events: Event[] = [];
  const chunks: UIMessageChunk[] = [];
  const snapshots: UIMessage[] = [];
  const stream = scenarioStream(scenario, messages, event => events.push(event as Event)).pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        chunks.push(chunk);
        controller.enqueue(chunk);
      },
    }),
  );
  for await (const message of readUIMessageStream({ stream, terminateOnError: true })) {
    snapshots.push(message);
  }
  return { events, chunks, snapshots, last: snapshots.at(-1)! };
}

test('H1 replaces a data part in its initial position and scopes IDs by type', async () => {
  const { snapshots, last } = await consume('reconcile');
  expect(snapshots.some(message => select(message, 'data-progress').some(part =>
    'data' in part && JSON.stringify(part.data) === '{"step":2}'))).toBe(true);
  for (const { parts } of snapshots) {
    const textIndex = parts.findIndex(part => part.type === 'text');
    expect(parts.filter(part => part.type === 'data-progress').length).toBeLessThanOrEqual(1);
    if (textIndex >= 0) {
      expect(parts[0]).toMatchObject({ type: 'data-progress', id: 'p1' });
      expect(textIndex).toBe(1);
    }
  }
  expect(select(last, 'data-progress')).toEqual([
    { type: 'data-progress', id: 'p1', data: { step: 3, label: '完成' } },
  ]);
  expect(select(last, 'data-log')).toHaveLength(3);
  expect(select(last, 'data-other')).toEqual([{ type: 'data-other', id: 'p1', data: { separate: true } }]);
});

test('H2 sends five transient chunks and excludes every notice from messages', async () => {
  const { chunks, snapshots, events } = await consume('transient');
  const notices = chunks.filter(chunk => chunk.type === 'data-notice');
  expect(notices).toHaveLength(5);
  expect(notices.every(chunk => 'transient' in chunk && chunk.transient)).toBe(true);
  expect(snapshots.length).toBeGreaterThan(0);
  for (const message of [...snapshots, persisted(events)]) expect(select(message, 'data-notice')).toEqual([]);

  const received: object[] = [];
  const chat = new Chat<UIMessage>({
    onData(part) { received.push(part); },
    transport: new DefaultChatTransport({
      fetch: async () => createUIMessageStreamResponse({ stream: scenarioStream('transient', [user(1)], () => {}) }),
    }),
  });
  await chat.sendMessage({ text: '实验' });
  expect(received).toHaveLength(5);
  expect(select(chat.messages.at(-1)!, 'data-notice')).toEqual([]);
});

test.each([
  ['invalid-progress', 'message.parts[0].data'],
  ['invalid-notice', 'message.parts[2].data'],
] as const)('H4 validates %s and stops consuming the reply', async (scenario, field) => {
  const onErrors: Error[] = [];
  const chat = new Chat<UIMessage>({
    dataPartSchemas: schemas,
    onError(error) { onErrors.push(error); },
    transport: new DefaultChatTransport({
      fetch: async () => createUIMessageStreamResponse({ stream: scenarioStream(scenario, [user(1)], () => {}) }),
    }),
  });
  await chat.sendMessage({ text: '实验' });
  expect(chat.status).toBe('error');
  expect(onErrors).toHaveLength(1);
  expect(onErrors[0].name).toMatch(/^(AI_)?TypeValidationError$/);
  expect(onErrors[0].message).toContain(field);
  const text = select(chat.messages.at(-1)!, 'text');
  expect(text).toMatchObject([{ text: prefix }]);
  expect(JSON.stringify(text)).not.toContain(suffix);
});

test('H5 drops a write after stream closure and places the weather update after finish', async () => {
  const late = await consume('late');
  await delay(350);
  const attempt = late.events.findIndex(event => event.event === 'late-write');
  expect(attempt).toBeGreaterThan(late.events.findIndex(event => event.event === 'end'));
  expect(late.events[attempt]).toMatchObject({ threw: false });
  expect(late.chunks.some(chunk => chunk.type === 'data-late')).toBe(false);
  expect(select(late.last, 'data-late')).toEqual([]);
  expect(select(persisted(late.events), 'data-late')).toEqual([]);

  const weather = await consume('weather');
  const finish = weather.chunks.findIndex(chunk => chunk.type === 'finish');
  expect(finish).toBeGreaterThanOrEqual(0);
  expect(weather.chunks.findLastIndex(chunk => chunk.type === 'data-weather')).toBeGreaterThan(finish);
  const update = [{ type: 'data-weather', id: 'w1', data: { status: 'sunny' } }];
  expect(select(weather.last, 'data-weather')).toEqual(update);
  expect(select(persisted(weather.events), 'data-weather')).toEqual(update);
});

test('H6 converts data only with convertDataPart in the mock’s second prompt', async () => {
  const assistantHistory = async (scenario: 'default-prompt' | 'converted-prompt') => {
    const first = await consume(scenario);
    const second = await consume(scenario, [user(1), persisted(first.events), user(2)]);
    const { prompt } = second.events.find(event => event.event === 'prompt')!;
    return (prompt as Array<{ role: string; content: unknown[] }>).filter(turn => turn.role === 'assistant')
      .map(turn => turn.content);
  };
  expect(await assistantHistory('default-prompt')).toEqual([[{ type: 'text', text: 'Mock 正文' }]]);
  expect(await assistantHistory('converted-prompt')).toEqual([
    [{ type: 'text', text: '[进度] {"step":2}' }], [{ type: 'text', text: 'Mock 正文' }],
  ]);
});

test('H9 retains the last data value and converts persisted reasoning metadata to providerOptions', async () => {
  const first = await consume('persist');
  const history = persisted(first.events);
  expect(select(history, 'data-progress')).toEqual([{ type: 'data-progress', id: 'p1', data: { step: 2 } }]);
  expect(select(history, 'data-notice')).toEqual([]);
  expect(select(history, 'reasoning')).toMatchObject([
    { state: 'done', providerMetadata: { test: { signature: 'x' } } },
  ]);
  const second = await consume('persist', [user(1), history, user(2)]);
  expect(second.events.find(event => event.event === 'converted')!.messages).toMatchObject([
    { role: 'user' },
    { role: 'assistant', content: [
      { type: 'reasoning', text: '签名推理', providerOptions: { test: { signature: 'x' } } },
      { type: 'text' },
    ] },
    { role: 'user' },
  ]);
});

test('JSONL tolerates a partial tail and rejects a corrupt completed record', () => {
  const id = randomUUID();
  const path = '.data/' + id + '.jsonl';
  try {
    appendLog(id, { count: 1 });
    appendFileSync(path, '{"count":');
    expect(readLog(id)).toEqual([{ count: 1 }]);
    appendFileSync(path, '\n');
    expect(() => readLog(id)).toThrow(SyntaxError);
  } finally {
    rmSync(path, { force: true });
  }
});
