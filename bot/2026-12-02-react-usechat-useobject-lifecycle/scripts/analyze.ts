import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { caseIds, observationSchema, type Observations } from '../lib/observations';
import { evaluate, measure } from '../lib/evaluate';

let observations: Observations = {};
try {
  observations = observationSchema.parse(JSON.parse(readFileSync('results/observations.json', 'utf8')));
} catch (error) {
  console.error('无法读取有效观测', error);
  process.exitCode = 1;
}

const rows = caseIds.map(id => {
  const evidence = observations[id];
  const verdict = evaluate(id, observations);
  if (!evidence || verdict.conclusion === '无法运行') process.exitCode = 1;
  if (!evidence) return { id, ...verdict, elapsedMs: undefined, post: undefined, get: undefined };
  const metrics = measure(evidence);
  return {
    id, ...verdict, method: evidence.method, elapsedMs: evidence.elapsedMs,
    post: metrics.posts.length, get: metrics.gets.length, getAttempts: metrics.getAttempts.length,
    getAborted: metrics.gets.map(row => row.aborted),
    getClientAborted: metrics.getAttempts.map(row => row.abortedAt !== undefined),
    postAborted: metrics.posts.map(row => row.aborted),
    chunks: metrics.posts.map(row => row.total === undefined ? null : [row.sent, row.total]),
    peak: metrics.peak,
    statuses: metrics.statuses,
    beforeLength: evidence.before && 'text' in evidence.before ? evidence.before.text.length : undefined,
    finalLength: metrics.finalChat?.text.length,
    readyLength: metrics.ready?.text.length,
    commits: metrics.commits,
    textChanges: metrics.textChanges,
    finishes: evidence.probe?.finishes,
    finalObject: metrics.finalObject?.object,
    close: evidence.probe?.close,
    timedOut: evidence.timedOut ?? false,
  };
});
mkdirSync('results', { recursive: true });
writeFileSync('results/summary.json', JSON.stringify(Object.fromEntries(rows.map(({ id, ...row }) => [id, row])), null, 2) + '\n');
console.table(rows.map(({ id, conclusion, reason, elapsedMs, post, get }) => ({ id, conclusion, reason, elapsedMs, post, get })));
