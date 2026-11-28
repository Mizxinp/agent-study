import { mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, expect, test } from 'vitest';
import { observeAgent } from '../lib/agent-probe';
import { createApproval } from '../lib/approval';
import { agentCases, requestId, validLoop, type Observations } from '../lib/experiment-cases';

const observations: Observations = { agent: {}, approval: {} };

afterAll(() => {
  mkdirSync('results', { recursive: true });
  writeFileSync('results/observations.json', JSON.stringify(observations, null, 2) + '\n');
});

for (const id of Object.keys(agentCases) as (keyof typeof agentCases)[]) {
  const scenario = agentCases[id];
  test(id, async () => {
    const durable = 'durable' in scenario && scenario.durable;
    const observed = await observeAgent(scenario.method, scenario.limits, durable)
      .catch((error: unknown) => ({ error: String(error) }));
    observations.agent[id] = observed;
    if ('error' in observed && durable) return;
    expect(observed).not.toHaveProperty('error');
    if ('error' in observed) return;

    expect(observed.steps).toHaveLength(scenario.steps);
    expect(validLoop(observed, scenario.steps)).toBe(true);
    if (scenario.method === 'stream') expect(observed.streamFinishReasons).toEqual(['tool-calls']);
    if (id === 'H2a') {
      expect(observed.predicateSteps).toContain(5);
      expect(observed.predicateSteps).toContain(6);
      expect(observed.predicateSteps.at(-1)).toBe(8);
      expect(observed.toolCalls.slice(4, 6)).toEqual([5, 6]);
    }
    if (id === 'H2b') expect(observed.predicateSteps.at(-1)).toBe(3);
    if (id === 'H2c') expect(observed.predicateSteps.at(-1)).toBe(4);
  }, 12_000);
}

for (const position of ['before', 'after'] as const) {
  test(position === 'before' ? 'H3a / H3b' : 'H3c', async () => {
    const countAfterApproval = position === 'after';
    const approval = await createApproval(countAfterApproval);
    const started = await approval.start(requestId);
    const resumed = await approval.approve();
    observations.approval[position] = { started, resumed };
    expect(started).toEqual({ status: 'suspended', counter: countAfterApproval ? 0 : 1, ledger: [] });
    expect(resumed).toEqual({ status: 'success', counter: countAfterApproval ? 1 : 2, ledger: [requestId] });
  });
}
