import { randomUUID } from 'node:crypto';
import { appendFileSync, rmSync } from 'node:fs';
import { afterEach, expect, test } from 'vitest';
import type { UIMessage } from 'ai';
import { adjacency, eventSchema, shape } from '../lib/evidence';
import { firstText } from '../lib/scenarios';
import { postScenario } from '../lib/server';
import { appendLog, readLog } from '../lib/server-log';
import { fixturePost, readWire, user } from '../lib/wire';

const ids: string[] = [];
function runId() {
  const id = randomUUID();
  ids.push(id);
  return id;
}

afterEach(() => {
  for (const id of ids.splice(0)) rmSync('.data/' + id + '.jsonl', { force: true });
});

async function post(id: string, scenario: 'auto' | 'stale', messages: UIMessage[]) {
  return readWire(await postScenario(fixturePost('http://localhost/api/' + scenario + '?runId=' + id, messages), scenario));
}
const events = (id: string) => readLog(id).map(row => eventSchema.parse(row));

test('H1 pairs automatic approval requests with immediately adjacent responses', async () => {
  const id = runId();
  const wire = await post(id, 'auto', [user('first', firstText)]);
  expect(adjacency(wire)).toEqual([
    { call: 'call-policyAllow', gap: 0 }, { call: 'call-policyDeny', gap: 0 },
  ]);
  expect(wire.find(chunk => chunk.type === 'tool-approval-request' && chunk.toolCallId === 'call-policyAllow'))
    .toMatchObject({ isAutomatic: true, signature: expect.any(String) });
  expect(wire.find(chunk => chunk.type === 'tool-approval-request' && chunk.toolCallId === 'call-policyDeny'))
    .toMatchObject({ isAutomatic: true });
  expect(wire.find(chunk => chunk.type === 'tool-approval-request' && chunk.toolCallId === 'call-policyDeny'))
    .not.toHaveProperty('signature');
  expect(events(id).filter(event => event.event === 'end').map(event => event.counts))
    .toEqual([{ policyAllow: 1, policyDeny: 0 }]);
});

test('H3 and H4 trim pending approval, then reject a late approved call before the mock sees it', async () => {
  const id = runId();
  const first = user('first', firstText);
  const wire = await post(id, 'stale', [first]);
  const approval = wire.find(chunk => chunk.type === 'tool-approval-request');
  expect(approval?.approvalId).toEqual(expect.any(String));
  const pending: UIMessage = {
    id: 'pending', role: 'assistant', parts: [{
      type: 'tool-deleteAsset', toolCallId: approval!.toolCallId!,
      input: { asset: 'demo-asset' }, state: 'approval-requested',
      approval: { id: approval!.approvalId! },
    }],
  };
  const second = user('second', 'Skip pending approval');
  await post(id, 'stale', [first, pending, second]);
  const prompts = events(id).filter(event => event.event === 'prompt');
  expect(prompts).toHaveLength(2);
  expect(shape(prompts[1].prompt)).toEqual({ calls: 0, requests: 0, responses: 0, results: 0 });
  expect(prompts[1].prompt.at(-1)).toEqual({
    role: 'user', content: [{ type: 'text', text: 'Skip pending approval' }],
  });

  const responded: UIMessage = {
    ...pending, parts: [{
      type: 'tool-deleteAsset', toolCallId: approval!.toolCallId!,
      input: { asset: 'demo-asset' }, state: 'approval-responded',
      approval: { id: approval!.approvalId!, approved: true },
    }],
  };
  await post(id, 'stale', [first, responded, second, {
    id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Fixture complete.' }],
  }, user('third', 'Continue after old approval')]);
  const rows = events(id);
  expect(shape(rows.filter(event => event.event === 'converted').at(-1)?.prompt))
    .toEqual({ calls: 1, requests: 1, responses: 1, results: 0 });
  expect(rows.filter(event => event.event === 'prompt')).toHaveLength(2);
  expect(rows.filter(event => event.event === 'error').map(event => event.name))
    .toEqual(['AI_MissingToolResultsError']);
  expect(rows.filter(event => event.event === 'end').map(event => event.counts))
    .toEqual([{ deleteAsset: 0 }, { deleteAsset: 0 }, { deleteAsset: 0 }]);
});

test('JSONL reader tolerates an in-progress final write and detects completed corruption', () => {
  const id = runId();
  appendLog(id, { count: 1 });
  appendFileSync('.data/' + id + '.jsonl', '{"count":');
  expect(readLog(id)).toEqual([{ count: 1 }]);
  appendFileSync('.data/' + id + '.jsonl', '\n');
  expect(() => readLog(id)).toThrow(SyntaxError);
});
