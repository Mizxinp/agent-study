import { readFileSync, writeFileSync } from 'node:fs';
import { caller, containerId, providerCallId, type Observations, type Run } from '../lib/observations';

const observations: Observations = JSON.parse(readFileSync('results/observations.json', 'utf8'));
const runs = Object.values(observations.runs);
const { mapping, history } = observations;
const conclusion = (supported: boolean) => supported ? '支持' : '不支持';
const modesAgree = JSON.stringify(runs[0]) === JSON.stringify(runs[1]);
const match = (actual: unknown, expected: unknown) => JSON.stringify(actual) === JSON.stringify(expected);
const took = (run: Run, steps: number) => run.modelCalls === steps && run.steps.length === steps;
const byMode = <T>(select: (run: Observations['runs']['generateText']) => T) => ({
  generateText: select(observations.runs.generateText),
  streamText: select(observations.runs.streamText),
});

const summary = {
  H1: {
    conclusion: conclusion(modesAgree && runs.every(({ delayed, providerOnly, withoutDeferred }) =>
      took(delayed, 5) && delayed.finishReason === 'stop' &&
      match(delayed.steps.map(step => step.finishReason), ['tool-calls', 'tool-calls', 'tool-calls', 'tool-calls', 'stop']) &&
      match(delayed.executions.map(execution => execution.modelCall), [1, 2, 3, 4]) &&
      match(delayed.steps.map(step => step.clientResults), [['stock-1'], ['stock-2'], ['stock-3'], ['stock-4'], []]) &&
      match(delayed.steps.map(step => step.providerCalls), [[providerCallId], [], [], [], []]) &&
      match(delayed.steps.map(step => step.providerResults), [[], [], [], [], [providerCallId]]) &&
      took(providerOnly, 2) && providerOnly.executions.length === 0 &&
      match(providerOnly.steps[1].providerResults, [providerCallId]) && took(withoutDeferred, 1))),
    modesAgree,
    runs: byMode(({ delayed, providerOnly, withoutDeferred }) => ({ delayed, providerOnly, withoutDeferred })),
  },
  H2: {
    conclusion: conclusion(runs.every(({ interrupted }) =>
      took(interrupted, 1) && interrupted.finishReason === 'interrupted' &&
      interrupted.executions.length === 0 && match(interrupted.steps[0].providerCalls, [providerCallId]) &&
      interrupted.steps[0].providerResults.length === 0)),
    runs: byMode(({ interrupted }) => interrupted),
  },
  H3: {
    conclusion: conclusion(runs.every(({ approval }) =>
      took(approval, 1) && approval.finishReason === 'tool-calls' && approval.executions.length === 0 &&
      match(approval.steps[0].approvalRequests, ['stock-1']) &&
      match(approval.steps[0].providerCalls, [providerCallId]) && approval.steps[0].providerResults.length === 0)),
    runs: byMode(({ approval }) => approval),
  },
  H4: {
    conclusion: conclusion(runs.every(({ delayed }) => match(delayed.requests[0]?.allowedCallers, [caller]))),
    allowedCallers: byMode(({ delayed }) => delayed.requests[0]?.allowedCallers),
    mapping: {
      conclusion: 'error' in mapping ? '无法运行' : conclusion(
        match(mapping.allowed_callers, [caller]) && mapping.betas.includes('advanced-tool-use-2025-11-20'),
      ),
      ...mapping,
    },
  },
  H5: {
    conclusion: conclusion(runs.every(({ delayed, withoutForwarding }) =>
      delayed.requests[0]?.containerId === null && delayed.requests[1]?.containerId === containerId &&
      withoutForwarding.requests[1]?.containerId === null)),
    containerIds: byMode(({ delayed, withoutForwarding }) => ({
      withPrepareStep: delayed.requests.map(request => request.containerId),
      withoutPrepareStep: withoutForwarding.requests.map(request => request.containerId),
    })),
  },
  H6: {
    conclusion: conclusion(history.filtered < history.full / 10),
    ...history,
    reductionPercent: Number(((1 - history.filtered / history.full) * 100).toFixed(2)),
  },
};

writeFileSync('results/summary.json', JSON.stringify(summary, null, 2) + '\n');
console.table([
  ...Object.entries(summary).map(([hypothesis, { conclusion }]) => ({ hypothesis, conclusion })),
  { hypothesis: 'H4 prepareTools', conclusion: summary.H4.mapping.conclusion },
]);
