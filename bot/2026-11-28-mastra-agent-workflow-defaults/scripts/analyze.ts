import { readFileSync, writeFileSync } from 'node:fs';
import { agentCases, requestId, validLoop, type Observations } from '../lib/experiment-cases';

const observations: Observations = JSON.parse(readFileSync('results/observations.json', 'utf8'));
type Verdict = '支持' | '不支持' | '记录' | '无法运行';
const summary: Record<string, { verdict: Verdict; evidence: unknown }> = {};

for (const id of Object.keys(agentCases) as (keyof typeof agentCases)[]) {
  const scenario = agentCases[id];
  const evidence = observations.agent[id];
  let verdict: Verdict = '无法运行';
  if (evidence && !('error' in evidence)) {
    const continuedPastFive = id !== 'H2a' ||
      (evidence.predicateSteps.includes(5) && evidence.predicateSteps.includes(6));
    const predicateReached = !('stopAt' in scenario.limits) ||
      evidence.predicateSteps.at(-1) === scenario.steps;
    const streamFinished = scenario.method !== 'stream' ||
      evidence.streamFinishReasons.join(',') === 'tool-calls';
    verdict = validLoop(evidence, scenario.steps) && continuedPastFive && predicateReached && streamFinished
      ? '支持' : '不支持';
  }
  summary[id] = { verdict, evidence: evidence ?? null };
}

const defaultRuns = ['H1a', 'H1b'] as const;
const defaultEvidence = defaultRuns.map(id => {
  const observation = observations.agent[id];
  if (!observation || 'error' in observation) return observation ?? null;
  const { finishReason, warnings, outputWarnings, streamFinishReasons, stopCauses } = observation;
  return { finishReason, warnings, outputWarnings, streamFinishReasons, stopCauses };
});
summary.H1c = {
  verdict: defaultEvidence.every(item => item && !('error' in item)) ? '记录' : '无法运行',
  evidence: defaultEvidence,
};

const before = observations.approval.before;
const after = observations.approval.after;
summary.H3a = {
  verdict: !before ? '无法运行' :
    before.started.status === 'suspended' && before.started.counter === 1 && before.started.ledger.length === 0
      ? '支持' : '不支持',
  evidence: before?.started ?? null,
};
summary.H3b = {
  verdict: !before ? '无法运行' :
    before.resumed.status === 'success' && before.resumed.counter === 2 &&
    before.resumed.ledger.length === 1 && before.resumed.ledger[0] === requestId
      ? '支持' : '不支持',
  evidence: before?.resumed ?? null,
};
summary.H3c = {
  verdict: !after ? '无法运行' :
    after.started.status === 'suspended' && after.started.counter === 0 && after.started.ledger.length === 0 &&
    after.resumed.status === 'success' && after.resumed.counter === 1 &&
    after.resumed.ledger.length === 1 && after.resumed.ledger[0] === requestId
      ? '记录' : '不支持',
  evidence: after ?? null,
};

const ordered = Object.fromEntries(Object.entries(summary).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync('results/summary.json', JSON.stringify(ordered, null, 2) + '\n');
console.table(Object.entries(ordered).map(([hypothesis, result]) => ({
  假设: hypothesis,
  结论: result.verdict,
  观测: JSON.stringify(result.evidence),
})));
