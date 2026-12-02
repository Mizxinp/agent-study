import { readFileSync, writeFileSync } from 'node:fs';
import { evaluate, parseObservations } from '../lib/evaluate';
import { caseIds } from '../lib/observations';

try {
  const observations = parseObservations(JSON.parse(readFileSync('results/observations.json', 'utf8')));
  const rows = caseIds.map(id => {
    const evidence = observations[id];
    return {
      id, ...evaluate(id, evidence), transport: evidence.transport,
      requests: evidence.requests?.length, elapsedMs: evidence.elapsedMs,
    };
  });
  writeFileSync('results/summary.json', JSON.stringify(
    Object.fromEntries(rows.map(({ id, ...row }) => [id, row])), null, 2,
  ) + '\n');
  console.table(rows);
} catch (error) {
  console.error('无法读取观测数据', error);
  process.exitCode = 1;
}
